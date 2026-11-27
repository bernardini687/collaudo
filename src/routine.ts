import { appendFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  attemptedWorkOrders,
  type Cantiere,
  cantieri,
  type Gara,
  GaraError,
  scaffoldRepo,
  type Template,
  workOrderNumber,
} from "./gara.ts";
import {
  CALL_MS,
  call,
  CLAUDE_TOKEN,
  type Fleet,
  shellQuote,
  Unanswered,
} from "./fleet.ts";
import {
  type Dispatch,
  type DoneMarker,
  harnessVersion,
  notRunRecord,
  readManifest,
  readRecords,
  RUNNER_IDENTITY,
  timeoutMs,
} from "./runner.ts";
import { MAX_WAIT_MS, Pacer, probe, readingOf } from "./pacing.ts";
import { BASELINE_MESSAGE } from "./checker/size.ts";
import { type Clock, collaudo } from "./collaudo.ts";
import { type Mailer, sendVerdictEmail } from "./email.ts";
import { isObj } from "./workflow.ts";
import { reach, until, WEDGE_GRACE_MS, Wedged } from "./wedge.ts";
import {
  type Cursor,
  emptyState,
  isHandBackReason,
  parseState,
  type RoutineState,
  type StopCause,
} from "./routine-state.ts";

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
  /** What its phases may take at most, together. */
  timeoutMs: number;
  claudeVersion: string;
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
  site.claudeVersion = harnessVersion(toolchain["claude"] ?? "");
  await Bun.write(
    join(recordDir, "provisioning.json"),
    `${JSON.stringify({ template: template.name, template_commit: head ?? null, toolchain }, null, 2)}\n`,
  );

  await bundleRepo(fleet, sprite, recordDir);
  await installTools(options, site);
}

/** The workflow bundle, the runner and the Claude token: all a worker is given besides its repo. */
async function installTools(
  options: RoutineOptions,
  site: Site,
): Promise<void> {
  const { fleet } = options;
  const { sprite } = site.cantiere;
  await fleet.push(sprite, site.bundle, "bundle");
  await fleet.push(sprite, options.runnerFile, "collaudo/runner.js");
  await fleet.push(sprite, options.claudeTokenFile, CLAUDE_TOKEN, {
    mode: 0o600,
  });
}

/**
 * Replaces a worker with a fresh Sprite of the same name, holding what the archive holds: the
 * repo from the last bundle, with no remote, and the records so far. Dependencies are not
 * reinstalled.
 */
async function restoreWorker(
  options: RoutineOptions,
  site: Site,
): Promise<void> {
  const { fleet } = options;
  const { sprite } = site.cantiere;
  const { recordDir } = site;
  if (await fleet.exists(sprite)) await fleet.destroy(sprite);
  await fleet.create(sprite, ["collaudo-worker"]);
  await fleet.push(sprite, join(recordDir, "repo.bundle"), "restore.bundle");
  await call(
    fleet,
    sprite,
    "git clone -q restore.bundle cantiere && git -C cantiere remote remove origin",
  );
  for (const [local, remote] of [
    ["phases.jsonl", "out/phases.jsonl"],
    ["transcripts", "out/runs"],
  ] as const) {
    if (await present(join(recordDir, local))) {
      await fleet.push(sprite, join(recordDir, local), remote);
    }
  }
  await installTools(options, site);
}

const present = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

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

/** Runs a bash script on a worker; a call that gets no answer is `Unanswered`. */
const ask = async (
  fleet: Fleet,
  sprite: string,
  script: string,
): Promise<{ code: number; stdout: string }> => {
  const run = await reach(() =>
    fleet.exec(sprite, ["bash", "-c", script], { timeoutMs: CALL_MS }),
  );
  if (run.timedOut) throw new Unanswered(`${sprite}: timed out: ${script}`);
  return run;
};

async function bundleRepo(
  fleet: Fleet,
  sprite: string,
  recordDir: string,
): Promise<void> {
  await call(
    fleet,
    sprite,
    'mkdir -p out && git -C cantiere bundle create "$HOME/out/repo.bundle" --all',
  );
  await fleet.pull(sprite, "out/repo.bundle", join(recordDir, "repo.bundle"));
}

