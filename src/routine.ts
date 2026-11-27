import { appendFile, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type Cantiere,
  cantieri,
  type Gara,
  GaraError,
  scaffoldRepo,
  type Template,
  workOrderNumber,
} from "./gara.ts";
import { CALL_MS, call, type Fleet } from "./fleet.ts";
import {
  type Dispatch,
  type DoneMarker,
  notRunRecord,
  parsePhaseRecords,
  readManifest,
  RUNNER_IDENTITY,
  timeoutMs,
} from "./runner.ts";
import { MAX_WAIT_MS, Pacer, probe, readingOf, type Wait } from "./pacing.ts";
import { BASELINE_MESSAGE } from "./checker/size.ts";
import { type Clock, collaudo } from "./collaudo.ts";
import { type Mailer, sendVerdictEmail } from "./email.ts";
import { isObj } from "./workflow.ts";

type HandBackReason = NonNullable<DoneMarker["reason"]>;

const isHandBackReason = (v: unknown): v is HandBackReason =>
  v === "paused_for_headroom" || v === "usage_limit";

export interface RoutineOptions {
  gara: Gara;
  /** Built bundle directories, by workflow name. */
  bundles: Record<string, string>;
  /** The frozen blueprint: `work-orders/*.md` and the rest. */
  blueprintDir: string;
  /** The gara's archive; the routine's state file lives in it. */
  archiveDir: string;
  fleet: Fleet;
  /** The runner, built by `collaudo build-runner`. */
  runnerFile: string;
  claudeTokenFile: string;
  /** Reads a template's default-branch head; undefined when it can't be told. */
  templateHead?: (template: Template) => Promise<string | undefined>;
  clock?: Clock;
  pollMs?: number;
  /** Where the apps are served; 8080 under the start convention. */
  appPort?: number;
  /** How often `/` is polled while an app starts. */
  startPollMs?: number;
  /**
   * When given, Mr. Collaudo sends the morning email once every cantiere is judged. The archive
   * must then hold the gara's `gara.yaml` and `gara.json`.
   */
  email?: { mailer: Mailer; recipientFile: string };
}

const SCAFFOLD_MS = 600_000;
const WEDGE_GRACE_MS = 15 * 60_000;

const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => Bun.sleep(ms),
};

