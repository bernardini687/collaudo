#!/usr/bin/env bun
import { appendFile, cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { startHeartbeat } from "./heartbeat.ts";
import { isObj } from "./workflow.ts";
import {
  parseReading,
  type Reading,
  type Session,
  summarise,
  type Window,
} from "./stream.ts";

/** "Run work order n from phase k, with this utilisation reading." */
export interface Dispatch {
  id: string;
  work_order: string;
  from_phase: number;
  utilisation: Reading;
}

export interface RunnerOptions {
  dispatch: Dispatch;
  /** A built bundle directory. */
  bundle: string;
  repo: string;
  /** Where phase records, transcripts, the personal config directory and the done-marker go. */
  out: string;
  tokenFile: string;
  heartbeat?: { command: string; intervalMs: number };
}

type Outcome = "ok" | "timeout" | "error" | "usage_limit" | "not_run";

export interface PhaseRecord {
  work_order: string;
  phase: string;
  outcome: Outcome;
  flags: {
    empty_diff: boolean;
    asked: boolean;
    head_moved: boolean;
    unexpected_skills: string[];
    permission_denials: { tool: string; input: string }[];
  };
  start_commit: string;
  end_commit: string;
  diff_stat: string;
  wall_ms: number;
  turns: number;
  /** Each call of the Skill tool, in order; absent from records made before it was kept. */
  skills_called?: string[];
  /** Sub-agents the session launched; absent from records made before it was kept. */
  subagents?: number;
  tokens: Record<string, unknown>;
  five_hour: { first: number | null; last: number | null };
  seven_day_last: number | null;
  /** When each window is known to reset. */
  resets?: { five_hour?: string; seven_day?: string };
  harness_version: string;
  model: string;
  reset_at?: string;
  handback?: "paused_for_headroom" | "usage_limit";
}

export interface DoneMarker {
  dispatch: string;
  status: "complete" | "handed_back";
  reason?: "paused_for_headroom" | "usage_limit";
  reset_at?: string;
  next_phase?: { index: number; name: string };
}

interface ManifestPhase {
  name: string;
  prompt: string;
  model: string;
  effort: string;
  timeout: string;
}

/** Utilisation, as a fraction, at which no new phase starts. */
const GATE = 0.9;
const KILL_AFTER_MS = 30_000;
export const RUNNER_IDENTITY = [
  "-c",
  "user.name=collaudo",
  "-c",
  "user.email=runner@collaudo.invalid",
];

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };

export function timeoutMs(timeout: string): number {
  const unit = UNITS[timeout.slice(-1)] ?? 1000;
  return Math.trunc(Number(timeout.slice(0, -1))) * unit;
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Past `limitMs` the command's whole process group gets SIGTERM, then SIGKILL if it outlives
 * KILL_AFTER_MS, as `timeout` does, so no leftover child holds its output open.
 */
async function exec(
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
  limitMs?: number,
): Promise<Run> {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    detached: limitMs !== undefined,
  });
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-proc.pid, signal);
    } catch {
      // The group has already gone.
    }
  };
  let timedOut = false;
  let killer: ReturnType<typeof setTimeout> | undefined;
  const timer =
    limitMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          killGroup("SIGTERM");
          killer = setTimeout(() => {
            killGroup("SIGKILL");
          }, KILL_AFTER_MS);
        }, limitMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  clearTimeout(killer);
  return { code, stdout, stderr, timedOut };
}