async function collect(
  fleet: Fleet,
  sprite: string,
  recordDir: string,
): Promise<void> {
  await call(fleet, sprite, "mkdir -p out/runs && touch out/phases.jsonl");
  await bundleRepo(fleet, sprite, recordDir);
  await fleet.pull(sprite, "out/phases.jsonl", join(recordDir, "phases.jsonl"));
  await rm(join(recordDir, "transcripts"), { recursive: true, force: true });
  await fleet.pull(sprite, "out/runs", join(recordDir, "transcripts"));
}

const START_RUNNER = `nohup bun collaudo/runner.js --dispatch collaudo/dispatch.json --bundle "$HOME/bundle" --repo "$HOME/cantiere" --out "$HOME/out" --token-file "$HOME/${CLAUDE_TOKEN}" > out/runner.log 2>&1 < /dev/null &`;

/**
 * Starts the runner for a dispatch unless it is already running or has already finished. The
 * pid file names the dispatch its runner serves, so the tail of the last runner can't pass for it.
 */
const ensureRunner = (id: string): string =>
  [
    "mkdir -p out",
    `read -r pid served 2>/dev/null < out/runner.pid; if [ "$served" = ${shellQuote(id)} ] && kill -0 "$pid" 2>/dev/null; then exit 0; fi`,
    `if grep -qF ${shellQuote(`"dispatch":"${id}"`)} out/done.json 2>/dev/null; then exit 0; fi`,
    START_RUNNER,
    `echo "$! ${id}" > out/runner.pid`,
  ].join("\n");

/** The list started `by` places in, wrapping round. */
const rotate = <T>(list: T[], by: number): T[] => {
  const shift = list.length === 0 ? 0 : by % list.length;
  return [...list.slice(shift), ...list.slice(0, shift)];
};

