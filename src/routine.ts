import { mkdir, readdir, rm } from "node:fs/promises";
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
  readManifest,
  RUNNER_IDENTITY,
  timeoutMs,
} from "./runner.ts";
import { BASELINE_MESSAGE } from "./checker/size.ts";
import { type Clock, collaudo } from "./collaudo.ts";
import { type Mailer, sendVerdictEmail } from "./email.ts";
import { isObj } from "./workflow.ts";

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

/** What provisioning a cantiere needs, resolved once per gara. */
interface Site {
  cantiere: Cantiere;
  template: Template;
  bundle: string;
  recordDir: string;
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

/** What the phases of a bundle may take at most. */
async function phaseTimeouts(bundle: string): Promise<number> {
  const { phases } = await readManifest(bundle);
  return phases.reduce((sum, p) => sum + timeoutMs(p.timeout), 0);
}

function parseMarker(text: string): DoneMarker | undefined {
  try {
    const v: unknown = JSON.parse(text);
    if (!isObj(v) || typeof v["dispatch"] !== "string") return undefined;
    const reason = v["reason"];
    return {
      dispatch: v["dispatch"],
      status: v["status"] === "complete" ? "complete" : "handed_back",
      ...(reason === "paused_for_headroom" || reason === "usage_limit"
        ? { reason }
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
    'git -C cantiere bundle create "$HOME/out/repo.bundle" --all',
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
  wait: { reason: string; until: string } | null;
  /** Why the routine stopped, when it did. */
  error: string | null;
}

const emptyState = (): RoutineState => ({
  dispatched: null,
  completed: [],
  wait: null,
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
  if (typeof v["error"] === "string") state.error = v["error"];
  return state;
}

const START_RUNNER =
  'mkdir -p out && nohup bun collaudo/runner.js --dispatch collaudo/dispatch.json --bundle "$HOME/bundle" --repo "$HOME/cantiere" --out "$HOME/out" --token-file "$HOME/secrets/claude-token" > out/runner.log 2>&1 < /dev/null &';

/** Stamps the end of the gara into its `gara.json`, unless the archive already says when. */
async function markEnded(archiveDir: string, at: Date): Promise<void> {
  const file = Bun.file(join(archiveDir, "gara.json"));
  if (!(await file.exists())) return;
  const meta: unknown = await file.json();
  if (!isObj(meta) || (meta["ended_at"] ?? null) !== null) return;
  await Bun.write(
    file,
    `${JSON.stringify({ ...meta, ended_at: at.toISOString() }, null, 2)}\n`,
  );
}

/**
 * Carries a gara through provisioning, then each work order on each cantiere in turn: dispatch,
 * wait for the done-marker, collect into the archive. Why it stopped, if it did, goes into the
 * state file.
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

async function drive(
  options: RoutineOptions,
  state: RoutineState,
  save: () => Promise<unknown>,
): Promise<void> {
  const { fleet, gara } = options;
  const clock = options.clock ?? realClock;
  const pollMs = options.pollMs ?? 5000;
  const sites: Site[] = cantieri(gara).map((cantiere) => {
    const template = gara.templates.find((t) => t.name === cantiere.template);
    const bundle = options.bundles[cantiere.workflow];
    if (bundle === undefined) {
      throw new GaraError([`no bundle for workflow ${cantiere.workflow}`]);
    }
    if (template === undefined) {
      throw new GaraError([`${cantiere.id}: no template ${cantiere.template}`]);
    }
    return {
      cantiere,
      template,
      bundle,
      recordDir: join(options.archiveDir, "cantieri", cantiere.id),
    };
  });
  const timeouts = new Map<string, number>();
  for (const { bundle } of sites) {
    if (!timeouts.has(bundle))
      timeouts.set(bundle, await phaseTimeouts(bundle));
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

  for (const workOrder of workOrders) {
    for (const { cantiere, bundle, recordDir } of sites) {
      const { sprite } = cantiere;
      const id = `${cantiere.id}:${workOrder}:0`;
      state.dispatched = {
        cantiere: cantiere.id,
        work_order: workOrder,
        phase: 0,
        id,
      };
      await save();
      const dispatchFile = join(recordDir, "dispatch.json");
      const dispatch: Dispatch = {
        id,
        work_order: workOrder,
        from_phase: 0,
        utilisation: {},
      };
      await Bun.write(dispatchFile, JSON.stringify(dispatch));
      await fleet.push(sprite, dispatchFile, "collaudo/dispatch.json");
      const deadline =
        clock.now() + (timeouts.get(bundle) ?? 0) + WEDGE_GRACE_MS;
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
        pollMs,
      );
      if (marker.status !== "complete") {
        throw new Error(
          `${sprite} handed back (${marker.reason ?? "unknown"}); pacing is not implemented`,
        );
      }
      await collect(fleet, sprite, recordDir);
      state.completed.push({ cantiere: cantiere.id, work_order: workOrder });
      state.dispatched = null;
      state.wait = null;
      await save();
    }
  }

  const attemptedWorkOrders = new Set(
    workOrders.map((w) => workOrderNumber(w)),
  );
  for (const { cantiere, recordDir } of sites) {
    if (await Bun.file(join(recordDir, "collaudo.json")).exists()) continue;
    await collaudo({
      fleet,
      clock,
      sprite: cantiere.sprite,
      recordDir,
      attemptedWorkOrders,
      port: options.appPort ?? 8080,
      startPollMs: options.startPollMs ?? 1000,
    });
  }
  await markEnded(options.archiveDir, new Date(clock.now()));
  if (options.email !== undefined) {
    await sendVerdictEmail({
      archiveDir: options.archiveDir,
      fleet,
      ...options.email,
    });
  }
}
