import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../src/build.ts";
import { isObj } from "../src/workflow.ts";
import {
  type Dispatch,
  type PhaseRecord,
  parsePhaseRecords,
  type RunnerOptions,
  runDispatch,
} from "../src/runner.ts";
import { buildRunner } from "../src/worker-scripts.ts";
import {
  type FakeSession,
  init,
  installFakeClaude,
  rateLimit,
  rejected,
  result,
  toolUses,
} from "./harness.ts";

const WORKFLOW = `
name: fixture
harness: claude-code
skills:
  implement: built-in
  review: built-in
  simplify: built-in
phases:
  - name: implement
    prompt: /implement {work_order}
    model: model-a
    effort: medium
    timeout: 5s
    steering: |
      Base is {work_order_base}.
    guards: {}
  - name: simplify
    prompt: simplify changes since {work_order_base}
    model: model-b
    effort: low
    timeout: 5s
    steering: ""
    guards: {}
  - name: review
    prompt: /review {work_order_base}
    model: model-b
    effort: high
    timeout: 5s
    steering: ""
    guards: {}
`;

const unreachable = {
  fetch: () => {
    throw new Error("no skills are fetched");
  },
};

interface Rig {
  dir: string;
  repo: string;
  out: string;
  bundle: string;
  tokenFile: string;
  scriptPath: string;
  binDir: string;
}

let rig: Rig;
const PATH = process.env["PATH"];

