import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CheckerRecord } from "./checker/index.ts";
import {
  attemptedWorkOrders,
  type Cantiere,
  cantieri,
  type Gara,
  parseGara,
  scaffoldRepo,
  workOrderNumber,
} from "./gara.ts";
import { type PhaseRecord, readManifest } from "./runner.ts";
import type { StoryVerdict } from "./suite/fold.ts";
import { CHECKS } from "./suite/tests.ts";
import { isObj, isStrList } from "./workflow.ts";

const storyNames = new Map<number, string>();
for (const t of CHECKS)
  if (!storyNames.has(t.story)) storyNames.set(t.story, t.name);

export const STORY_COUNT = storyNames.size;

type Cause = "usage limit" | "infrastructure failure";

/** The word on a seal, by what became of the cantiere. */
const WORDS = {
  finished: "COLLAUDATO",
  did_not_start: "DID NOT START",
  stopped: "STOPPED",
} as const;

interface Verdict {
  kind: keyof typeof WORDS;
  word: (typeof WORDS)[keyof typeof WORDS];
}

interface Work {
  number: number;
  title: string;
  state: "clean" | "incident" | "not_run";
}

/** How one phase of the workflow used its skills, over the work orders it ran on. */
interface PhaseSkills {
  phase: string;
  workOrders: number;
  /** Each skill the phase called, and on how many of its work orders. */
  calls: { skill: string; workOrders: number }[];
  subagents: number;
}

export interface Certificate {
  id: string;
  repetition: number;
  template: {
    name: string;
    bare: boolean;
    link: string | null;
    commit: string | null;
  };
  workflow: string;
  verdict: Verdict;
  /** Stories accepted by the hidden suite. */
  storiesPassed: number;
  stories: (StoryVerdict & { name: string })[];
  works: Work[];
  /** Null when the phase records predate keeping skill calls. */
  skills: {
    phases: PhaseSkills[];
    /** The workflow's skills no phase called or was started with; null when they can't be told. */
    neverCalled: string[] | null;
  } | null;
  harness: string;
  toolchain: string;
  /** Why the cantiere didn't finish; null when it did. */
  note: string | null;
  /** What stopped the cantiere, when it was stopped and the cause is recorded. */
  cause: Cause | null;
  start: { started: boolean; ms: number | null; lastLine: string | null };
  checker: CheckerRecord;
  cost: {
    wallMs: number;
    turns: number;
    tokens: number;
    fiveHourPercent: number;
    /** The five-hour utilisation after the last phase that read one. */
    fiveHourEnd: number | null;
    incidents: string[];
  };
  /** Where the app can be tried; null once the apps are torn down. */
  url: string | null;
}

export interface GaraVerdict {
  name: string;
  grid: string;
  scope: string;
  blueprint: string;
  startedAt: Date;
  endedAt: Date;
  weeklyUsage: { before: number; after: number } | null;
  tornDown: boolean;
  collaudo: { commit: string; repo: string };
  foreword: string;
  notes: string;
  /** In run order. */
  certificates: Certificate[];
  /** The largest added-lines total in the gara: the common scale of the stacked bars. */
  maxLines: number;
}

/** A wedge of a worker; its work order is null when the wedge was during the collaudo. */
interface Recovery {
  workOrder: number | null;
  note: string;
}

interface Meta {
  collaudo: { commit: string; repo: string };
  startedAt: Date;
  endedAt: Date;
  weeklyUsage: { before: number; after: number } | null;
  tornDown: boolean;
  workOrders: string[];
  stopped: Map<string, Cause>;
  recoveries: Map<string, Recovery[]>;
  urls: Map<string, string>;
}

interface Provisioning {
  template_commit: string | null;
  toolchain: Record<string, string | null>;
}

interface Collaudo {
  started: boolean;
  start_ms: number | null;
  last_line: string | null;
  stories: StoryVerdict[];
  checker: CheckerRecord;
  /** Absent from records made before it was checked. */
  url_public?: boolean;
}