/** Stamps the end of the gara into its `gara.json`, unless the archive already says when. */
async function markEnded(
  archiveDir: string,
  at: Date,
  state: RoutineState,
): Promise<void> {
  const file = Bun.file(join(archiveDir, "gara.json"));
  if (!(await file.exists())) return;
  const meta: unknown = await file.json();
  if (!isObj(meta) || (meta["ended_at"] ?? null) !== null) return;
  await Bun.write(
    file,
    `${JSON.stringify(
      {
        ...meta,
        ended_at: at.toISOString(),
        stopped: state.stopped,
        recoveries: state.recoveries,
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * Carries a gara through provisioning, then its work orders round-robin over every cantiere, one
 * phase at a time, pacing the shared seat. Each work order is dispatched, awaited and collected
 * into the archive. Why it stopped, if it did, goes into the state file.
 */
export async function runGara(options: RoutineOptions): Promise<void> {
  const file = join(options.archiveDir, "state.json");
  await mkdir(options.archiveDir, { recursive: true });
  const state = (await Bun.file(file).exists())
    ? parseState(await Bun.file(file).text())
    : emptyState();
  state.error = null;
  const save = async () => {
    await Bun.write(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
    await rename(`${file}.tmp`, file);
  };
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
}

async function dispatchOnce(
  course: Course,
  site: Site,
  workOrder: string,
  fromPhase: number,
  id: string,
): Promise<DoneMarker> {
  const { options, state, save, clock, pacer, pollMs } = course;
  const { fleet } = options;
  const { sprite } = site.cantiere;
  // A routine that restarts keeps the deadline the dead one set, so a wedge isn't found twice as late.
  const resumedWait = state.dispatched?.id === id ? state.wait : null;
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
  const deadline =
    resumedWait === null
      ? clock.now() + site.timeoutMs + WEDGE_GRACE_MS
      : Date.parse(resumedWait.until);
  await until(sprite, clock, pollMs, undefined, async () => {
    await reach(() =>
      fleet.push(sprite, dispatchFile, "collaudo/dispatch.json"),
    );
    const started = await ask(fleet, sprite, ensureRunner(id));
    if (started.code !== 0) {
      throw new Error(`${sprite}: the runner would not start for ${id}`);
    }
    return true;
  });
  state.wait = {
    reason: `awaiting the done-marker of ${id} from ${sprite}`,
    until: new Date(deadline).toISOString(),
  };
  await save();
  const marker = await until(sprite, clock, pollMs, deadline, async () => {
    const read = await ask(fleet, sprite, "cat out/done.json 2>/dev/null");
    const found = read.code === 0 ? parseMarker(read.stdout) : undefined;
    return found?.dispatch === id ? found : null;
  });
  await until(sprite, clock, pollMs, undefined, async () => {
    await reach(() => collect(fleet, sprite, site.recordDir));
    return true;
  });
  const last = (await readRecords(join(site.recordDir, "phases.jsonl"))).at(-1);
  if (last !== undefined) pacer.observe(readingOf(last));
  return marker;
}

const completedWedges = (state: RoutineState, site: Site): number =>
  (state.recoveries[site.cantiere.id] ?? []).filter(
    (r) => r.work_order !== null,
  ).length;

/** Replaces a worker with a fresh Sprite from the archive; a crash midway is picked up on restart. */
async function replaceWorker(course: Course, site: Site): Promise<void> {
  const { options, state, save } = course;
  const id = site.cantiere.id;
  if (!state.restoring.includes(id)) state.restoring.push(id);
  await save();
  await restoreWorker(options, site);
  state.restoring = state.restoring.filter((r) => r !== id);
  await save();
}

/**
 * Replaces a wedged worker and records the wedge. The work order is re-run only the first time;
 * false is a second wedge, which ends the cantiere.
 */
async function recover(
  course: Course,
  site: Site,
  workOrder: string,
  wedge: Wedged,
): Promise<boolean> {
  const { state } = course;
  const rerun = completedWedges(state, site) === 0;
  const found = wedge.description;
  (state.recoveries[site.cantiere.id] ??= []).push({
    work_order: workOrderNumber(workOrder),
    note: rerun
      ? `worker wedged (${found}); replaced by a fresh Sprite restored from the last archived bundle, and the work order re-run`
      : `worker wedged again (${found}); the cantiere was stopped by infrastructure failure`,
  });
  state.dispatched = null;
  state.wait = null;
  await replaceWorker(course, site);
  return rerun;
}

type Ending = "finished" | "stopped" | "failed" | "ceiling";

const sameWorkOrder = (
  dispatched: RoutineState["dispatched"],
  site: Site,
  workOrder: string,
) =>
  dispatched?.cantiere === site.cantiere.id &&
  dispatched.work_order === workOrder;

/**
 * Takes one cantiere through one work order. A phase the gate held back is dispatched again after
 * the reset, and so is one that hit the usage limit, but only once. A wedged worker is replaced
 * and the dispatch made again, once. Reports why it can't go on when it can't.
 *
 * Where it is lives in the state file, so a routine that restarts picks up the dispatch in flight,
 * or the wait, rather than starting the work order over.
 */
async function carryOut(
  course: Course,
  site: Site,
  workOrderIndex: number,
): Promise<Ending> {
  const { state, save, pacer } = course;
  const id = site.cantiere.id;
  const workOrder = course.workOrders[workOrderIndex] ?? "";
  const existing = state.cursors[id];
  const cursor: Cursor =
    existing?.work_order === workOrder
      ? existing
      : { work_order: workOrder, from: 0, attempt: 0, rerun: false };
  state.cursors[id] = cursor;
  for (;;) {
    if (completedWedges(state, site) >= 2) return "failed";
    const inFlight = sameWorkOrder(state.dispatched, site, workOrder)
      ? state.dispatched
      : null;
    if (inFlight === null) {
      if (cursor.resume_at !== undefined) {
        await pacer.sit({
          reason: `${id} waits for the seat's usage to reset`,
          until: cursor.resume_at,
        });
        delete cursor.resume_at;
        await save();
      }
      if (pacer.weeklyCeilingReached()) return "ceiling";
    }
    const dispatchId =
      inFlight?.id ?? `${id}:${workOrder}:${cursor.from}:${cursor.attempt++}`;
    let marker: DoneMarker;
    try {
      marker = await dispatchOnce(
        course,
        site,
        workOrder,
        cursor.from,
        dispatchId,
      );
    } catch (error) {
      if (!(error instanceof Wedged)) throw error;
      if (await recover(course, site, workOrder, error)) continue;
      return "failed";
    }
    state.dispatched = null;
    state.wait = null;
    if (marker.status === "complete") {
      state.completed.push({ cantiere: id, work_order: workOrder });
      state.next[id] = { work_order: workOrderIndex + 1, phase: 0 };
      delete state.cursors[id];
      await save();
      return "finished";
    }
    const reason = marker.reason ?? "paused_for_headroom";
    const index = marker.next_phase?.index ?? cursor.from;
    state.next[id] = { work_order: workOrderIndex, phase: index + 1 };
    cursor.from = index;
    const secondLimit = reason === "usage_limit" && cursor.rerun;
    if (reason === "usage_limit") cursor.rerun = true;
    const ceiling = pacer.weeklyCeilingReached();
    const stop = secondLimit || pacer.untilReset(marker.reset_at) > MAX_WAIT_MS;
    const wait = pacer.plan(
      marker.reset_at,
      `${id} ${reason === "usage_limit" ? "hit the usage limit" : "waits for headroom"}`,
    );
    if (!ceiling && !stop) {
      state.waits.push({
        cantiere: id,
        work_order: workOrder,
        reason,
        from: wait.from,
        until: wait.until,
      });
      cursor.resume_at = wait.until;
    }
    // One save for where the cantiere stands and what it waits for: a routine that dies between
    // them would otherwise dispatch again before the reset.
    await save();
    if (ceiling) return "ceiling";
    if (stop) return "stopped";
    await pacer.sit(wait);
    delete cursor.resume_at;
    await save();
  }
}

