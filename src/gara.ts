import { basename } from "node:path";
import type { PhaseRecord } from "./runner.ts";
import { isObj, isStrList } from "./workflow.ts";

export const SPRITE_PREFIX = "collaudo-";
export const MAIN_SPRITE = `${SPRITE_PREFIX}main`;
const MAX_NAME = 63;

/** A scaffold command, or "" for a bare repo. */
export interface Template {
  name: string;
  scaffold: string;
}

/** The `owner/repo` a scaffold command names, if any. */
export function scaffoldRepo(template: Template): string | undefined {
  return template.scaffold
    .split(/\s+/u)
    .find((word) => /^\w[\w.-]*\/\w[\w.-]*$/u.test(word));
}

/** The leading number of a work order's file name. */
export const workOrderNumber = (path: string): number =>
  Number(/^\d+/u.exec(basename(path))?.[0]);

/** The work orders a cantiere attempted: those with a phase that ran. */
export const attemptedWorkOrders = (records: PhaseRecord[]): Set<number> =>
  new Set(
    records
      .filter((r) => r.outcome !== "not_run")
      .map((r) => workOrderNumber(r.work_order)),
  );

export interface Gara {
  name: string;
  blueprint: { name: string; tag: string };
  templates: Template[];
  /** Workflow files, each named after its file without the extension. */
  workflows: { file: string; name: string }[];
  repetitions: number;
  workOrders: "all" | number;
  foreword: string;
  notes: string;
}

/** One impresa's repetition: a template and a workflow, built on its own worker. */
export interface Cantiere {
  id: string;
  template: string;
  workflow: string;
  repetition: number;
  sprite: string;
}

/** Where a gara's archive lives on the main Sprite. */
export function archiveDirOf(name: string): string {
  if (!/^[\w-]+$/u.test(name)) {
    throw new GaraError([
      `name: ${JSON.stringify(name)} must be letters, digits, hyphens and underscores`,
    ]);
  }
  return `gare/${name}`;
}

export class GaraError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;

/** Lowercased and reduced to letters, digits and hyphens. */
const slug = (part: string) =>
  part.toLowerCase().replaceAll(/[^a-z0-9-]/gu, "");

const workflowName = (file: string) => basename(file).replace(/\.ya?ml$/u, "");

function parseTemplates(raw: unknown, problems: string[]): Gara["templates"] {
  if (!Array.isArray(raw) || raw.length === 0) {
    problems.push("templates: must be a non-empty list of {name, scaffold}");
    return [];
  }
  const templates: Gara["templates"] = [];
  raw.forEach((t: unknown, i) => {
    if (!isObj(t) || !isStr(t["name"]) || t["name"] === "") {
      problems.push(`templates[${i}]: needs a name`);
    } else if (isStr(t["scaffold"])) {
      templates.push({ name: t["name"], scaffold: t["scaffold"] });
    } else {
      problems.push(
        `templates[${i}] (${t["name"]}): scaffold must be a command, or "" for bare`,
      );
    }
  });
  return templates;
}

function parseBlueprint(
  raw: unknown,
  problems: string[],
): Gara["blueprint"] | undefined {
  const [name, tag, ...extra] = isStr(raw) ? raw.split("@") : [];
  if (
    name === undefined ||
    name === "" ||
    tag === undefined ||
    tag === "" ||
    extra.length > 0
  ) {
    problems.push("blueprint: must be <name>@<tag>");
    return undefined;
  }
  return { name, tag };
}

export function parseGara(text: string): Gara {
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(text);
  } catch (error) {
    throw new GaraError([
      `not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  if (!isObj(raw)) throw new GaraError(["a gara config must be a YAML map"]);
  const problems: string[] = [];

  const rawName = raw["name"];
  const name = isStr(rawName) && rawName.trim() !== "" ? rawName : undefined;
  if (name === undefined) problems.push("name: required");

  const blueprint = parseBlueprint(raw["blueprint"], problems);
  const templates = parseTemplates(raw["templates"], problems);

  const files = raw["workflows"];
  const workflows =
    isStrList(files) && files.length > 0
      ? files.map((file) => ({ file, name: workflowName(file) }))
      : undefined;
  if (workflows === undefined) {
    problems.push("workflows: must be a non-empty list of workflow files");
  }

  const rawRepetitions = raw["repetitions"];
  const repetitions = isCount(rawRepetitions) ? rawRepetitions : undefined;
  if (repetitions === undefined) {
    problems.push("repetitions: must be a positive whole number");
  }
  const rawWorkOrders = raw["work_orders"];
  const workOrders =
    rawWorkOrders === "all" || isCount(rawWorkOrders)
      ? rawWorkOrders
      : undefined;
  if (workOrders === undefined) {
    problems.push("work_orders: must be `all` or a positive whole number");
  }
  const textField = (field: string): string => {
    const value = raw[field] === undefined ? "" : raw[field];
    if (isStr(value)) return value;
    problems.push(`${field}: must be text`);
    return "";
  };
  const foreword = textField("foreword");
  const notes = textField("notes");

  if (
    problems.length > 0 ||
    name === undefined ||
    blueprint === undefined ||
    workflows === undefined ||
    repetitions === undefined ||
    workOrders === undefined
  ) {
    throw new GaraError(problems);
  }
  return {
    name,
    blueprint,
    templates,
    workflows,
    repetitions,
    workOrders,
    foreword,
    notes,
  };
}

/**
 * The grid of templates × workflows, repeated. Refuses worker names that collide or that don't
 * fit the Sprites name rules.
 */
export function cantieri(gara: Gara): Cantiere[] {
  const grid: Cantiere[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (let repetition = 1; repetition <= gara.repetitions; repetition++) {
    for (const template of gara.templates) {
      for (const workflow of gara.workflows) {
        const id = [gara.name, template.name, workflow.name, repetition]
          .map((part) => slug(String(part)))
          .join("-");
        const sprite = `${SPRITE_PREFIX}${id}`;
        const which = `${template.name} × ${workflow.name} #${repetition}`;
        if (seen.has(sprite))
          problems.push(`${which}: name ${sprite} collides`);
        seen.add(sprite);
        if (sprite.length > MAX_NAME || /--|-$/u.test(sprite)) {
          problems.push(
            `${which}: ${sprite} doesn't fit the Sprites name rules`,
          );
        }
        grid.push({
          id,
          template: template.name,
          workflow: workflow.name,
          repetition,
          sprite,
        });
      }
    }
  }
  if (problems.length > 0) throw new GaraError(problems);
  return grid;
}
