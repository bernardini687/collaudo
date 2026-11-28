import { dirname, join } from "node:path";
import { WORKER_MODULES } from "./browser.ts";
import { runChecker } from "./checker/index.ts";
import { call, CLAUDE_TOKEN, type Fleet, readText } from "./fleet.ts";
import { writeJson } from "./json-file.ts";
import type { Gate } from "./pacing.ts";
import { foldGrid, type TestResult } from "./suite/fold.ts";
import { isObj } from "./workflow.ts";
import { CHECKS, OUTSIDE_CHECKS } from "./suite/tests.ts";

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
  /** The hidden suite, bundled by `buildSuite`. */
  suiteFile: string;
}

/** Beside the worker's Playwright, so the bundle resolves it; it is there only while it runs. */
const SUITE_FILE = `${dirname(WORKER_MODULES)}/suite.js`;
const SUITE_OUT = "out/suite-results.json";
const SUITE_MS = 30 * 60_000;
const START_BUDGET_MS = 60_000;
/** Covers registering the Service; the watcher's own verdict normally comes first. */
const START_SLACK_MS = 15_000;
const REACH_TRIES = 3;
const REACH_MS = 15_000;

/** Why `/` didn't answer through the Sprite's URL, or null when it did. */
async function homeProblem(
  fleet: Fleet,
  sprite: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const { status } = await fleet.fetchUrl(sprite, "/", { timeoutMs });
    return status >= 200 && status < 400 ? null : `/ answered ${status}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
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

const WATCHER = "collaudo/watch-start.js";
const ANSWERED = "out/serve.answered";

/**
 * Started beside `./serve`, it polls `/` on the worker's own port and clock, and writes how long
 * `/` took to answer, or `timeout`. Neither the Sprites proxy nor the routine's polling is in the
 * number.
 */
const WATCHER_SOURCE = `const [port, budget, out] = process.argv.slice(2);
const began = Date.now();
for (;;) {
  try {
    const response = await fetch(\`http://localhost:\${port}/\`, { signal: AbortSignal.timeout(1000) });
    if (response.status >= 200 && response.status < 400) {
      await Bun.write(out, String(Date.now() - began));
      break;
    }
  } catch {}
  if (Date.now() - began >= Number(budget)) {
    await Bun.write(out, "timeout");
    break;
  }
  await Bun.sleep(50);
}`;

/**
 * Starts `./serve` of a fresh clone and returns how long `/` took to answer, install and build
 * included, or null. A server the phases left running is killed first, so it cannot answer for the
 * clone. The Sprite hosts it as a deployed app, which for Node means NODE_ENV=production
 * (docs/adr/0001-the-host-runs-apps-as-deployed.md).
 */
async function startApp(options: CollaudoOptions): Promise<number | null> {
  const { fleet, sprite, clock, port } = options;
  await fleet.removeService(sprite, "app");
  await call(
    fleet,
    sprite,
    `${freePort(port)}rm -rf collaudo-app out/serve.log ${ANSWERED} && mkdir -p out && git clone -q cantiere collaudo-app && cat > ${WATCHER} <<'EOF'
${WATCHER_SOURCE}
EOF`,
  );
  await fleet.registerService(sprite, {
    name: "app",
    cmd: "bash",
    args: [
      "-c",
      `bun ${WATCHER} ${port} ${START_BUDGET_MS} ${ANSWERED} < /dev/null & cd collaudo-app && NODE_ENV=production exec ./serve > ../out/serve.log 2>&1 < /dev/null`,
    ],
    port,
  });
  const began = clock.now();
  for (;;) {
    const answered = (await readText(fleet, sprite, ANSWERED))?.trim() ?? "";
    if (answered === "timeout") return null;
    if (answered !== "") return Number(answered);
    if (clock.now() - began >= START_BUDGET_MS + START_SLACK_MS) return null;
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

/**
 * Runs the hidden suite on the worker, against the app on its own port: the Sprites proxy stalls
 * some requests for seconds, which would fail tests at random (docs/adr/0002-the-hidden-suite-runs-on-the-worker.md).
 */
async function runSuiteOnWorker(
  options: CollaudoOptions,
): Promise<TestResult[]> {
  const { fleet, sprite } = options;
  await fleet.push(sprite, options.suiteFile, SUITE_FILE);
  await call(
    fleet,
    sprite,
    `bun ${SUITE_FILE} http://localhost:${options.port} --out ${SUITE_OUT}`,
    SUITE_MS,
  );
  const local = join(options.recordDir, "suite-results.json");
  await fleet.pull(sprite, SUITE_OUT, local);
  await call(fleet, sprite, `rm -f ${SUITE_FILE} ${SUITE_OUT}`);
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
 * Story 2 from another machine: the app answers under the Sprite's own name, the way a deployed
 * app does. A stall of the proxy costs a try, not the story.
 */
async function reachability(options: CollaudoOptions): Promise<TestResult> {
  const { fleet, sprite, clock } = options;
  const began = clock.now();
  let problem: string | null = null;
  for (let tries = 0; tries < REACH_TRIES; tries++) {
    problem = await homeProblem(fleet, sprite, REACH_MS);
    if (problem === null) break;
  }
  return {
    ...OUTSIDE_CHECKS.reach,
    passed: problem === null,
    durationMs: clock.now() - began,
    ...(problem === null ? {} : { error: problem }),
  };
}

/**
 * Opens the app's URL to the public and checks it opened without a token, setting it again once if
 * the Sprite's login still stands in front: the setting has been seen not to take.
 */
async function openUrl(options: CollaudoOptions): Promise<boolean> {
  const { fleet, sprite } = options;
  for (let sets = 0; sets < 2; sets++) {
    await fleet.setUrlAuth(sprite, "public");
    for (let tries = 0; tries < REACH_TRIES; tries++) {
      const open = await fleet
        .opensWithoutToken(sprite, { timeoutMs: REACH_MS })
        .catch(() => {});
      if (open === true) return true;
      if (open === false) break;
    }
  }
  return false;
}

/**
 * A cantiere's collaudo: start its app, judge it with the hidden suite, apply the shared checker,
 * take the Claude token off the worker, open its URL, then record the result.
 */
export async function collaudo(options: CollaudoOptions): Promise<void> {
  const { fleet, sprite } = options;
  const startMs = await startApp(options);
  const started = startMs !== null;
  const results = started
    ? [
        ...(await runSuiteOnWorker(options)),
        await reachability(options),
        { ...OUTSIDE_CHECKS.start, passed: true, durationMs: startMs },
      ]
    : [];
  const stories = foldGrid(CHECKS, results, {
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
  const urlPublic = await openUrl(options);
  // The record comes last: it is what says the collaudo is done, so a routine that restarts
  // before it is written gives the collaudo again.
  await writeJson(join(options.recordDir, "collaudo.json"), {
    started,
    start_ms: startMs,
    last_line: started ? null : await lastLine(fleet, sprite),
    results,
    stories,
    checker,
    url_public: urlPublic,
  });
}
