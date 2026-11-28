import { afterAll, afterEach, beforeAll } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../src/build.ts";
import { MAIN_SPRITE, parseGara } from "../src/gara.ts";
import { parseState } from "../src/routine-state.ts";
import { parsePhaseRecords } from "../src/runner.ts";
import { buildRunner, buildSuite } from "../src/worker-scripts.ts";
import {
  listWorkOrders,
  runGara,
  type RoutineOptions,
} from "../src/routine.ts";
import { FakeFleet } from "./fake-fleet.ts";
import {
  type FakeSession,
  init,
  installFakeClaude,
  rateLimit,
  result,
} from "./harness.ts";
import { isObj, isStrList } from "../src/workflow.ts";

const workflowText = (name: string) => `
name: ${name}
harness: claude-code
skills:
  implement: built-in
phases:
  - { name: implement, prompt: "/implement {work_order}", model: m, effort: medium, timeout: 1m, steering: "", guards: {} }
  - { name: simplify, prompt: "simplify since {work_order_base}", model: m, effort: low, timeout: 1m, steering: "", guards: {} }
`;

export const sh = async (cwd: string, ...cmd: string[]): Promise<string> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed`);
  return out.trim();
};

export const readState = async (archiveDir: string) =>
  parseState(await readFile(join(archiveDir, "state.json"), "utf8"));

interface Call {
  probe: boolean;
  cwd: string;
  args: string[];
}

const toCall = (line: string): Call => {
  const parsed: unknown = JSON.parse(line);
  if (
    !isObj(parsed) ||
    typeof parsed["probe"] !== "boolean" ||
    typeof parsed["cwd"] !== "string" ||
    !isStrList(parsed["args"])
  ) {
    throw new TypeError(`not a recorded call: ${line}`);
  }
  return { probe: parsed["probe"], cwd: parsed["cwd"], args: parsed["args"] };
};

/** Every fake `claude -p` session a gara started, in order. */
export const readCalls = async (scriptPath: string): Promise<Call[]> =>
  (await readFile(`${scriptPath}.calls`, "utf8"))
    .trim()
    .split("\n")
    .map((line) => toCall(line));

/** How many sessions took a phase, as opposed to the probe's and the reviewer's. */
export const phaseSessions = async (scriptPath: string): Promise<number> =>
  (await readCalls(scriptPath)).filter((c) => c.cwd.endsWith("/cantiere"))
    .length;

/** Each phase record of a cantiere as `phase:outcome`. */
export const outcomes = async (
  archiveDir: string,
  id: string,
): Promise<string[]> =>
  parsePhaseRecords(
    await readFile(join(archiveDir, "cantieri", id, "phases.jsonl"), "utf8"),
  ).map((record) => `${record.phase}:${record.outcome}`);

/** Whether a command a worker is asked to run starts the runner, for the work order named. */
export const startsRunner = (cmd: string[], workOrder = "") =>
  cmd.some((word) => word.includes("collaudo/runner.js")) &&
  cmd.join(" ").includes(workOrder);

export const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));

const REPO = join(import.meta.dir, "..");
const REFERENCE = join(REPO, "reference");
const BROKEN_SERVE =
  '#!/bin/sh\necho "serve: cannot start (NODE_ENV=$NODE_ENV)" >&2\nexit 1\n';

const BROWSERS =
  process.env["PLAYWRIGHT_BROWSERS_PATH"] ??
  (process.platform === "darwin"
    ? join(homedir(), "Library", "Caches", "ms-playwright")
    : join(homedir(), ".cache", "ms-playwright"));

/** Time that only moves when something sleeps, so a 60 s wait costs nothing. */
const virtualClock = () => {
  let offset = 0;
  const sleeps: number[] = [];
  return {
    now: () => Date.now() + offset,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      offset += ms;
      await Bun.sleep(10);
    },
    sleeps,
  };
};

/** A port nothing listens on, from the OS, so test files running in parallel don't share one. */
const freePort = (): number => {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const port = probe.port;
  void probe.stop(true);
  if (port === undefined) throw new Error("the OS gave no port");
  return port;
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

export const SPRITE = "collaudo-gara-1-tmpl-b-1";
export const SCAFFOLD =
  "git init -q && git remote add origin https://example.invalid/x.git && echo hi > README.md";

export interface CollaudoRecord {
  started: boolean;
  start_ms: number | null;
  last_line: string | null;
  results: { story: number; name: string; passed: boolean; error?: string }[];
  stories: { story: number; state: string; result: string | null }[];
  url_public?: boolean;
}

const isRecord = (v: unknown): v is CollaudoRecord =>
  typeof v === "object" &&
  v !== null &&
  "started" in v &&
  "results" in v &&
  "stories" in v;

export const record = async (
  archiveDir: string,
  id = "gara-1-tmpl-b-1",
): Promise<CollaudoRecord> => {
  const parsed = await readJson(
    join(archiveDir, "cantieri", id, "collaudo.json"),
  );
  if (!isRecord(parsed)) throw new Error("not a collaudo record");
  return parsed;
};

/** Registers the hooks of a test file that runs a gara against the fake fleet; call it once at the top level. */
export function useRig() {
  const fleets: FakeFleet[] = [];
  const dirs: string[] = [];
  /** The bundles, the runner and the suite never change between tests, so they are built once. */
  let built = {
    dir: "",
    bundles: {} as Record<string, string>,
    runnerFile: "",
    suiteFile: "",
  };

  beforeAll(async () => {
    const builtDir = await mkdtemp(join(tmpdir(), "routine-built-"));
    const bundles: Record<string, string> = {};
    for (const name of ["a", "b"]) {
      const workflowFile = join(builtDir, `${name}.yaml`);
      await writeFile(workflowFile, workflowText(name));
      bundles[name] = join(builtDir, `bundle-${name}`);
      await buildBundle({
        workflowFile,
        outDir: bundles[name],
        source: { fetch: () => Promise.reject(new Error("offline")) },
      });
    }
    const runnerFile = join(builtDir, "runner.js");
    await buildRunner(runnerFile);
    const suiteFile = join(builtDir, "suite.js");
    await buildSuite(suiteFile);
    built = { dir: builtDir, bundles, runnerFile, suiteFile };
  });

  afterAll(async () => {
    await rm(built.dir, { recursive: true, force: true });
  });

  afterEach(async () => {
    for (const fleet of fleets.splice(0)) await fleet.destroyAll();
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function setup(
    scaffold: string,
    {
      app = "broken",
      workOrders = "1",
      mailer,
      templates = ["tmpl"],
      workflows = ["b"],
      sessions,
      probe,
      archive = false,
    }: {
      app?: "reference" | "broken";
      workOrders?: string;
      mailer?: NonNullable<RoutineOptions["email"]>["mailer"];
      templates?: string[];
      workflows?: string[];
      /** What each `claude` session does, in the order they are started. */
      sessions?: FakeSession[];
      probe?: FakeSession;
      /** Leaves the gara's `gara.yaml` and `gara.json` in the archive, as launch does. */
      archive?: boolean;
    } = {},
  ) {
    const dir = await mkdtemp(join(tmpdir(), "routine-"));
    dirs.push(dir);
    const config = `