const CAUSES: Record<string, Cause> = {
  usage_limit: "usage limit",
  infrastructure_failure: "infrastructure failure",
};

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string")
    throw new TypeError(`archive: ${what} must be text`);
  return v;
};
const obj = (v: unknown, what: string): Record<string, unknown> => {
  if (!isObj(v)) throw new Error(`archive: ${what} must be an object`);
  return v;
};
const date = (v: unknown, what: string): Date => {
  const d = new Date(str(v, what));
  if (Number.isNaN(d.getTime()))
    throw new TypeError(`archive: ${what} is not a date`);
  return d;
};

/** `gara.json`: what the archive knows about the gara beyond its cantieri's records. */
function parseMeta(raw: unknown): Meta {
  const m = obj(raw, "gara.json");
  const collaudo = obj(m["collaudo"], "collaudo");
  const usage = m["weekly_usage"];
  const workOrders = m["work_orders"];
  if (
    !Array.isArray(workOrders) ||
    !workOrders.every((w) => typeof w === "string")
  ) {
    throw new Error("archive: work_orders must be a list of paths");
  }
  const stopped = new Map<string, Cause>();
  for (const [id, cause] of Object.entries(
    obj(m["stopped"] ?? {}, "stopped"),
  )) {
    const known = typeof cause === "string" ? CAUSES[cause] : undefined;
    if (known === undefined)
      throw new Error(`archive: unknown stop cause for ${id}`);
    stopped.set(id, known);
  }
  const recoveries = new Map<string, Recovery[]>();
  for (const [id, list] of Object.entries(
    obj(m["recoveries"] ?? {}, "recoveries"),
  )) {
    recoveries.set(
      id,
      (Array.isArray(list) ? list : []).map((entry: unknown) => {
        const e = obj(entry, "a recovery");
        return {
          workOrder: e["work_order"] === null ? null : Number(e["work_order"]),
          note: str(e["note"], "a recovery note"),
        };
      }),
    );
  }
  const urls = new Map<string, string>();
  for (const [id, url] of Object.entries(obj(m["urls"] ?? {}, "urls"))) {
    urls.set(id, str(url, "a url"));
  }
  const u =
    usage === null || usage === undefined ? null : obj(usage, "weekly_usage");
  const weeklyUsage =
    u === null
      ? null
      : { before: Number(u["before"]), after: Number(u["after"]) };
  return {
    collaudo: {
      commit: str(collaudo["commit"], "collaudo.commit"),
      repo: str(collaudo["repo"], "collaudo.repo"),
    },
    startedAt: date(m["started_at"], "started_at"),
    endedAt: date(m["ended_at"], "ended_at"),
    weeklyUsage,
    tornDown: m["torn_down"] === true,
    workOrders,
    stopped,
    recoveries,
    urls,
  };
}

const workOrderTitle = (path: string): string => {
  const words = basename(path)
    .replace(/^\d+-/u, "")
    .replace(/\.md$/u, "")
    .replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function readJson(file: string): Promise<unknown> {
  return Bun.file(file).json();
}

const isPhase = (v: unknown): v is PhaseRecord =>
  isObj(v) &&
  typeof v["work_order"] === "string" &&
  typeof v["phase"] === "string" &&
  typeof v["outcome"] === "string" &&
  isObj(v["flags"]) &&
  isObj(v["five_hour"]) &&
  isObj(v["tokens"]) &&
  typeof v["wall_ms"] === "number" &&
  typeof v["turns"] === "number" &&
  typeof v["harness_version"] === "string";

const isProvisioning = (v: unknown): v is Provisioning =>
  isObj(v) && isObj(v["toolchain"]);

const isCollaudo = (v: unknown): v is Collaudo =>
  isObj(v) &&
  typeof v["started"] === "boolean" &&
  Array.isArray(v["stories"]) &&
  isObj(v["checker"]);

async function readPhases(file: string): Promise<PhaseRecord[]> {
  const f = Bun.file(file);
  if (!(await f.exists())) return [];
  return (await f.text())
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): PhaseRecord => {
      const parsed: unknown = JSON.parse(line);
      if (!isPhase(parsed))
        throw new Error("archive: a phase record is malformed");
      return parsed;
    });
}

