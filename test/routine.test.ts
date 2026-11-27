import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../src/build.ts";
import { GaraError, MAIN_SPRITE, parseGara } from "../src/gara.ts";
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

const REPO = join(import.meta.dir, "..");
const REFERENCE = join(REPO, "reference");
const BROKEN_SERVE = "#!/bin/sh\necho 'serve: cannot start' >&2\nexit 1\n";

const BROWSERS =
  process.env["PLAYWRIGHT_BROWSERS_PATH"] ??
  (process.platform === "darwin"
    ? join(homedir(), "Library", "Caches", "ms-playwright")
    : join(homedir(), ".cache", "ms-playwright"));

/** Time that only moves when something sleeps, so a 60 s wait costs nothing. */
const virtualClock = () => {
  let offset = 0;
  return {
    now: () => Date.now() + offset,
    sleep: async (ms: number) => {
      offset += ms;
      await Bun.sleep(10);
    },
  };
};

const session = (file: string, app: "reference" | "broken") => ({
  edits: [
    { path: file, content: `${file}\n` },
    ...(app === "broken"
      ? [{ path: "serve", content: BROKEN_SERVE, executable: true }]
      : []),
  ],
  ...(app === "reference" ? { layDown: REFERENCE } : {}),
  events: [init(["implement"], "m"), rateLimit(0.1, 0.1), result("done")],
});