const sh = async (cwd: string, ...cmd: string[]): Promise<string> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed`);
  return out.trim();
};

async function setup(
  sessions: FakeSession[],
  { version = "9.9.9", workflow = WORKFLOW } = {},
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "runner-"));
  const repo = join(dir, "repo");
  await mkdir(repo);
  await sh(repo, "git", "init", "-q");
  await writeFile(join(repo, "README.md"), "start\n");
  await sh(repo, "git", "add", "-A");
  await sh(
    repo,
    "git",
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "baseline",
  );
  const workflowFile = join(dir, "workflow.yaml");
  await writeFile(workflowFile, workflow);
  const bundle = join(dir, "bundle");
  await buildBundle({ workflowFile, outDir: bundle, source: unreachable });
  const tokenFile = join(dir, "claude-token");
  await writeFile(tokenFile, "secret-token\n");
  await chmod(tokenFile, 0o600);
  const { binDir, scriptPath } = await installFakeClaude(dir, {
    version,
    sessions,
  });
  rig = {
    dir,
    repo,
    out: join(dir, "out"),
    bundle,
    tokenFile,
    scriptPath,
    binDir,
  };
  process.env["PATH"] = `${binDir}:${PATH ?? ""}`;
  process.env["FAKE_CLAUDE_SCRIPT"] = scriptPath;
}

afterEach(async () => {
  process.env["PATH"] = PATH;
  delete process.env["FAKE_CLAUDE_SCRIPT"];
  await rm(rig.dir, { recursive: true, force: true });
});

const dispatchOf = (over: Partial<Dispatch> = {}): Dispatch => ({
  id: "d1",
  work_order: "work-orders/01.md",
  from_phase: 0,
  utilisation: {},
  ...over,
});

const run = (
  over: Partial<Dispatch> = {},
  extra: Partial<RunnerOptions> = {},
) =>
  runDispatch({
    dispatch: dispatchOf(over),
    bundle: rig.bundle,
    repo: rig.repo,
    out: rig.out,
    tokenFile: rig.tokenFile,
    ...extra,
  });

const records = async (): Promise<PhaseRecord[]> =>
  parsePhaseRecords(await readFile(join(rig.out, "phases.jsonl"), "utf8"));

interface Call {
  prompt: string;
  args: string[];
  steering: string;
  config: string;
  token: string;
  cwd: string;
}

const calls = async (): Promise<Call[]> =>
  (await readFile(`${rig.scriptPath}.calls`, "utf8"))
    .trim()
    .split("\n")
    .map((l): Call => {
      const v: unknown = JSON.parse(l);
      if (!isObj(v)) throw new TypeError("bad call");
      return {
        prompt: String(v["prompt"]),
        args: Array.isArray(v["args"]) ? v["args"].map(String) : [],
        steering: String(v["steering"]),
        config: String(v["config"]),
        token: String(v["token"]),
        cwd: String(v["cwd"]),
      };
    });

const log = async () =>
  (await sh(rig.repo, "git", "log", "--format=%s")).split("\n");

const ok = (text = "done.") => [init(["implement"]), result(text)];
const clean = () => [{ events: ok() }, { events: ok() }, { events: ok() }];
const edit = (path: string) => ({ edits: [{ path, content: `${path}\n` }] });

describe("a dispatch that runs clean", () => {
  test("commits once per phase, even when a phase changed nothing", async () => {
    await setup([
      { ...edit("a.txt"), events: ok() },
      { events: ok() },
      { ...edit("b.txt"), events: ok() },
    ]);
    const done = await run();
    expect(done).toEqual({ dispatch: "d1", status: "complete" });
    expect(await log()).toEqual([
      "collaudo: work-orders/01.md / review (ok)",
      "collaudo: work-orders/01.md / simplify (ok)",
      "collaudo: work-orders/01.md / implement (ok)",
      "baseline",
    ]);
    const author = await sh(rig.repo, "git", "log", "-1", "--format=%an <%ae>");
    expect(author).toBe("collaudo <runner@collaudo.invalid>");
    const recs = await records();
    expect(recs.map((r) => [r.phase, r.outcome, r.flags.empty_diff])).toEqual([
      ["implement", "ok", false],
      ["simplify", "ok", true],
      ["review", "ok", false],
    ]);
    expect(recs[0]?.diff_stat).toContain("1 file changed");
    expect(recs[0]?.end_commit).toBe(recs[1]?.start_commit ?? "");
  });

  test("runs claude from the repo with the phase's settings, substituted prompt and steering, and the token", async () => {
    await setup(clean());
    const base = await sh(rig.repo, "git", "rev-parse", "HEAD");
    await run();
    const [first, second, third] = await calls();
    expect(first?.prompt).toBe("/implement work-orders/01.md");
    expect(first?.steering).toContain(`Base is ${base}.`);
    expect(second?.prompt).toBe(`simplify changes since ${base}`);
    expect(third?.prompt).toBe(`/review ${base}`);
    const args = first?.args ?? [];
    for (const expected of [
      ["--output-format", "stream-json"],
      ["--model", "model-a"],
      ["--effort", "medium"],
    ]) {
      expect(args.join(" ")).toContain(expected.join(" "));
    }
    expect(args).toContain("--settings");
    expect(first?.config).toBe(join(rig.out, "claude-config"));
    expect(first?.token).toBe("secret-token");
    expect(
      await Bun.file(
        join(first?.config ?? "", "hooks", "guard-bash.sh"),
      ).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(first?.config ?? "", "settings.json")).exists(),
    ).toBe(true);
  });

  test("records the harness version per phase", async () => {
    await setup(clean(), { version: "2.1.400" });
    await run();
    expect((await records()).map((r) => r.harness_version)).toEqual([
      "2.1.400",
      "2.1.400",
      "2.1.400",
    ]);
  });

  test("records turns, tokens, model and utilisation from the session", async () => {
    await setup([
      {
        events: [
          init(["simplify"], "model-a-real"),
          rateLimit(0.3, 0.5),
          result("first", { num_turns: 2 }),
          rateLimit(0.4, 0.55),
          result("last", {
            num_turns: 3,
            modelUsage: { "model-a-real": { inputTokens: 7, outputTokens: 1 } },
          }),
        ],
      },
      {},
      {},
    ]);
    await run();
    const [first] = await records();
    expect(first?.turns).toBe(5);
    expect(first?.tokens).toEqual({
      "model-a-real": { inputTokens: 7, outputTokens: 1 },
    });
    expect(first?.model).toBe("model-a-real");
    expect(first?.five_hour).toEqual({ first: 0.3, last: 0.4 });
    expect(first?.seven_day_last).toBe(0.55);
    expect(first?.wall_ms).toBeGreaterThanOrEqual(0);
  });

  test("takes the summary from the last result when a session has several", async () => {
    await setup([
      { events: [init([]), result("Shall I go on?"), result("All done.")] },
      { events: [init([]), result("All done."), result("Shall I go on?")] },
      { events: ok() },
    ]);
    await run();
    const recs = await records();
    expect(recs[0]?.flags.asked).toBe(false);
    expect(recs[0]?.turns).toBe(2);
    expect(recs[1]?.flags.asked).toBe(true);
    expect(recs[1]?.outcome).toBe("ok");
  });
});

describe("outcomes", () => {
  test("a timeout is committed as it is and the next phase still runs", async () => {
    await setup(
      [
        { ...edit("partial.txt"), events: [init([])], hang: true },
        { events: ok() },
        { events: ok() },
      ],
      { workflow: WORKFLOW.replace("timeout: 5s", "timeout: 1s") },
    );
    const done = await run();
    expect(done.status).toBe("complete");
    const recs = await records();
    expect(recs.map((r) => r.outcome)).toEqual(["timeout", "ok", "ok"]);
    expect(
      await sh(rig.repo, "git", "show", "--stat", "--format=%s", "HEAD~2"),
    ).toContain("partial.txt");
    expect(recs[0]?.wall_ms).toBeGreaterThanOrEqual(900);
  }, 20_000);

  test("a failed result, a missing result and a crash are errors", async () => {
    await setup([
      {
        ...edit("x.txt"),
        events: [
          init([]),
          result("boom", { subtype: "error_max_turns", is_error: true }),
        ],
      },
      { events: [init([])] },
      { events: [init([]), result("fine")], exit: 1, stderr: "crashed" },
    ]);
    await run();
    const recs = await records();
    expect(recs.map((r) => r.outcome)).toEqual(["error", "error", "error"]);
    expect(await log()).toContain(
      "collaudo: work-orders/01.md / implement (error)",
    );
  });

  test("flags unexpected skills, permission denials and a moved HEAD", async () => {
    await setup([
      {
        ...edit("c.txt"),
        moveHead: true,
        events: [
          init(["simplify", "surprise"]),
          result("ok", {
            permission_denials: [
              { tool_name: "Bash", tool_input: { command: "git push" } },
            ],
          }),
        ],
      },
      { events: ok() },
      { events: ok() },
    ]);
    await run();
    const [first, second] = await records();
    expect(first?.flags.unexpected_skills).toEqual(["surprise"]);
    expect(first?.flags.head_moved).toBe(true);
    expect(first?.flags.permission_denials).toEqual([
      { tool: "Bash", input: '{"command":"git push"}' },
    ]);
    expect(first?.flags.empty_diff).toBe(false);
    expect(second?.flags.head_moved).toBe(false);
    expect(second?.flags.unexpected_skills).toEqual([]);
  });

  test("records each skill the session called and each sub-agent it launched", async () => {
    await setup([
      {
        ...edit("d.txt"),
        events: [
          init(["tdd", "code-review"]),
          toolUses(["Skill", { skill: "tdd" }], ["Bash", { command: "ls" }]),
          toolUses(
            ["Skill", { skill: "code-review", args: "since HEAD" }],
            ["Agent", { description: "Standards review" }],
            ["Agent", { description: "Spec review" }],
          ),
          result("ok"),
        ],
      },
      { events: ok() },
      { events: ok() },
    ]);
    await run();
    const [first, second] = await records();
    expect(first?.skills_called).toEqual(["tdd", "code-review"]);
    expect(first?.subagents).toBe(2);
    expect(second?.skills_called).toEqual([]);
    expect(second?.subagents).toBe(0);
  });
});

describe("handing back", () => {
  test("a closed gate hands back without running claude, waiting or committing", async () => {
    await setup([{ events: ok() }]);
    const before = await sh(rig.repo, "git", "rev-parse", "HEAD");
    const done = await run({
      utilisation: {
        five_hour: { utilization: 0.91, resets_at: "2026-11-28T03:00:00.000Z" },
        seven_day: { utilization: 0.2 },
      },
    });
    expect(done).toEqual({
      dispatch: "d1",
      status: "handed_back",
      reason: "paused_for_headroom",
      reset_at: "2026-11-28T03:00:00.000Z",
      next_phase: { index: 0, name: "implement" },
    });
    expect(await Bun.file(`${rig.scriptPath}.calls`).exists()).toBe(false);
    expect(await sh(rig.repo, "git", "rev-parse", "HEAD")).toBe(before);
    const [record] = await records();
    expect(record?.outcome).toBe("not_run");
    expect(record?.handback).toBe("paused_for_headroom");
  });

  test("a weekly reading at 90% also closes the gate", async () => {
    await setup([{ events: ok() }]);
    const done = await run({
      utilisation: {
        seven_day: { utilization: 0.9, resets_at: "2026-12-01T00:00:00.000Z" },
      },
    });
    expect(done.reason).toBe("paused_for_headroom");
    expect(done.reset_at).toBe("2026-12-01T00:00:00.000Z");
  });

  test("the gate uses the latest reading, so a phase can close it for the next", async () => {
    await setup([
      {
        ...edit("a.txt"),
        events: [
          init([]),
          rateLimit(0.95, 0.4, { five: 1_800_000_000 }),
          result("ok"),
        ],
      },
      { events: ok() },
    ]);
    const done = await run();
    expect(done.status).toBe("handed_back");
    expect(done.reason).toBe("paused_for_headroom");
    expect(done.next_phase).toEqual({ index: 1, name: "simplify" });
    expect(done.reset_at).toBe(new Date(1_800_000_000_000).toISOString());
    expect((await records()).map((r) => r.outcome)).toEqual(["ok", "not_run"]);
  });

  test("usage_limit rolls the tree back to the phase's start and hands back", async () => {
    await setup([
      { ...edit("kept.txt"), events: ok() },
      {
        ...edit("lost.txt"),
        moveHead: true,
        events: [init([]), rejected(1_800_000_000)],
        exit: 1,
      },
    ]);
    const done = await run();
    const afterFirst = (await records())[0]?.end_commit;
    expect(done).toEqual({
      dispatch: "d1",
      status: "handed_back",
      reason: "usage_limit",
      reset_at: new Date(1_800_000_000_000).toISOString(),
      next_phase: { index: 1, name: "simplify" },
    });
    expect(await sh(rig.repo, "git", "rev-parse", "HEAD")).toBe(
      afterFirst ?? "",
    );
    expect(await sh(rig.repo, "git", "status", "--porcelain")).toBe("");
    expect(await Bun.file(join(rig.repo, "lost.txt")).exists()).toBe(false);
    expect(await Bun.file(join(rig.repo, "kept.txt")).exists()).toBe(true);
    const recs = await records();
    expect(recs[1]?.outcome).toBe("usage_limit");
    expect(recs[1]?.handback).toBe("usage_limit");
    expect(recs[1]?.flags.head_moved).toBe(true);
    expect(recs[1]?.end_commit).toBe(recs[1]?.start_commit ?? "");
  });

  test("a limit message in an error result is a usage_limit too", async () => {
    await setup([
      {
        events: [
          init([]),
          result("You've hit your session limit · resets 3:45pm", {
            is_error: true,
            subtype: "error_during_execution",
          }),
        ],
      },
    ]);
    const done = await run();
    expect(done.reason).toBe("usage_limit");
  });

  test("a re-dispatch from a later phase keeps the work order's base", async () => {
    await setup([
      { ...edit("a.txt"), events: ok() },
      { events: [init([]), rejected(1_800_000_000)] },
      { events: ok() },
      { events: ok() },
    ]);
    const base = await sh(rig.repo, "git", "rev-parse", "HEAD");
    await run();
    await run({ id: "d2", from_phase: 1 });
    const all = await calls();
    expect(all.at(-2)?.prompt).toBe(`simplify changes since ${base}`);
    expect(all.at(-1)?.prompt).toBe(`/review ${base}`);
    expect((await records()).map((r) => r.outcome)).toEqual([
      "ok",
      "usage_limit",
      "ok",
      "ok",
    ]);
  });
});

describe("the done-marker and the Task", () => {
  test("is written after the phase records and before the Task is released", async () => {
    await setup(clean());
    const trace = join(rig.dir, "sprite-env.log");
    const fake = join(rig.binDir, "sprite-env");
    await writeFile(
      fake,
      `#!/bin/bash\necho "$3 $4 records=$(wc -l < ${rig.out}/phases.jsonl 2>/dev/null | tr -d ' ') marker=$([ -f ${rig.out}/done.json ] && echo yes || echo no)" >> ${trace}\n`,
    );
    await chmod(fake, 0o755);
    await mkdir(rig.out, { recursive: true });
    await writeFile(join(rig.out, "done.json"), '{"dispatch":"stale"}');
    const done = await run(
      {},
      { heartbeat: { command: fake, intervalMs: 50 } },
    );
    const lines = (await readFile(trace, "utf8")).trim().split("\n");
    expect(lines[0]).toStartWith("POST /v1/tasks records= marker=no");
    expect(lines.at(-1)).toBe("DELETE /v1/tasks/cantiere records=3 marker=yes");
    const marker: unknown = JSON.parse(
      await readFile(join(rig.out, "done.json"), "utf8"),
    );
    expect(marker).toEqual(done);
    expect(done.dispatch).toBe("d1");
  });
});

describe("the shipped runner", () => {
  test("is one self-contained file that runs from the command line", async () => {
    await setup(clean());
    const file = join(rig.dir, "shipped", "runner.js");
    await buildRunner(file);
    const dispatchFile = join(rig.dir, "dispatch.json");
    await writeFile(dispatchFile, JSON.stringify(dispatchOf()));
    const code = await Bun.spawn(
      [
        "bun",
        file,
        "--dispatch",
        dispatchFile,
        "--bundle",
        rig.bundle,
        "--repo",
        rig.repo,
        "--out",
        rig.out,
        "--token-file",
        rig.tokenFile,
      ],
      {
        cwd: rig.dir,
        env: process.env,
        stdout: "ignore",
        stderr: "inherit",
      },
    ).exited;
    expect(code).toBe(0);
    expect((await records()).map((r) => r.outcome)).toEqual(["ok", "ok", "ok"]);
    const text = await readFile(file, "utf8");
    expect(text).not.toMatch(/from ["']\.\.?\//u);
  }, 20_000);
});