const flagged = (p: PhaseRecord): string[] => {
  const flags: string[] = [];
  if (p.flags.empty_diff) flags.push("empty diff");
  if (p.flags.asked) flags.push("asked a question");
  if (p.flags.head_moved) flags.push("moved HEAD");
  if (p.flags.unexpected_skills.length > 0)
    flags.push(`unexpected skills: ${p.flags.unexpected_skills.join(", ")}`);
  if (p.flags.permission_denials.length > 0)
    flags.push(`${p.flags.permission_denials.length} permission denial(s)`);
  return flags;
};

const tokenTotal = (tokens: Record<string, unknown>): number =>
  Object.values(tokens).reduce<number>((sum, usage) => {
    if (!isObj(usage)) return sum;
    return (
      sum +
      Object.entries(usage).reduce(
        (s, [key, value]) =>
          /tokens$/iu.test(key) && typeof value === "number" ? s + value : s,
        0,
      )
    );
  }, 0);

function harnessOf(phases: PhaseRecord[]): string {
  const versions = [...new Set(phases.map((p) => p.harness_version))].toSorted(
    (a, b) => a.localeCompare(b, "en", { numeric: true }),
  );
  if (versions.length === 0) return "unknown";
  return `Claude Code ${[...new Set([versions[0], versions.at(-1)])].join(" – ")}`;
}

const HIDDEN_TOOLS = new Set(["claude", "git"]);

const toolchainOf = (p: Provisioning): string => {
  const tools = Object.entries(p.toolchain)
    .filter(([tool, version]) => version !== null && !HIDDEN_TOOLS.has(tool))
    .map(([tool, version]) => `${tool} ${version}`);
  return tools.length === 0 ? "unknown" : tools.join(" · ");
};

/** The workflow's skills, and those its phases are started with, from its archived bundle. */
async function workflowSkills(
  dir: string,
  workflow: string,
): Promise<{ skills: string[]; prompted: string[] } | null> {
  try {
    const { phases, skills } = await readManifest(
      join(dir, "bundles", workflow),
    );
    const prompted = phases.flatMap(
      (p) => /^\/(?<skill>[\w-]+)/u.exec(p.prompt)?.groups?.["skill"] ?? [],
    );
    return { skills, prompted };
  } catch {
    return null;
  }
}

function skillsOf(
  phases: PhaseRecord[],
  workflow: { skills: string[]; prompted: string[] } | null,
): Certificate["skills"] {
  const ran = phases.filter((p) => p.outcome !== "not_run");
  if (!ran.some((p) => p.skills_called !== undefined)) return null;
  const byPhase = [...Map.groupBy(ran, (p) => p.phase)].map(
    ([phase, records]): PhaseSkills => {
      const orders = new Map<string, Set<string>>();
      for (const r of records) {
        for (const skill of r.skills_called ?? []) {
          orders.set(skill, (orders.get(skill) ?? new Set()).add(r.work_order));
        }
      }
      return {
        phase,
        workOrders: new Set(records.map((r) => r.work_order)).size,
        calls: [...orders].map(([skill, wos]) => ({
          skill,
          workOrders: wos.size,
        })),
        subagents: records.reduce((sum, r) => sum + (r.subagents ?? 0), 0),
      };
    },
  );
  const called = new Set(ran.flatMap((p) => p.skills_called ?? []));
  return {
    phases: byPhase,
    neverCalled:
      workflow === null
        ? null
        : workflow.skills.filter(
            (s) => !called.has(s) && !workflow.prompted.includes(s),
          ),
  };
}