name: gara-1
blueprint: kanban@v1
templates:
${templates.map((t) => `  - { name: ${t}, scaffold: ${JSON.stringify(scaffold)} }`).join("\n")}
workflows: [${workflows.map((w) => `workflows/${w}.yaml`).join(", ")}]
repetitions: 1
work_orders: ${workOrders}
`;
    const gara = parseGara(config);
    const blueprintDir = join(dir, "blueprint");
    await mkdir(join(blueprintDir, "work-orders"), { recursive: true });
    await writeFile(join(blueprintDir, "spec.md"), "the spec\n");
    await writeFile(
      join(blueprintDir, "work-orders", "01-first.md"),
      "wo one\n",
    );
    for (const n of [2, 3, 4, 5, 6]) {
      await writeFile(
        join(blueprintDir, "work-orders", `0${n}-more.md`),
        `wo ${n}\n`,
      );
    }
    const { bundles, runnerFile, suiteFile } = built;
    const claudeTokenFile = join(dir, "claude-token");
    await writeFile(claudeTokenFile, "secret-token\n");
    const { binDir, scriptPath } = await installFakeClaude(dir, {
      version: "9.9.9",
      sessions:
        sessions ??
        ["a.txt", "b.txt", "c.txt", "d.txt"].map((f) => session(f, app)),
      ...(probe === undefined ? {} : { probe }),
    });
    const collaudoBin = join(binDir, "collaudo");
    await writeFile(
      collaudoBin,
      `#!/bin/sh\nexec bun ${JSON.stringify(join(REPO, "src", "index.ts"))} "$@"\n`,
    );
    await chmod(collaudoBin, 0o755);
    const fleet = new FakeFleet(join(dir, "fleet"), {
      PATH: binDir,
      FAKE_CLAUDE_SCRIPT: scriptPath,
      PLAYWRIGHT_BROWSERS_PATH: BROWSERS,
    });
    fleets.push(fleet);
    await fleet.create(MAIN_SPRITE);
    await fleet.push(MAIN_SPRITE, claudeTokenFile, "secrets/claude-token");
    const clock = virtualClock();
    const archiveDir = join(dir, "archive");
    const appPort = freePort();
    let email: RoutineOptions["email"];
    if (mailer !== undefined || archive) {
      await mkdir(archiveDir, { recursive: true });
      await writeFile(join(archiveDir, "gara.yaml"), config);
      await writeFile(
        join(archiveDir, "gara.json"),
        JSON.stringify({
          collaudo: {
            commit: "c0ffee1",
            repo: "https://example.test/collaudo",
          },
          started_at: "2026-11-27T21:00:00Z",
          ended_at: null,
          weekly_usage: null,
          torn_down: false,
          work_orders: await listWorkOrders(blueprintDir, gara.workOrders),
        }),
      );
    }
    if (mailer !== undefined) {
      const recipientFile = join(dir, "recipient");
      await writeFile(recipientFile, "author@example.test\n");
      email = { mailer, recipientFile };
    }
    const run = (overrides: Partial<RoutineOptions> = {}) =>
      runGara({
        gara,
        bundles,
        blueprintDir,
        archiveDir,
        fleet,
        runnerFile,
        suiteFile,
        nodeModulesDir: join(REPO, "node_modules"),
        claudeTokenFile,
        templateHead: () => Promise.resolve("abc123"),
        pollMs: 20,
        ...(app === "reference"
          ? { startPollMs: 50 }
          : { clock, startPollMs: 1000 }),
        appPort,
        ...(email === undefined ? {} : { email }),
        ...overrides,
      });
    return { run, archiveDir, scriptPath, fleet, dir, clock, appPort };
  }

  return { setup };
}
