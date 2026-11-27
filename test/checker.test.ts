import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { runChecker } from "../src/checker/index.ts";
import { BASELINE_MESSAGE, measureSize } from "../src/checker/size.ts";
import { SPRITE_PREFIX } from "../src/gara.ts";
import { FakeFleet } from "./fake-fleet.ts";
import {
  type FakeSession,
  init,
  installFakeClaude,
  result,
} from "./harness.ts";
import { isObj } from "../src/workflow.ts";

let dir = "";
let fleet: FakeFleet | undefined;

afterEach(async () => {
  await fleet?.destroyAll();
  fleet = undefined;
  await rm(dir, { recursive: true, force: true });
});

const sh = async (cwd: string, ...cmd: string[]): Promise<string> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed: ${err}`);
  return out.trim();
};

const GIT = ["git", "-c", "user.name=t", "-c", "user.email=t@t"];

async function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** A stand-in for `scc`: counts lines per extension and prints scc's JSON. */
async function fakeScc(): Promise<string> {
  const file = join(dir, "scc");
  await writeFile(
    file,
    `#!/usr/bin/env bun
import { readFileSync } from "node:fs";
const names = { ts: "TypeScript", js: "JavaScript", md: "Markdown", json: "JSON" };
const by = {};
for (const f of process.argv.slice(4)) {
  const name = names[f.split(".").pop()] ?? "Other";
  by[name] ??= { Name: name, Lines: 0, Count: 0 };
  by[name].Lines += readFileSync(f, "utf8").split("\\n").length - 1;
  by[name].Count += 1;
}
console.log(JSON.stringify(Object.values(by)));
`,
  );
  await chmod(file, 0o755);
  return file;
}

/** A repo with a baseline commit holding `blueprint/`, then the impresa's work, bundled. */
async function bundled(
  baseline: Record<string, string>,
  work: Record<string, string>,
  bundle = join(dir, "repo.bundle"),
): Promise<string> {
  const repo = join(dir, "repo");
  await mkdir(repo, { recursive: true });
  await sh(repo, "git", "init", "-q");
  await write(repo, { "blueprint/spec.md": "spec\n", ...baseline });
  await sh(repo, ...GIT, "add", "-A");
  await sh(repo, ...GIT, "commit", "-q", "-m", BASELINE_MESSAGE);
  await write(repo, work);
  await sh(repo, ...GIT, "add", "-A", "-f");
  await sh(repo, ...GIT, "commit", "-q", "--allow-empty", "-m", "work");
  await sh(repo, "git", "bundle", "create", bundle, "--all");
  return bundle;
}

describe("size", () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "size-"));
  });

  test("counts what was added since the baseline, minus blueprint, lockfiles and vendored or generated folders", async () => {
    const bundle = await bundled(
      {
        "package.json": JSON.stringify({ dependencies: { hono: "1" } }) + "\n",
        "src/old.ts": "a\nb\n",
      },
      {
        "package.json":
          JSON.stringify({
            dependencies: { hono: "1", zod: "3" },
            devDependencies: { "@types/bun": "1" },
          }) + "\n",
        "src/old.ts": "a\nb\nc\n",
        "src/app.ts": "1\n2\n3\n4\n",
        "src/app.test.ts": "1\n2\n",
        "web/index.js": "x\ny\n",
        "README.md": "hi\n",
        "blueprint/spec.md": "changed\nspec\n",
        "blueprint/notes.md": "n\n",
        "bun.lock": "lock\nlock\n",
        "node_modules/dep/index.js": "dep\n",
        "dist/bundle.js": "dist\n",
        "src/vendor/lib.js": "v\n",
        "src/generated/types.ts": "g\n",
        "src/ui.min.js": "m\n",
      },
    );
    expect(await measureSize(bundle, await fakeScc())).toEqual({
      lines_by_language: {
        TypeScript: 1 + 4 + 2,
        JavaScript: 2,
        Markdown: 1,
        JSON: 1,
      },
      files_added: 4,
      dependencies_added: ["@types/bun", "zod"],
    });
  });

  test("reports n/a dependencies when no manifest exists", async () => {
    const bundle = await bundled({}, { "main.ts": "a\n" });
    const size = await measureSize(bundle, await fakeScc());
    expect(size.dependencies_added).toBe("n/a");
    expect(size.files_added).toBe(1);
  });

  test("reads a python manifest when there is no package.json", async () => {
    const bundle = await bundled(
      { "requirements.txt": "flask==2\n" },
      { "requirements.txt": "flask==2\n# note\nrequests>=2\n" },
    );
    expect(
      (await measureSize(bundle, await fakeScc())).dependencies_added,
    ).toEqual(["requests"]);
  });

  test("reports zero for a cantiere that added nothing", async () => {
    const bundle = await bundled({}, {});
    expect(await measureSize(bundle, await fakeScc())).toEqual({
      lines_by_language: {},
      files_added: 0,
      dependencies_added: "n/a",
    });
  });
});

const VALID = {
  scores: {
    structure: { score: 4, reason: "Clear modules." },
    readability: { score: 3, reason: "Mostly fine." },
    test_quality: { score: 2, reason: "Thin." },
    robustness: { score: 5, reason: "Validates input." },
  },
  tests: {
    command: "bun test",
    count: 12,
    passed: 11,
    failed: 1,
    outcome: "failing",
  },
};

const WORKER = `${SPRITE_PREFIX}worker`;

/** Words that would tell the reviewer where the code came from. */
const TELLTALE =
  /collaudo|hidden|suite|workflow|template|code-review|simplify/iu;

async function worker(sessions: FakeSession[]) {
  dir = await mkdtemp(join(tmpdir(), "review-"));
  const { binDir, scriptPath } = await installFakeClaude(dir, {
    version: "9.9.9",
    sessions,
  });
  const fake = new FakeFleet(join(dir, "fleet"), {
    PATH: binDir,
    FAKE_CLAUDE_SCRIPT: scriptPath,
  });
  fleet = fake;
  await fake.create(WORKER, ["collaudo-worker"]);
  const home = fake.home(WORKER);
  await write(home, {
    "cantiere/blueprint/spec.md": "the spec\n",
    "cantiere/blueprint/work-orders/01-first.md": "wo\n",
    "cantiere/AGENTS.md": "notes\n",
    "cantiere/src/app.ts": "export {};\n",
    "secrets/claude-token": "secret-token\n",
  });
  const cantiere = join(home, "cantiere");
  await sh(cantiere, "git", "init", "-q");
  await sh(cantiere, ...GIT, "add", "-A");
  await sh(cantiere, ...GIT, "commit", "-q", "-m", "implement: work");
  const recordDir = join(dir, "record");
  await mkdir(recordDir, { recursive: true });
  return { home, scriptPath, recordDir, fleet: fake };
}

interface Call {
  prompt: string;
  args: string[];
  cwd: string;
  steering: string;
  config: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

const calls = async (scriptPath: string): Promise<Call[]> =>
  (await readFile(`${scriptPath}.calls`, "utf8"))
    .trim()
    .split("\n")
    .map((line): Call => {
      const v: unknown = JSON.parse(line);
      if (!isObj(v)) throw new Error("bad call record");
      const args = v["args"];
      return {
        prompt: text(v["prompt"]),
        args: Array.isArray(args) ? args.map((a) => text(a)) : [],
        cwd: text(v["cwd"]),
        steering: text(v["steering"]),
        config: text(v["config"]),
      };
    });

const withBundle = (recordDir: string) =>
  bundled(
    { "a.ts": "1\n2\n" },
    { "b.ts": "1\n" },
    join(recordDir, "repo.bundle"),
  );

/** A session whose final answer is `answer`. */
const answering = (answer: string): FakeSession => ({
  events: [init([]), result(answer)],
});

/** Sets up a worker for these sessions and an archived bundle, then returns how to run the checker. */
async function checking(sessions: FakeSession[], { bundle = true } = {}) {
  const setup = await worker(sessions);
  if (bundle) await withBundle(setup.recordDir);
  const scc = await fakeScc();
  const check = () =>
    runChecker({
      fleet: setup.fleet,
      sprite: WORKER,
      recordDir: setup.recordDir,
      scc,
    });
  return { ...setup, check };
}

describe("the reviewer", () => {
  test("records scores, reasons and the test record from one Opus session on its own config", async () => {
    const { check, scriptPath } = await checking([
      answering(`\`\`\`json\n${JSON.stringify(VALID)}\n\`\`\``),
    ]);
    expect(await check()).toMatchObject({
      outcome: "ok",
      errors: [],
      review: VALID,
      size: { files_added: 1 },
    });

    const [call, ...rest] = await calls(scriptPath);
    expect(rest).toEqual([]);
    expect(call?.cwd).toEndWith("/review");
    expect(call?.config).toEndWith("/review-config");
    const flag = (name: string) =>
      call?.args[call.args.indexOf(`--${name}`) + 1];
    expect(flag("model")).toBe("claude-opus-5-5");
    expect(flag("effort")).toBe("high");
  });

  test("is blind to who built the code, uses no skill and may not edit", async () => {
    const { check, scriptPath, home } = await checking([
      answering(JSON.stringify(VALID)),
    ]);
    // A stand-in that also reports what the session could see.
    const claude = join(dir, "bin", "claude");
    const original = await readFile(claude, "utf8");
    await writeFile(
      claude,
      original.replace(
        "const session =",
        `spawnSync("sh", ["-c", 'find . > "$HOME/seen-files.txt"; cp "$0" "$HOME/seen-settings.json"', args[args.indexOf("--settings") + 1]]);\nconst session =`,
      ),
    );
    await check();
    const files = await readFile(join(home, "seen-files.txt"), "utf8");
    expect(files).not.toContain(".git");
    expect(files).toContain("blueprint/spec.md");
    expect(files).not.toContain("work-orders");
    const settings = await readFile(join(home, "seen-settings.json"), "utf8");
    for (const tool of ["Edit", "Write", "Skill"]) {
      expect(settings).toContain(`"${tool}"`);
    }

    const [call] = await calls(scriptPath);
    expect(call?.prompt).not.toMatch(TELLTALE);
    expect(call?.steering).not.toMatch(TELLTALE);
    expect(call?.prompt).toContain("blueprint/spec.md");
    for (const dimension of [
      "structure",
      "readability",
      "test_quality",
      "robustness",
    ]) {
      expect(call?.prompt).toContain(`### ${dimension}\n- 1: `);
    }
    expect(await readFile(join(home, "cantiere", "AGENTS.md"), "utf8")).toBe(
      "notes\n",
    );
  });

  test.each([
    ["not JSON", "looks good to me"],
    [
      "a score out of range",
      JSON.stringify({
        ...VALID,
        scores: { ...VALID.scores, structure: { score: 6, reason: "x" } },
      }),
    ],
    [
      "an unknown test outcome",
      JSON.stringify({ ...VALID, tests: { ...VALID.tests, outcome: "ok" } }),
    ],
    [
      "a missing reason",
      JSON.stringify({
        ...VALID,
        scores: { ...VALID.scores, robustness: { score: 3 } },
      }),
    ],
  ])(
    "invalid output (%s) makes the outcome error and still reports size",
    async (_name, answer) => {
      const { check } = await checking([answering(answer)]);
      const record = await check();
      expect(record.outcome).toBe("error");
      expect(record.review).toBeNull();
      expect(record.errors[0]).toStartWith("review: ");
      expect(record.size).toMatchObject({ files_added: 1 });
    },
  );

  test("a failing session makes the outcome error and still reports size", async () => {
    const { check } = await checking([{ exit: 1, stderr: "boom", events: [] }]);
    const record = await check();
    expect(record).toMatchObject({ outcome: "error", review: null });
    expect(record.size).toMatchObject({ files_added: 1 });
  });

  test("an error result is a failed session", async () => {
    const { check } = await checking([
      {
        events: [
          init([]),
          result("API Error", {
            is_error: true,
            subtype: "error_during_execution",
          }),
        ],
      },
    ]);
    expect((await check()).outcome).toBe("error");
  });

  test("a missing archive bundle makes size null but the review is kept", async () => {
    const { check } = await checking([answering(JSON.stringify(VALID))], {
      bundle: false,
    });
    expect(await check()).toMatchObject({
      outcome: "error",
      size: null,
      review: VALID,
    });
  });

  test("accepts null counts for a repo without tests, and rejects a negative count", async () => {
    const none = {
      command: null,
      count: null,
      passed: null,
      failed: null,
      outcome: "no_tests",
    };
    const { check } = await checking([
      answering(JSON.stringify({ ...VALID, tests: none })),
      answering(
        JSON.stringify({ ...VALID, tests: { ...VALID.tests, failed: -1 } }),
      ),
    ]);
    expect((await check()).review?.tests).toMatchObject(none);
    expect((await check()).outcome).toBe("error");
  });
});
