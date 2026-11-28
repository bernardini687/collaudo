import { join } from "node:path";
import { runChecker } from "./checker/index.ts";
import { call, CLAUDE_TOKEN, type Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";
import { writeJson } from "./json-file.ts";
import type { Gate } from "./pacing.ts";
import { foldGrid, type TestResult } from "./suite/fold.ts";
import { isObj } from "./workflow.ts";
import { TESTS } from "./suite/tests.ts";

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface CollaudoOptions {
  fleet: Fleet;
  clock: Clock;
  sprite: string;
  recordDir: string;
  /** The work orders that were attempted, by number. */
  attemptedWorkOrders: ReadonlySet<number>;
  port: number;
  startPollMs: number;
  gate: Gate;
}

/** Runs the hidden suite on the main Sprite; the URL and flags follow it. */
const SUITE_COMMAND = ["collaudo", "suite"];
const SUITE_MS = 30 * 60_000;
const START_BUDGET_MS = 60_000;
const ANSWER_MS = 5000;

async function answers(fleet: Fleet, sprite: string): Promise<boolean> {
  try {
    const { status } = await fleet.fetchUrl(sprite, "/", {
      timeoutMs: ANSWER_MS,
    });
    return status >= 200 && status < 400;
  } catch {
    return false;
  }
}

/**
 * Kills whatever listens on `port`, and fails if it is still taken. The Sprites have `ss` but not
 * `lsof`; a developer's machine may have only `lsof`.
 */
const freePort = (port: number): string => `
listening() {
  if command -v ss >/dev/null; then ss -Htlnp 'sport = :${port}'
  else lsof -nP -iTCP:${port} -sTCP:LISTEN -Fp | sed 's/^p/pid=/'; fi
}
kill -9 $(listening | grep -o 'pid=[0-9]*' | cut -d= -f2) 2>/dev/null
for _ in $(seq 50); do [ -z "$(listening)" ] && break; sleep 0.1; done
if [ -n "$(listening)" ]; then echo "port ${port} is still taken: $(listening)" >&2; exit 1; fi
`;

/**
 * Starts `./serve` of a fresh clone and polls `/`; returns the time to answer, or null. A server the
 * phases left running is killed first, so it cannot answer for the clone. The Sprite hosts it as a
 * deployed app, which for Node means NODE_ENV=production (docs/adr/0001-the-host-runs-apps-as-deployed.md).
 */
async function startApp(options: CollaudoOptions): Promise<number | null> {
  const { fleet, sprite, clock } = options;
  await fleet.removeService(sprite, "app");
  await call(
    fleet,
    sprite,
    `${freePort(options.port)}rm -rf collaudo-app out/serve.log && mkdir -p out && git clone -q cantiere collaudo-app`,
  );
  await fleet.registerService(sprite, {
    name: "app",
    cmd: "bash",
    args: [
      "-c",
      "cd collaudo-app && NODE_ENV=production exec ./serve > ../out/serve.log 2>&1 < /dev/null",
    ],
    port: options.port,
  });
  const began = clock.now();
  for (;;) {
    if (await answers(fleet, sprite)) return clock.now() - began;
    if (clock.now() - began >= START_BUDGET_MS) return null;
    await clock.sleep(options.startPollMs);
  }
}

async function lastLine(fleet: Fleet, sprite: string): Promise<string | null> {
  const out = await call(
    fleet,
    sprite,
    "grep -v '^[[:space:]]*$' out/serve.log 2>/dev/null | tail -n 1 || true",
  );
  const line = out.trim();
  return line === "" ? null : line;
}

const isTestResult = (v: unknown): v is TestResult =>
  isObj(v) &&
  typeof v["story"] === "number" &&
  typeof v["passed"] === "boolean";

async function runSuiteOnMain(options: CollaudoOptions): Promise<TestResult[]> {
  const { fleet, sprite } = options;
  const { url, token } = await fleet.access(sprite);
  const out = `out/suite-${sprite}.json`;
  const run = await fleet.exec(
    MAIN_SPRITE,
    [...SUITE_COMMAND, url, "--token", token, "--out", out],
    { timeoutMs: SUITE_MS },
  );
  if (run.timedOut || run.code !== 0) {
    throw new Error(
      `the hidden suite failed against ${sprite}: ${run.timedOut ? "timed out" : run.stderr}`,
    );
  }
  const local = join(options.recordDir, "suite-results.json");
  await fleet.pull(MAIN_SPRITE, out, local);
  const parsed: unknown = await Bun.file(local).json();
  if (
    !Array.isArray(parsed) ||
    !parsed.every((r: unknown) => isTestResult(r))
  ) {
    throw new Error(`the hidden suite's results for ${sprite} are malformed`);
  }
  return parsed;
}

/**
 * A cantiere's collaudo: start its app, judge it with the hidden suite, apply the shared checker,
 * take the Claude token off the worker, open its URL, then record the result.
 */
export async function collaudo(options: CollaudoOptions): Promise<void> {
  const { fleet, sprite } = options;
  const startMs = await startApp(options);
  const started = startMs !== null;
  const results = started ? await runSuiteOnMain(options) : [];
  const stories = foldGrid(TESTS, results, {
    started,
    attemptedWorkOrders: options.attemptedWorkOrders,
  });
  const checker = await runChecker({
    fleet,
    sprite,
    recordDir: options.recordDir,
    gate: options.gate,
  });
  await call(fleet, sprite, `rm -f ${CLAUDE_TOKEN}`);
  await fleet.setUrlAuth(sprite, "public");
  // The record comes last: it is what says the collaudo is done, so a routine that restarts
  // before it is written gives the collaudo again.
  await writeJson(join(options.recordDir, "collaudo.json"), {
    started,
    start_ms: startMs,
    last_line: started ? null : await lastLine(fleet, sprite),
    results,
    stories,
    checker,
  });
}