const isStopped = (state: RoutineState, site: Site): boolean =>
  Object.hasOwn(state.stopped, site.cantiere.id);

/**
 * Ends a cantiere before its work orders are done: what it never ran is `not_run`. A cantiere
 * already finished or stopped is left as it is.
 */
async function stopSite(
  course: Course,
  site: Site,
  cause: StopCause,
): Promise<void> {
  const { options, state, save } = course;
  const { fleet } = options;
  const { sprite } = site.cantiere;
  const next = state.next[site.cantiere.id] ?? { work_order: 0, phase: 0 };
  if (next.work_order >= course.workOrders.length) return;
  if (isStopped(state, site)) return;
  await collect(fleet, sprite, site.recordDir);
  const commit = (
    await call(fleet, sprite, "git -C cantiere rev-parse HEAD")
  ).trim();
  const records = course.workOrders
    .slice(next.work_order)
    .flatMap((workOrder, i) =>
      site.phases.slice(i === 0 ? next.phase : 0).map((phase) =>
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
    const file = join(site.recordDir, "phases.jsonl");
    const text = `${records.join("\n")}\n`;
    const existing = await Bun.file(file)
      .text()
      .catch(() => "");
    // A routine that died after appending these, before saying so, must not append them twice.
    if (!existing.endsWith(text)) await appendFile(file, text);
  }
  state.stopped[site.cantiere.id] = cause;
  await save();
}

const finished = (state: RoutineState, site: Site, workOrder: string) =>
  state.completed.some(
    (c) => c.cantiere === site.cantiere.id && c.work_order === workOrder,
  );

/** Runs the rounds in order; past the weekly ceiling every cantiere is stopped where it is. */
async function runRounds(
  course: Course,
  sites: Site[],
  rounds: Site[][],
): Promise<void> {
  for (const [round, order] of rounds.entries()) {
    for (const site of order) {
      if (isStopped(course.state, site)) continue;
      if (finished(course.state, site, course.workOrders[round] ?? "")) {
        continue;
      }
      const ending = await carryOut(course, site, round);
      if (ending === "stopped") await stopSite(course, site, "usage_limit");
      if (ending === "failed") {
        await stopSite(course, site, "infrastructure_failure");
      }
      if (ending === "ceiling") {
        for (const s of sites) await stopSite(course, s, "usage_limit");
        return;
      }
    }
  }
}

/**
 * A cantiere's collaudo. A worker that stops answering during it is replaced once, from the final
 * bundle, and the collaudo is given again.
 */
async function judge(course: Course, site: Site): Promise<void> {
  const { options, state, clock, pacer } = course;
  const { fleet } = options;
  const { cantiere, recordDir } = site;
  if (await Bun.file(join(recordDir, "collaudo.json")).exists()) return;
  for (;;) {
    try {
      await collaudo({
        fleet,
        clock,
        sprite: cantiere.sprite,
        recordDir,
        attemptedWorkOrders: attemptedWorkOrders(
          await readRecords(join(recordDir, "phases.jsonl")),
        ),
        port: options.appPort ?? 8080,
        startPollMs: options.startPollMs ?? 1000,
        gate: pacer,
      });
      return;
    } catch (error) {
      const wedge = await wedgeBehind(course, site);
      const earlier = state.recoveries[cantiere.id] ?? [];
      if (wedge === undefined || earlier.some((r) => r.work_order === null)) {
        throw error;
      }
      earlier.push({
        work_order: null,
        note: `worker wedged during the collaudo (${wedge}); replaced by a fresh Sprite restored from the final bundle, and the collaudo given again`,
      });
      state.recoveries[cantiere.id] = earlier;
      await replaceWorker(course, site);
    }
  }
}

/** Why the worker is wedged, when a failed call to it was the wedge's doing; undefined when it answers. */
async function wedgeBehind(
  course: Course,
  site: Site,
): Promise<string | undefined> {
  const { fleet } = course.options;
  const { sprite } = site.cantiere;
  try {
    await until(sprite, course.clock, course.pollMs, undefined, async () => {
      await ask(fleet, sprite, "true");
      return true;
    });
    return undefined;
  } catch (error) {
    if (error instanceof Wedged) return error.description;
    throw error;
  }
}

async function drive(
  options: RoutineOptions,
  state: RoutineState,
  save: () => Promise<unknown>,
): Promise<void> {
  const { fleet, gara } = options;
  const clock = options.clock ?? realClock;
  const sites: Site[] = [];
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
    sites.push({
      cantiere,
      template,
      bundle,
      recordDir: join(options.archiveDir, "cantieri", cantiere.id),
      phases,
      timeoutMs: phases.reduce((sum, p) => sum + timeoutMs(p.timeout), 0),
      claudeVersion: "",
    });
  }
  const workOrders = await listWorkOrders(
    options.blueprintDir,
    gara.workOrders,
  );
  const heads = new Map<Template, string | undefined>();
  for (const site of sites) {
    if (state.provisioned.includes(site.cantiere.id)) continue;
    const { template } = site;
    if (heads.has(template)) continue;
    heads.set(
      template,
      template.scaffold === ""
        ? undefined
        : await (options.templateHead ?? githubHead)(template),
    );
  }
  for (const site of sites) {
    await mkdir(site.recordDir, { recursive: true });
    if (state.provisioned.includes(site.cantiere.id)) {
      site.claudeVersion = await recordedClaudeVersion(site.recordDir);
      continue;
    }
    // A worker a dead routine left half set up is started again from nothing.
    if (await fleet.exists(site.cantiere.sprite)) {
      await fleet.destroy(site.cantiere.sprite);
    }
    await provision(options, site, heads.get(site.template));
    state.provisioned.push(site.cantiere.id);
    await save();
  }

  // Started one place in, so that the first to run is not always the first template's first
  // workflow; each round then starts one place further along.
  const base = rotate(sites, 1);
  const rounds = workOrders.map((_, round) => rotate(base, round));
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
  Object.assign(pacer.reading, state.reading);
  state.reading = pacer.reading;
  if (!state.probed) {
    pacer.observe(await probe(fleet));
    state.probed = true;
    await save();
  }
  const course: Course = {
    options,
    state,
    save,
    clock,
    pollMs: options.pollMs ?? 5000,
    pacer,
    workOrders,
  };
  for (const site of sites) {
    if (state.restoring.includes(site.cantiere.id)) {
      await replaceWorker(course, site);
    }
  }
  await runRounds(course, sites, rounds);

  for (const site of sites) await judge(course, site);
  await markEnded(options.archiveDir, new Date(clock.now()), state);
  if (options.email !== undefined) {
    await sendVerdictEmail({
      archiveDir: options.archiveDir,
      fleet,
      ...options.email,
    });
  }
}

/** The harness version a worker's provisioning recorded. */
async function recordedClaudeVersion(recordDir: string): Promise<string> {
  const recorded: unknown = await Bun.file(
    join(recordDir, "provisioning.json"),
  ).json();
  const toolchain = isObj(recorded) ? recorded["toolchain"] : undefined;
  const line = isObj(toolchain) ? toolchain["claude"] : undefined;
  return harnessVersion(typeof line === "string" ? line : "");
}