async function certificate(
  dir: string,
  gara: Gara,
  cantiere: Cantiere,
  meta: Meta,
): Promise<Certificate> {
  const record = join(dir, "cantieri", cantiere.id);
  const [provisioning, collaudo, phases, workflow] = await Promise.all([
    readJson(join(record, "provisioning.json")),
    readJson(join(record, "collaudo.json")),
    readPhases(join(record, "phases.jsonl")),
    workflowSkills(dir, cantiere.workflow),
  ]);
  if (!isProvisioning(provisioning) || !isCollaudo(collaudo)) {
    throw new Error(`archive: the records of ${cantiere.id} are malformed`);
  }
  const template = gara.templates.find((t) => t.name === cantiere.template);
  const repo = template === undefined ? undefined : scaffoldRepo(template);
  const commit = provisioning.template_commit;

  const incidents: string[] = [];
  const incidentOrders = new Set<number>();
  const attempted = attemptedWorkOrders(phases);
  for (const p of phases) {
    const wo = workOrderNumber(p.work_order);
    if (!attempted.has(wo)) continue;
    const problems = [
      ...(p.outcome === "ok" ? [] : [p.outcome.replace("_", " ")]),
      ...flagged(p),
    ];
    if (problems.length > 0) {
      incidents.push(`WO${wo} ${p.phase}: ${problems.join(", ")}`);
      incidentOrders.add(wo);
    }
  }
  if (collaudo.url_public === false) {
    incidents.push("Collaudo: the app's URL did not open to the public");
  }
  for (const r of meta.recoveries.get(cantiere.id) ?? []) {
    if (r.workOrder === null) {
      incidents.push(`Collaudo: ${r.note}`);
    } else {
      incidents.push(`WO${r.workOrder}: ${r.note}`);
      incidentOrders.add(r.workOrder);
    }
  }
  const works = meta.workOrders.map((path): Work => {
    const number = workOrderNumber(path);
    const state = attempted.has(number)
      ? incidentOrders.has(number)
        ? "incident"
        : "clean"
      : "not_run";
    return { number, title: workOrderTitle(path), state };
  });

  const notRun = works
    .filter((w) => w.state === "not_run")
    .map((w) => `WO${w.number}`);
  const cause = meta.stopped.get(cantiere.id);
  const stopped = cause !== undefined || notRun.length > 0;
  const { started } = collaudo;
  const kind = stopped ? "stopped" : started ? "finished" : "did_not_start";

  const noteParts: string[] = [];
  if (stopped) {
    noteParts.push(
      `${cause === undefined ? "Stopped, cause not recorded" : `Stopped by ${cause}`}${notRun.length > 0 ? `: ${notRun.join(", ")} not run` : ""}. What was built was still judged.`,
    );
  }
  if (!started)
    noteParts.push(
      "The app did not answer within 60 s under the start convention.",
    );

  const fiveHour = phases.reduce((sum, p) => {
    const { first, last } = p.five_hour;
    return first === null || last === null
      ? sum
      : sum + Math.max(0, last - first);
  }, 0);

  return {
    id: cantiere.id,
    repetition: cantiere.repetition,
    template: {
      name: cantiere.template,
      bare: template?.scaffold === "",
      link:
        repo === undefined || commit === null
          ? null
          : `https://github.com/${repo}/commit/${commit}`,
      commit,
    },
    workflow: cantiere.workflow,
    verdict: { kind, word: WORDS[kind] },
    storiesPassed: collaudo.stories.filter((s) => s.state === "accepted")
      .length,
    stories: collaudo.stories.map((s) => ({
      ...s,
      name: storyNames.get(s.story) ?? `story ${s.story}`,
    })),
    works,
    skills: skillsOf(phases, workflow),
    harness: harnessOf(phases),
    toolchain: toolchainOf(provisioning),
    note: noteParts.length === 0 ? null : noteParts.join(" "),
    cause: cause ?? null,
    start: { started, ms: collaudo.start_ms, lastLine: collaudo.last_line },
    checker: collaudo.checker,
    cost: {
      wallMs: phases.reduce((s, p) => s + p.wall_ms, 0),
      turns: phases.reduce((s, p) => s + p.turns, 0),
      tokens: phases.reduce((s, p) => s + tokenTotal(p.tokens), 0),
      fiveHourPercent: Math.round(fiveHour * 100),
      fiveHourEnd:
        phases.findLast((p) => p.five_hour.last !== null)?.five_hour.last ??
        null,
      incidents,
    },
    url: meta.tornDown ? null : (meta.urls.get(cantiere.id) ?? null),
  };
}