async function setup(
  scaffold: string,
  {
    app = "broken",
    workOrders = "1",
  }: { app?: "reference" | "broken"; workOrders?: string } = {},
) {
  dir = await mkdtemp(join(tmpdir(), "routine-"));
  const gara = parseGara(`
name: gara-1
blueprint: kanban@v1
templates:
  - { name: tmpl, scaffold: ${JSON.stringify(scaffold)} }
workflows: [workflows/b.yaml]
repetitions: 1
work_orders: ${workOrders}
`);
  const blueprintDir = join(dir, "blueprint");
  await mkdir(join(blueprintDir, "work-orders"), { recursive: true });
  await writeFile(join(blueprintDir, "spec.md"), "the spec\n");
  await writeFile(join(blueprintDir, "work-orders", "01-first.md"), "wo one\n");
  for (const n of [2, 3, 4, 5, 6]) {
    await writeFile(
      join(blueprintDir, "work-orders", `0${n}-more.md`),
      `wo ${n}\n`,
    );
  }
  const { bundle, runnerFile } = built;
  const claudeTokenFile = join(dir, "claude-token");
  await writeFile(claudeTokenFile, "secret-token\n");
  const { binDir, scriptPath } = await installFakeClaude(dir, {
    version: "9.9.9",
    sessions: ["a.txt", "b.txt", "c.txt", "d.txt"].map((f) => session(f, app)),
  });
  const collaudoBin = join(binDir, "collaudo");
  await writeFile(
    collaudoBin,
    `#!/bin/sh\nexec bun ${JSON.stringify(join(REPO, "src", "index.ts"))} "$@"\n`,
  );
  await chmod(collaudoBin, 0o755);
  fleet = new FakeFleet(join(dir, "fleet"), {
    PATH: binDir,
    FAKE_CLAUDE_SCRIPT: scriptPath,
    PLAYWRIGHT_BROWSERS_PATH: BROWSERS,
  });
  await fleet.create(MAIN_SPRITE, [MAIN_SPRITE]);
  const clock = virtualClock();
  const archiveDir = join(dir, "archive");
  const appPort = 18_300 + Math.floor(Math.random() * 600);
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
      ...(app === "reference"
        ? { startPollMs: 50 }
        : { clock, startPollMs: 1000 }),
      appPort,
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

  test("leaves the worker's repo a local one, holding the Claude token mode 600 until it is dropped before the URL opens", async () => {
    const { run } = await setup(SCAFFOLD);
    const secrets = () => join(fleet.home(SPRITE), "secrets");
    let tokenMode: number | undefined;
    let secretsWhenPublic: string | undefined;
    const registerService = fleet.registerService.bind(fleet);
    fleet.registerService = async (name, service) => {
      tokenMode = (await stat(join(secrets(), "claude-token"))).mode & 0o777;
      await registerService(name, service);
    };
    const setUrlAuth = fleet.setUrlAuth.bind(fleet);
    fleet.setUrlAuth = async (name, auth) => {
      secretsWhenPublic = await sh(secrets(), "ls");
      await setUrlAuth(name, auth);
    };
    await run();
    const home = fleet.home(SPRITE);
    expect(await sh(join(home, "cantiere"), "git", "remote")).toBe("");
    expect(tokenMode).toBe(0o600);
    expect(secretsWhenPublic).toBe("");
    expect(await sh(home, "ls", "secrets")).toBe("");
    expect(fleet.names().toSorted()).toEqual([SPRITE, MAIN_SPRITE]);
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

interface CollaudoRecord {
  started: boolean;
  start_ms: number | null;
  last_line: string | null;
  results: { story: number; passed: boolean }[];
  stories: { story: number; state: string; result: string | null }[];
}

const isRecord = (v: unknown): v is CollaudoRecord =>
  typeof v === "object" &&
  v !== null &&
  "started" in v &&
  "results" in v &&
  "stories" in v;

const record = async (archiveDir: string): Promise<CollaudoRecord> => {
  const parsed = await readJson(
    join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "collaudo.json"),
  );
  if (!isRecord(parsed)) throw new Error("not a collaudo record");
  return parsed;
};

describe("the collaudo of a finished cantiere", () => {
  test("judges a started app 40/40, then drops the token and opens the URL", async () => {
    const { run, archiveDir } = await setup(SCAFFOLD, {
      app: "reference",
      workOrders: "all",
    });
    await run();
    const collaudo = await record(archiveDir);
    expect(collaudo.started).toBe(true);
    expect(collaudo.start_ms).toBeGreaterThanOrEqual(0);
    expect(collaudo.stories).toHaveLength(40);
    expect(collaudo.stories.filter((s) => s.state !== "accepted")).toEqual([]);
    expect(collaudo.results.length).toBeGreaterThanOrEqual(40);

    const home = fleet.home(SPRITE);
    expect(await sh(home, "ls", "secrets")).toBe("");
    expect(await sh(home, "ls", "-a")).not.toContain("suite");
    const visitor = await fetch(fleet.urlOf(SPRITE));
    expect(visitor.status).toBe(200);
  }, 180_000);

  test("records a cantiere whose ./serve never answers as did not start, at 60 s", async () => {
    const { run, archiveDir } = await setup(SCAFFOLD);
    await run();
    const collaudo = await record(archiveDir);
    expect(collaudo).toMatchObject({
      started: false,
      start_ms: null,
      last_line: "serve: cannot start",
      results: [],
    });
    expect(collaudo.stories).toHaveLength(40);
    expect(new Set(collaudo.stories.map((s) => s.state))).toEqual(
      new Set(["app never answered"]),
    );
    expect(await sh(fleet.home(SPRITE), "ls", "secrets")).toBe("");
    expect((await fetch(fleet.urlOf(SPRITE))).status).toBe(502);
  });

  test("shows the stories of unattempted work orders as not attempted, keeping the real result", async () => {
    const { run, archiveDir } = await setup(SCAFFOLD, {
      app: "reference",
      workOrders: "3",
    });
    await run();
    const collaudo = await record(archiveDir);
    const attempted = collaudo.stories.filter(
      (s) => s.state !== "not attempted",
    );
    const skipped = collaudo.stories.filter((s) => s.state === "not attempted");
    expect(attempted.length).toBeGreaterThan(0);
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.filter((s) => s.result !== "accepted")).toEqual([]);
  }, 180_000);
});
