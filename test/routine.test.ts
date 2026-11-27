import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../src/build.ts";
import { GaraError, parseGara } from "../src/gara.ts";
import { buildRunner } from "../src/runner-build.ts";
import { runGara } from "../src/routine.ts";
import { FakeFleet } from "./fake-fleet.ts";
import {
  init,
  installFakeClaude,
  rateLimit,
  rejection,
  result,
} from "./harness.ts";

const WORKFLOW = `
name: b
harness: claude-code
skills:
  implement: built-in
phases:
  - { name: implement, prompt: "/implement {work_order}", model: m, effort: medium, timeout: 1m, steering: "", guards: {} }
  - { name: simplify, prompt: "simplify since {work_order_base}", model: m, effort: low, timeout: 1m, steering: "", guards: {} }
`;

const sh = async (cwd: string, ...cmd: string[]): Promise<string> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed`);
  return out.trim();
};

const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));

let fleet = new FakeFleet("/nonexistent");
let dir = "";
/** The bundle and runner never change between tests, so they are built once. */
let built = { dir: "", bundle: "", runnerFile: "" };

beforeAll(async () => {
  const builtDir = await mkdtemp(join(tmpdir(), "routine-built-"));
  const workflowFile = join(builtDir, "b.yaml");
  await writeFile(workflowFile, WORKFLOW);
  const bundle = join(builtDir, "bundle-b");
  await buildBundle({
    workflowFile,
    outDir: bundle,
    source: { fetch: () => Promise.reject(new Error("offline")) },
  });
  const runnerFile = join(builtDir, "runner.js");
  await buildRunner(runnerFile);
  built = { dir: builtDir, bundle, runnerFile };
});

afterAll(async () => {
  await rm(built.dir, { recursive: true, force: true });
});

afterEach(async () => {
  await fleet.destroyAll();
  await rm(dir, { recursive: true, force: true });
});

const session = (file: string) => ({
  edits: [{ path: file, content: `${file}\n` }],
  events: [init(["implement"], "m"), rateLimit(0.1, 0.1), result("done")],
});

async function setup(scaffold: string) {
  dir = await mkdtemp(join(tmpdir(), "routine-"));
  const gara = parseGara(`
name: gara-1
blueprint: kanban@v1
templates:
  - { name: tmpl, scaffold: ${JSON.stringify(scaffold)} }
workflows: [workflows/b.yaml]
repetitions: 1
work_orders: 1
`);
  const blueprintDir = join(dir, "blueprint");
  await mkdir(join(blueprintDir, "work-orders"), { recursive: true });
  await writeFile(join(blueprintDir, "spec.md"), "the spec\n");
  await writeFile(join(blueprintDir, "work-orders", "01-first.md"), "wo one\n");
  await writeFile(
    join(blueprintDir, "work-orders", "02-second.md"),
    "wo two\n",
  );
  const { bundle, runnerFile } = built;
  const claudeTokenFile = join(dir, "claude-token");
  await writeFile(claudeTokenFile, "secret-token\n");
  const { binDir, scriptPath } = await installFakeClaude(dir, {
    version: "9.9.9",
    sessions: [session("a.txt"), session("b.txt")],
  });
  fleet = new FakeFleet(join(dir, "fleet"), {
    PATH: binDir,
    FAKE_CLAUDE_SCRIPT: scriptPath,
  });
  const archiveDir = join(dir, "archive");
  const run = () =>
    runGara({
      gara,
      bundles: { b: bundle },
      blueprintDir,
      archiveDir,
      fleet,
      runnerFile,
      claudeTokenFile,
      templateHead: () => Promise.resolve("abc123"),
      pollMs: 20,
    });
  return { run, archiveDir, scriptPath };
}

const SPRITE = "collaudo-gara-1-tmpl-b-1";
const SCAFFOLD =
  "git init -q && git remote add origin https://example.invalid/x.git && echo hi > README.md";

describe("a local gara of one cantiere and one work order", () => {
  test("carries the cantiere through its phases into the archive", async () => {
    const { run, archiveDir } = await setup(SCAFFOLD);
    await run();

    const cantiere = join(archiveDir, "cantieri", "gara-1-tmpl-b-1");
    const records = (await readFile(join(cantiere, "phases.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(records).toMatchObject([
      {
        phase: "implement",
        outcome: "ok",
        work_order: "blueprint/work-orders/01-first.md",
      },
      { phase: "simplify", outcome: "ok" },
    ]);

    const clone = join(dir, "clone");
    await sh(dir, "git", "clone", "-q", join(cantiere, "repo.bundle"), clone);
    const log = (await sh(clone, "git", "log", "--format=%s")).split("\n");
    expect(log).toHaveLength(3);
    expect(log.at(-1)).toBe("collaudo: baseline");
    expect(await readFile(join(clone, "blueprint", "spec.md"), "utf8")).toBe(
      "the spec\n",
    );
    expect(await readFile(join(clone, "b.txt"), "utf8")).toBe("b.txt\n");
    expect(await readFile(join(clone, "README.md"), "utf8")).toBe("hi\n");

    expect(await sh(join(cantiere, "transcripts"), "ls")).toContain(
      "implement.jsonl",
    );

    const provisioning = await readJson(join(cantiere, "provisioning.json"));
    expect(provisioning).toMatchObject({ template_commit: "abc123" });
    expect(JSON.stringify(provisioning)).toContain("git version");

    expect(await readJson(join(archiveDir, "state.json"))).toEqual({
      dispatched: null,
      completed: [
        {
          cantiere: "gara-1-tmpl-b-1",
          work_order: "blueprint/work-orders/01-first.md",
        },
      ],
    });
  });

  test("leaves the worker's repo a local one, holding only the Claude token", async () => {
    const { run } = await setup(SCAFFOLD);
    await run();
    const home = fleet.home(SPRITE);
    expect(await sh(join(home, "cantiere"), "git", "remote")).toBe("");
    const token = join(home, "secrets", "claude-token");
    expect((await stat(token)).mode & 0o777).toBe(0o600);
    expect(await sh(home, "ls", "secrets")).toBe("claude-token");
    expect(fleet.names()).toEqual([SPRITE]);
  });

  test("makes a git repo of a bare template", async () => {
    const { run, archiveDir } = await setup("");
    await run();
    expect(
      await readJson(
        join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "provisioning.json"),
      ),
    ).toMatchObject({ template_commit: null });
    const repo = join(fleet.home(SPRITE), "cantiere");
    expect(await sh(repo, "git", "rev-list", "--count", "HEAD")).toBe("3");
  });

  test("stops on a scaffold failure before any usage is spent", async () => {
    const { run, scriptPath } = await setup("exit 3");
    expect(await rejection(run())).toBeInstanceOf(GaraError);
    expect(await Bun.file(`${scriptPath}.count`).exists()).toBe(false);
  });
});