export const addedLines = (c: Certificate): number =>
  Object.values(c.checker.size?.lines_by_language ?? {}).reduce(
    (s, n) => s + n,
    0,
  );

export const plural = (n: number, noun: string) =>
  `${n} ${noun}${n === 1 ? "" : "s"}`;

function scopeOf(gara: Gara, workOrders: number): string {
  if (gara.workOrders === "all") return `all ${workOrders} work orders`;
  return gara.workOrders === 1 ? "WO1 only" : `WO1–${gara.workOrders}`;
}

/** The cantieri in the order the gara started them; empty for an archive that doesn't say. */
async function runOrder(dir: string): Promise<string[]> {
  const file = Bun.file(join(dir, "run-order.json"));
  if (!(await file.exists())) return [];
  const recorded: unknown = await file.json();
  const base = isObj(recorded) ? recorded["base"] : undefined;
  return isStrList(base) ? base : [];
}

/** Everything a visitor sees about one gara, as a pure function of its archive directory. */
export async function verdict(dir: string): Promise<GaraVerdict> {
  const [yaml, json, order] = await Promise.all([
    Bun.file(join(dir, "gara.yaml")).text(),
    readJson(join(dir, "gara.json")),
    runOrder(dir),
  ]);
  const gara = parseGara(yaml);
  const meta = parseMeta(json);
  const position = (id: string) => {
    const at = order.indexOf(id);
    return at === -1 ? order.length : at;
  };
  const certificates = await Promise.all(
    cantieri(gara)
      .toSorted((a, b) => position(a.id) - position(b.id))
      .map((c) => certificate(dir, gara, c, meta)),
  );
  return {
    name: gara.name,
    grid: `${plural(gara.templates.length, "template")} × ${plural(gara.workflows.length, "workflow")} × ${plural(gara.repetitions, "repetition")}`,
    scope: scopeOf(gara, meta.workOrders.length),
    blueprint: `${gara.blueprint.name}@${gara.blueprint.tag}`,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    weeklyUsage: meta.weeklyUsage,
    tornDown: meta.tornDown,
    collaudo: meta.collaudo,
    foreword: gara.foreword,
    notes: gara.notes,
    certificates,
    maxLines: Math.max(1, ...certificates.map((c) => addedLines(c))),
  };
}

async function tryVerdict(root: string, name: string) {
  const dir = join(root, name);
  const metaFile = join(dir, "gara.json");
  if (!(await Bun.file(metaFile).exists())) return null;
  try {
    const meta = await readJson(metaFile);
    if (isObj(meta) && (meta["ended_at"] ?? null) === null) return null;
    return await verdict(dir);
  } catch (error) {
    console.error(
      `archive: skipping ${name}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Every finished gara archived under `root`, newest first. A gara still running has no verdict
 * yet; an unreadable archive is skipped so it can't take the others down.
 */
export async function verdicts(root: string): Promise<GaraVerdict[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => tryVerdict(root, entry.name)),
  );
  return all
    .filter((g) => g !== null)
    .toSorted((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
}

export const round = (n: number) => Math.round(n * 10) / 10;

/** Seeded from the cantiere's name, so a seal never moves between renders. */
export function sealGeometry(id: string): {
  rotation: number;
  dx: number;
  dy: number;
  seed: number;
} {
  let h = 2_166_136_261;
  for (const ch of id) {
    h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }
  const r = (i: number) => ((h >>> (i * 8)) & 255) / 255;
  return {
    rotation: round(-24 + r(0) * 34),
    dx: round(-18 + r(1) * 26),
    dy: round(-10 + r(2) * 20),
    seed: h % 97,
  };
}