async function git(repo: string, ...args: string[]): Promise<string> {
  const run = await exec(["git", ...args], repo);
  if (run.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${run.stderr.trim()}`);
  }
  return run.stdout.trim();
}

/** The windows at or over the gate. */
export function closedWindows(reading: Reading): Window[] {
  return [reading.five_hour, reading.seven_day].filter(
    (w): w is Window => w !== undefined && w.utilization >= GATE,
  );
}

/** A closed gate waits until every closed window has reset. */
function gateReset(closed: Window[]): string | undefined {
  const resets = closed.flatMap((w) =>
    w.resets_at === undefined ? [] : [w.resets_at],
  );
  return resets.toSorted().at(-1);
}

const withReset = (resetAt: string | undefined) =>
  resetAt === undefined ? {} : { reset_at: resetAt };

const usage = (reading: Reading, first: number | null) => {
  const five = reading.five_hour?.resets_at;
  const seven = reading.seven_day?.resets_at;
  return {
    five_hour: { first, last: reading.five_hour?.utilization ?? null },
    seven_day_last: reading.seven_day?.utilization ?? null,
    ...(five === undefined && seven === undefined
      ? {}
      : {
          resets: {
            ...(five === undefined ? {} : { five_hour: five }),
            ...(seven === undefined ? {} : { seven_day: seven }),
          },
        }),
  };
};

/** A phase record's `harness_version`, from what `claude --version` prints. */
export const harnessVersion = (versionLine: string): string =>
  versionLine.trim().split(" ")[0] ?? "";

/** A phase that never ran: nothing changed, so the repo is where it was. */
export const notRunRecord = (
  at: {
    work_order: string;
    phase: string;
    model: string;
    harness_version: string;
    commit: string;
  },
  rest: Partial<PhaseRecord> = {},
): PhaseRecord => ({
  work_order: at.work_order,
  phase: at.phase,
  outcome: "not_run",
  flags: {
    empty_diff: true,
    asked: false,
    head_moved: false,
    unexpected_skills: [],
    permission_denials: [],
  },
  start_commit: at.commit,
  end_commit: at.commit,
  diff_stat: "",
  wall_ms: 0,
  turns: 0,
  tokens: {},
  five_hour: { first: null, last: null },
  seven_day_last: null,
  harness_version: at.harness_version,
  model: at.model,
  ...rest,
});

export function classify(session: Session, run: Run): Outcome {
  if (session.usageLimitHit) return "usage_limit";
  if (run.timedOut) return "timeout";
  if (run.code !== 0 || session.results === 0 || session.resultFailed) {
    return "error";
  }
  return "ok";
}

const sub = (text: string, vars: Record<string, string>) =>
  text.replaceAll(
    /\{(work_order|work_order_base)\}/gu,
    (_, k: string) => vars[k] ?? "",
  );

const isStr = (v: unknown): v is string => typeof v === "string";

interface Manifest {
  phases: ManifestPhase[];
  skills: string[];
}

function isManifestPhase(v: unknown): v is ManifestPhase {
  return (
    isObj(v) &&
    ["name", "prompt", "model", "effort", "timeout"].every((k) => isStr(v[k]))
  );
}

export async function readManifest(bundle: string): Promise<Manifest> {
  const manifest: unknown = JSON.parse(
    await readFile(join(bundle, "manifest.json"), "utf8"),
  );
  const fields: Record<string, unknown> = isObj(manifest) ? manifest : {};
  const { phases, skills } = fields;
  if (!Array.isArray(phases) || !phases.every((p) => isManifestPhase(p))) {
    throw new TypeError("manifest has no valid phases");
  }
  return { phases, skills: isObj(skills) ? Object.keys(skills) : [] };
}

function isPhaseRecord(v: unknown): v is PhaseRecord {
  return (
    isObj(v) &&
    ["work_order", "phase", "outcome", "start_commit", "end_commit"].every(
      (k) => isStr(v[k]),
    ) &&
    isObj(v["flags"])
  );
}

/** Reads phase records (JSON lines), refusing a line that isn't one. */
export function parsePhaseRecords(text: string): PhaseRecord[] {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l): PhaseRecord => {
      const value: unknown = JSON.parse(l);
      if (!isPhaseRecord(value))
        throw new TypeError(`not a phase record: ${l}`);
      return value;
    });
}

function parseDispatch(text: string): Dispatch {
  const v: unknown = JSON.parse(text);
  if (
    !isObj(v) ||
    !isStr(v["id"]) ||
    !isStr(v["work_order"]) ||
    typeof v["from_phase"] !== "number" ||
    !isObj(v["utilisation"])
  ) {
    throw new TypeError("not a dispatch");
  }
  const { id, work_order, from_phase } = v;
  return {
    id,
    work_order,
    from_phase,
    utilisation: parseReading(v["utilisation"]),
  };
}

/** The phase records in a `phases.jsonl`; none when it doesn't exist yet. */
export async function readRecords(file: string): Promise<PhaseRecord[]> {
  return parsePhaseRecords(
    await Bun.file(file)
      .text()
      .catch(() => ""),
  );
}

async function installBundle(bundle: string, config: string): Promise<void> {
  await rm(config, { recursive: true, force: true });
  await mkdir(config, { recursive: true });
  await cp(join(bundle, "config"), config, { recursive: true });
}

async function runPhases(options: RunnerOptions): Promise<DoneMarker> {
  const { dispatch, bundle, repo, out } = options;
  const { phases, skills: listed } = await readManifest(bundle);
  const config = join(out, "claude-config");
  await installBundle(bundle, config);
  const token = (await Bun.file(options.tokenFile).text()).trim();
  const env = { CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_OAUTH_TOKEN: token };
  const recordsFile = join(out, "phases.jsonl");
  await mkdir(join(out, "runs"), { recursive: true });

  let reading = dispatch.utilisation;
  let head = await git(repo, "rev-parse", "HEAD");
  const earlier = (await readRecords(recordsFile)).findLast(
    (r) => r.work_order === dispatch.work_order && r.phase === phases[0]?.name,
  );
  const base =
    dispatch.from_phase === 0 || earlier === undefined
      ? head
      : earlier.start_commit;
  const vars = { work_order: dispatch.work_order, work_order_base: base };
  const slug = dispatch.work_order.replaceAll(/[^\w.-]+/gu, "_");
  const appendRecord = (record: PhaseRecord) =>
    appendFile(recordsFile, `${JSON.stringify(record)}\n`);
  const handBack = (
    reason: NonNullable<DoneMarker["reason"]>,
    resetAt: string | undefined,
    index: number,
    name: string,
  ): DoneMarker => ({
    dispatch: dispatch.id,
    status: "handed_back",
    reason,
    ...withReset(resetAt),
    next_phase: { index, name },
  });

  for (let index = dispatch.from_phase; index < phases.length; index++) {
    const phase = phases[index];
    if (phase === undefined) break;
    const start = head;
    const version = harnessVersion(
      (await exec(["claude", "--version"], repo)).stdout,
    );
    const fiveBefore = reading.five_hour?.utilization ?? null;

    const closed = closedWindows(reading);
    if (closed.length > 0) {
      const resetAt = gateReset(closed);
      await appendRecord(
        notRunRecord(
          {
            work_order: dispatch.work_order,
            phase: phase.name,
            model: phase.model,
            harness_version: version,
            commit: start,
          },
          {
            ...usage(reading, fiveBefore),
            handback: "paused_for_headroom",
            ...withReset(resetAt),
          },
        ),
      );
      return handBack("paused_for_headroom", resetAt, index, phase.name);
    }

    const runFile = (ext: string) =>
      join(out, "runs", `${slug}.${phase.name}.${ext}`);
    const phaseDir = join(bundle, "phases", phase.name);
    const steering = runFile("steering.md");
    await Bun.write(
      steering,
      sub(await Bun.file(join(phaseDir, "steering.md")).text(), vars),
    );
    const started = Date.now();
    const run = await exec(
      [
        "claude",
        "-p",
        sub(phase.prompt, vars),
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        phase.model,
        "--effort",
        phase.effort,
        "--append-system-prompt-file",
        steering,
        "--settings",
        join(phaseDir, "settings.json"),
        "--permission-mode",
        "bypassPermissions",
      ],
      repo,
      env,
      timeoutMs(phase.timeout),
    );
    const wall = Date.now() - started;
    await Bun.write(runFile("jsonl"), run.stdout);
    await Bun.write(runFile("err"), run.stderr);

    const session = summarise(run.stdout);
    const outcome = classify(session, run);
    const limited = outcome === "usage_limit";

    const headMoved = (await git(repo, "rev-parse", "HEAD")) !== start;
    if (limited) {
      await git(repo, "reset", "--hard", start);
      await git(repo, "clean", "-fd");
    } else {
      await git(repo, "add", "-A");
      await git(
        repo,
        ...RUNNER_IDENTITY,
        "commit",
        "--allow-empty",
        "--no-verify",
        "-q",
        "-m",
        `collaudo: ${dispatch.work_order} / ${phase.name} (${outcome})`,
      );
    }
    const end = await git(repo, "rev-parse", "HEAD");
    head = end;
    reading = Object.assign({}, reading, session.readings);
    const resetAt = limited
      ? (session.resetAt ?? gateReset(closedWindows(reading)))
      : undefined;
    const diffStat = await git(repo, "diff", "--shortstat", start, end);
    await appendRecord({
      work_order: dispatch.work_order,
      phase: phase.name,
      outcome,
      flags: {
        empty_diff: diffStat === "",
        asked: session.summary.trimEnd().endsWith("?"),
        head_moved: headMoved,
        unexpected_skills: session.skills.filter((s) => !listed.includes(s)),
        permission_denials: session.permissionDenials,
      },
      start_commit: start,
      end_commit: end,
      diff_stat: diffStat,
      wall_ms: wall,
      turns: session.turns,
      skills_called: session.skillCalls,
      subagents: session.subagents,
      tokens: session.tokens,
      ...usage(reading, session.fiveHourFirst ?? fiveBefore),
      harness_version: version,
      model: session.model ?? phase.model,
      ...(limited
        ? { ...withReset(resetAt), handback: "usage_limit" as const }
        : {}),
    });
    if (limited) return handBack("usage_limit", resetAt, index, phase.name);
  }
  return { dispatch: dispatch.id, status: "complete" };
}

/** Takes one work order through its remaining phases, then writes the done-marker. */
export async function runDispatch(options: RunnerOptions): Promise<DoneMarker> {
  const marker = join(options.out, "done.json");
  await mkdir(options.out, { recursive: true });
  await rm(marker, { force: true });
  const release =
    options.heartbeat === undefined
      ? undefined
      : await startHeartbeat({ task: "cantiere", ...options.heartbeat });
  try {
    const done = await runPhases(options);
    await Bun.write(`${marker}.tmp`, `${JSON.stringify(done)}\n`);
    await rename(`${marker}.tmp`, marker);
    return done;
  } finally {
    await release?.();
  }
}

async function main(args: string[]): Promise<void> {
  const flag = (name: string): string => {
    const at = args.indexOf(`--${name}`);
    const value = at === -1 ? undefined : args[at + 1];
    if (value === undefined) throw new Error(`missing --${name}`);
    return value;
  };
  const dispatch = parseDispatch(await Bun.file(flag("dispatch")).text());
  const sprite = Bun.which("sprite-env");
  await runDispatch({
    dispatch,
    bundle: flag("bundle"),
    repo: flag("repo"),
    out: flag("out"),
    tokenFile: flag("token-file"),
    ...(sprite === null
      ? {}
      : { heartbeat: { command: sprite, intervalMs: 60_000 } }),
  });
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