/** The `owner/repo` a scaffold command names, read from GitHub's public API. */
async function githubHead(template: Template): Promise<string | undefined> {
  const repo = scaffoldRepo(template);
  if (repo === undefined) return undefined;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/commits/HEAD`,
      {
        headers: { accept: "application/vnd.github.sha" },
        signal: AbortSignal.timeout(CALL_MS),
      },
    );
    return response.ok ? (await response.text()).trim() : undefined;
  } catch {
    return undefined;
  }
}

const TOOLS = ["bun", "node", "npm", "python3", "git", "claude"];

/** The cantiere's repo ends up a local git repo with no remote, holding the baseline commit. */
const MAKE_LOCAL_REPO =
  'cd cantiere && { [ -d .git ] || git init -q; } && for r in $(git remote); do git remote remove "$r"; done';

/** What running a cantiere needs, resolved once per gara, and how far it has got. */
interface Site {
  cantiere: Cantiere;
  template: Template;
  bundle: string;
  recordDir: string;
  phases: { name: string; model: string }[];
  claudeVersion: string;
  /** The first work order, and the first phase of it, not yet recorded. */
  next: { workOrder: number; phase: number };
  /** Whether its archive holds what the worker holds. */
  collected: boolean;
  stopped: boolean;
}

async function provision(
  options: RoutineOptions,
  site: Site,
  head: string | undefined,
): Promise<void> {
  const { fleet } = options;
  const { template, recordDir } = site;
  const { sprite } = site.cantiere;

  await fleet.create(sprite, ["collaudo-worker"]);
  await call(fleet, sprite, "mkdir -p cantiere");
  if (template.scaffold !== "") {
    const scaffold = await fleet.exec(
      sprite,
      ["bash", "-c", `cd cantiere && ${template.scaffold}`],
      { timeoutMs: SCAFFOLD_MS },
    );
    if (scaffold.timedOut || scaffold.code !== 0) {
      throw new GaraError([
        `scaffold of ${template.name} failed for ${sprite}: ${scaffold.stderr.trim() || "timed out"}`,
      ]);
    }
  }
  await call(fleet, sprite, MAKE_LOCAL_REPO);
  await fleet.push(sprite, options.blueprintDir, "cantiere/blueprint");
  await call(
    fleet,
    sprite,
    `cd cantiere && git add -A && git ${RUNNER_IDENTITY.join(" ")} commit -q --allow-empty --no-verify -m "${BASELINE_MESSAGE}"`,
  );

  const versions = await call(
    fleet,
    sprite,
    `for t in ${TOOLS.join(" ")}; do printf '%s\\t%s\\n' "$t" "$($t --version 2>/dev/null | head -n1)"; done`,
  );
  const toolchain: Record<string, string | null> = {};
  for (const line of versions.split("\n").filter((l) => l !== "")) {
    const [tool = "", version = ""] = line.split("\t");
    toolchain[tool] = version === "" ? null : version;
  }
  site.claudeVersion = toolchain["claude"]?.split(" ")[0] ?? "";
  await Bun.write(
    join(recordDir, "provisioning.json"),
    `${JSON.stringify({ template: template.name, template_commit: head ?? null, toolchain }, null, 2)}\n`,
  );

  await fleet.push(sprite, site.bundle, "bundle");
  await fleet.push(sprite, options.runnerFile, "collaudo/runner.js");
  await fleet.push(sprite, options.claudeTokenFile, "secrets/claude-token", {
    mode: 0o600,
  });
}

/** The blueprint's work orders a gara attempts, as paths inside a cantiere. */
export async function listWorkOrders(
  blueprintDir: string,
  limit: Gara["workOrders"],
): Promise<string[]> {
  const files = (await readdir(join(blueprintDir, "work-orders")))
    .filter((f) => f.endsWith(".md"))
    .toSorted();
  return (limit === "all" ? files : files.slice(0, limit)).map(
    (f) => `blueprint/work-orders/${f}`,
  );
}

function parseMarker(text: string): DoneMarker | undefined {
  try {
    const v: unknown = JSON.parse(text);
    if (!isObj(v) || typeof v["dispatch"] !== "string") return undefined;
    const reason = v["reason"];
    const next = v["next_phase"];
    return {
      dispatch: v["dispatch"],
      status: v["status"] === "complete" ? "complete" : "handed_back",
      ...(isHandBackReason(reason) ? { reason } : {}),
      ...(typeof v["reset_at"] === "string" ? { reset_at: v["reset_at"] } : {}),
      ...(isObj(next) &&
      typeof next["index"] === "number" &&
      typeof next["name"] === "string"
        ? { next_phase: { index: next["index"], name: next["name"] } }
        : {}),
    };
  } catch {
    return undefined;
  }
}

async function awaitMarker(
  fleet: Fleet,
  sprite: string,
  id: string,
  deadline: number,
  clock: Clock,
  pollMs: number,
): Promise<DoneMarker> {
  for (;;) {
    const read = await fleet.exec(
      sprite,
      ["bash", "-c", "cat out/done.json 2>/dev/null"],
      { timeoutMs: CALL_MS },
    );
    const marker = read.code === 0 ? parseMarker(read.stdout) : undefined;
    if (marker?.dispatch === id) return marker;
    if (clock.now() > deadline) {
      throw new Error(`${sprite}: no done-marker for ${id} by its deadline`);
    }
    await clock.sleep(pollMs);
  }
}

async function collect(
  fleet: Fleet,
  sprite: string,
  recordDir: string,
): Promise<void> {
  await call(
    fleet,
    sprite,
    'mkdir -p out/runs && touch out/phases.jsonl && git -C cantiere bundle create "$HOME/out/repo.bundle" --all',
  );
  await fleet.pull(sprite, "out/repo.bundle", join(recordDir, "repo.bundle"));
  await fleet.pull(sprite, "out/phases.jsonl", join(recordDir, "phases.jsonl"));
  await rm(join(recordDir, "transcripts"), { recursive: true, force: true });
  await fleet.pull(sprite, "out/runs", join(recordDir, "transcripts"));
}

/** The routine's state file: what is in flight, what is done, and what it is waiting for. */
export interface RoutineState {
  dispatched: {
    cantiere: string;
    work_order: string;
    phase: number;
    id: string;
  } | null;
  completed: { cantiere: string; work_order: string }[];
  /** What the routine is waiting for, and until when. */
  wait: Wait | null;
  /** Every wait on the seat's usage the routine has sat out. */
  waits: {
    cantiere: string;
    work_order: string;
    reason: HandBackReason;
    from: string;
    until: string;
  }[];
  /** The cantieri that ended before their work orders did, and why. */
  stopped: Record<string, "usage_limit">;
  /** Why the routine stopped, when it did. */
  error: string | null;
}

const emptyState = (): RoutineState => ({
  dispatched: null,
  completed: [],
  wait: null,
  waits: [],
  stopped: {},
  error: null,
});

export function parseState(text: string): RoutineState {
  const state = emptyState();
  const v: unknown = JSON.parse(text);
  if (!isObj(v)) return state;
  const d = v["dispatched"];
  if (
    isObj(d) &&
    typeof d["cantiere"] === "string" &&
    typeof d["work_order"] === "string" &&
    typeof d["phase"] === "number" &&
    typeof d["id"] === "string"
  ) {
    state.dispatched = {
      cantiere: d["cantiere"],
      work_order: d["work_order"],
      phase: d["phase"],
      id: d["id"],
    };
  }
  if (Array.isArray(v["completed"])) {
    for (const c of v["completed"] as unknown[]) {
      if (
        isObj(c) &&
        typeof c["cantiere"] === "string" &&
        typeof c["work_order"] === "string"
      ) {
        state.completed.push({
          cantiere: c["cantiere"],
          work_order: c["work_order"],
        });
      }
    }
  }
  const w = v["wait"];
  if (
    isObj(w) &&
    typeof w["reason"] === "string" &&
    typeof w["until"] === "string"
  ) {
    state.wait = { reason: w["reason"], until: w["until"] };
  }
  if (Array.isArray(v["waits"])) {
    for (const entry of v["waits"] as unknown[]) {
      if (
        isObj(entry) &&
        typeof entry["cantiere"] === "string" &&
        typeof entry["work_order"] === "string" &&
        isHandBackReason(entry["reason"]) &&
        typeof entry["from"] === "string" &&
        typeof entry["until"] === "string"
      ) {
        state.waits.push({
          cantiere: entry["cantiere"],
          work_order: entry["work_order"],
          reason: entry["reason"],
          from: entry["from"],
          until: entry["until"],
        });
      }
    }
  }
  const stopped = v["stopped"];
  if (isObj(stopped)) {
    for (const [id, cause] of Object.entries(stopped)) {
      if (cause === "usage_limit") state.stopped[id] = cause;
    }
  }
  if (typeof v["error"] === "string") state.error = v["error"];
  return state;
}

const START_RUNNER =
  'mkdir -p out && nohup bun collaudo/runner.js --dispatch collaudo/dispatch.json --bundle "$HOME/bundle" --repo "$HOME/cantiere" --out "$HOME/out" --token-file "$HOME/secrets/claude-token" > out/runner.log 2>&1 < /dev/null &';

/**
 * The order the cantieri start in, before any rotation: the grid, started one place in, so that
 * the first to run is not always the first template's first workflow.
 */
const baseOrder = <T>(grid: T[]): T[] => [
  ...grid.slice(1),
  ...grid.slice(0, 1),
];

/** Round `round` (from 0) starts that many places further along the base order. */
const roundOrder = <T>(base: T[], round: number): T[] => {
  const shift = base.length === 0 ? 0 : round % base.length;
  return [...base.slice(shift), ...base.slice(0, shift)];
};

/** Stamps the end of the gara into its `gara.json`, unless the archive already says when. */
async function markEnded(
  archiveDir: string,
  at: Date,
  stopped: RoutineState["stopped"],
): Promise<void> {
  const file = Bun.file(join(archiveDir, "gara.json"));
  if (!(await file.exists())) return;
  const meta: unknown = await file.json();
  if (!isObj(meta) || (meta["ended_at"] ?? null) !== null) return;
  await Bun.write(
    file,
    `${JSON.stringify({ ...meta, ended_at: at.toISOString(), stopped }, null, 2)}\n`,
  );
}

/**
 * Carries a gara through provisioning, then its work orders round-robin over every cantiere, one
 * phase at a time, pacing the shared seat. Each work order is dispatched, awaited and collected
 * into the archive. Why it stopped, if it did, goes into the state file.
 */
export async function runGara(options: RoutineOptions): Promise<void> {
  const state = emptyState();
  const save = () =>
    Bun.write(
      join(options.archiveDir, "state.json"),
      `${JSON.stringify(state, null, 2)}\n`,
    );
  await mkdir(options.archiveDir, { recursive: true });
  await save();
  try {
    await drive(options, state, save);
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
    await save();
    throw error;
  }
}

/** Everything one dispatch of a work order needs to know about the gara. */
interface Course {
  options: RoutineOptions;
  state: RoutineState;
  save: () => Promise<unknown>;
  clock: Clock;
  pollMs: number;
  pacer: Pacer;
  workOrders: string[];
  /** What the phases of each bundle may take at most. */
  timeouts: Map<string, number>;
}

async function readRecords(recordDir: string) {
  return parsePhaseRecords(
    await Bun.file(join(recordDir, "phases.jsonl"))
      .text()
      .catch(() => ""),
  );
}

async function dispatchOnce(
  course: Course,
  site: Site,
  workOrder: string,
  fromPhase: number,
  attempt: number,
): Promise<DoneMarker> {
  const { options, state, save, clock, pacer } = course;
  const { fleet } = options;
  const { sprite } = site.cantiere;
  const id = `${site.cantiere.id}:${workOrder}:${fromPhase}:${attempt}`;
  state.dispatched = {
    cantiere: site.cantiere.id,
    work_order: workOrder,
    phase: fromPhase,
    id,
  };
  await save();
  const dispatchFile = join(site.recordDir, "dispatch.json");
  const dispatch: Dispatch = {
    id,
    work_order: workOrder,
    from_phase: fromPhase,
    utilisation: pacer.reading,
  };
  await Bun.write(dispatchFile, JSON.stringify(dispatch));
  await fleet.push(sprite, dispatchFile, "collaudo/dispatch.json");
  const deadline =
    clock.now() + (course.timeouts.get(site.bundle) ?? 0) + WEDGE_GRACE_MS;
  await call(fleet, sprite, START_RUNNER);
  state.wait = {
    reason: `awaiting the done-marker of ${id} from ${sprite}`,
    until: new Date(deadline).toISOString(),
  };
  await save();
  const marker = await awaitMarker(
    fleet,
    sprite,
    id,
    deadline,
    clock,
    course.pollMs,
  );
  await collect(fleet, sprite, site.recordDir);
  site.collected = true;
  const last = (await readRecords(site.recordDir)).at(-1);
  if (last !== undefined) pacer.observe(readingOf(last));
  state.dispatched = null;
  state.wait = null;
  await save();
  return marker;
}

type Ending = "finished" | "stopped" | "ceiling";

/**
 * Takes one cantiere through one work order. A phase the gate held back is dispatched again after
 * the reset, and so is one that hit the usage limit, but only once. Reports why it can't go on
 * when it can't.
 */
async function carryOut(
  course: Course,
  site: Site,
  workOrderIndex: number,
): Promise<Ending> {
  const { state, save, pacer } = course;
  const workOrder = course.workOrders[workOrderIndex] ?? "";
  let from = 0;
  let attempt = 0;
  let rerun = false;
  for (;;) {
    if (pacer.weeklyCeilingReached()) return "ceiling";
    const marker = await dispatchOnce(course, site, workOrder, from, attempt++);
    if (marker.status === "complete") {
      state.completed.push({
        cantiere: site.cantiere.id,
        work_order: workOrder,
      });
      site.next = { workOrder: workOrderIndex + 1, phase: 0 };
      await save();
      return "finished";
    }
    const reason = marker.reason ?? "paused_for_headroom";
    const index = marker.next_phase?.index ?? from;
    site.next = { workOrder: workOrderIndex, phase: index + 1 };
    if (pacer.weeklyCeilingReached()) return "ceiling";
    if (reason === "usage_limit") {
      if (rerun) return "stopped";
      rerun = true;
    }
    if (pacer.untilReset(marker.reset_at) > MAX_WAIT_MS) return "stopped";
    const waited = await pacer.waitForReset(
      marker.reset_at,
      `${site.cantiere.id} ${reason === "usage_limit" ? "hit the usage limit" : "waits for headroom"}`,
    );
    state.waits.push({
      cantiere: site.cantiere.id,
      work_order: workOrder,
      reason,
      ...waited,
    });
    await save();
    from = index;
  }
}

/** Ends a cantiere before its work orders are done: what it never ran is `not_run`. */
async function stopSite(course: Course, site: Site): Promise<void> {
  const { options, state, save } = course;
  const { fleet } = options;
  const { sprite } = site.cantiere;
  if (site.next.workOrder >= course.workOrders.length) return;
  if (!site.collected) {
    await collect(fleet, sprite, site.recordDir);
    site.collected = true;
  }
  const commit = (
    await call(fleet, sprite, "git -C cantiere rev-parse HEAD")
  ).trim();
  const records = course.workOrders
    .slice(site.next.workOrder)
    .flatMap((workOrder, i) =>
      site.phases.slice(i === 0 ? site.next.phase : 0).map((phase) =>
        JSON.stringify(
          notRunRecord({
            work_order: workOrder,
            phase: phase.name,
            model: phase.model,
            harness_version: site.claudeVersion,
            commit,
          }),
        ),
      ),
    );
  if (records.length > 0) {
    await appendFile(
      join(site.recordDir, "phases.jsonl"),
      `${records.join("\n")}\n`,
    );
  }
  site.stopped = true;
  state.stopped[site.cantiere.id] = "usage_limit";
  await save();
}

async function drive(
  options: RoutineOptions,
  state: RoutineState,
  save: () => Promise<unknown>,
): Promise<void> {
  const { fleet, gara } = options;
  const clock = options.clock ?? realClock;
  const sites: Site[] = [];
  const timeouts = new Map<string, number>();
  for (const cantiere of cantieri(gara)) {
    const template = gara.templates.find((t) => t.name === cantiere.template);
    const bundle = options.bundles[cantiere.workflow];
    if (bundle === undefined) {
      throw new GaraError([`no bundle for workflow ${cantiere.workflow}`]);
    }
    if (template === undefined) {
      throw new GaraError([`${cantiere.id}: no template ${cantiere.template}`]);
    }
    const { phases } = await readManifest(bundle);
    timeouts.set(
      bundle,
      phases.reduce((sum, p) => sum + timeoutMs(p.timeout), 0),
    );
    sites.push({
      cantiere,
      template,
      bundle,
      recordDir: join(options.archiveDir, "cantieri", cantiere.id),
      phases: phases.map((p) => ({ name: p.name, model: p.model })),
      claudeVersion: "",
      next: { workOrder: 0, phase: 0 },
      collected: false,
      stopped: false,
    });
  }
  const workOrders = await listWorkOrders(
    options.blueprintDir,
    gara.workOrders,
  );
  const heads = new Map<Template, string | undefined>();
  for (const template of gara.templates) {
    heads.set(
      template,
      template.scaffold === ""
        ? undefined
        : await (options.templateHead ?? githubHead)(template),
    );
  }
  for (const site of sites) {
    await mkdir(site.recordDir, { recursive: true });
    await provision(options, site, heads.get(site.template));
  }

  const base = baseOrder(sites);
  const rounds = workOrders.map((_, round) => roundOrder(base, round));
  await Bun.write(
    join(options.archiveDir, "run-order.json"),
    `${JSON.stringify(
      {
        base: base.map((s) => s.cantiere.id),
        rounds: rounds.map((r) => r.map((s) => s.cantiere.id)),
      },
      null,
      2,
    )}\n`,
  );

  const pacer = new Pacer(clock, async (wait) => {
    state.wait = wait;
    await save();
  });
  pacer.observe(await probe(fleet));
  const course: Course = {
    options,
    state,
    save,
    clock,
    pollMs: options.pollMs ?? 5000,
    pacer,
    workOrders,
    timeouts,
  };

  let ceiling = false;
  for (const [round, order] of rounds.entries()) {
    for (const site of order) {
      if (ceiling || site.stopped) continue;
      const ending = await carryOut(course, site, round);
      if (ending === "stopped") await stopSite(course, site);
      if (ending === "ceiling") ceiling = true;
    }
  }
  if (ceiling) {
    for (const site of sites) {
      if (!site.stopped) await stopSite(course, site);
    }
  }

  for (const site of sites) {
    const { cantiere, recordDir } = site;
    if (await Bun.file(join(recordDir, "collaudo.json")).exists()) continue;
    const attemptedWorkOrders = new Set(
      (await readRecords(recordDir))
        .filter((r) => r.outcome !== "not_run")
        .map((r) => workOrderNumber(r.work_order)),
    );
    await collaudo({
      fleet,
      clock,
      sprite: cantiere.sprite,
      recordDir,
      attemptedWorkOrders,
      port: options.appPort ?? 8080,
      startPollMs: options.startPollMs ?? 1000,
      gate: pacer,
    });
  }
  await markEnded(options.archiveDir, new Date(clock.now()), state.stopped);
  if (options.email !== undefined) {
    await sendVerdictEmail({
      archiveDir: options.archiveDir,
      fleet,
      ...options.email,
    });
  }
}
