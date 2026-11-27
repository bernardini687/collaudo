import { join } from "node:path";
import { hashDir } from "./hash.ts";
import { isObj, isStrList, type Phase, type Workflow } from "./workflow.ts";

export const BASE_DIR = join(import.meta.dir, "..", "base");

/** Built-in skills of the current harness. Unlisted ones are hidden, so a new one has to be added by hand. */
const BUILTIN_SKILLS = [
  "deep-research",
  "design",
  "design-sync",
  "dataviz",
  "update-config",
  "verify",
  "debug",
  "code-review",
  "simplify",
  "batch",
  "fewer-permission-prompts",
  "doctor",
  "loop",
  "schedule",
  "claude-api",
  "workflow-authoring",
  "run",
  "run-skill-generator",
  "plugin-authoring",
  // Model-invocable but missing from the init message's skills list.
  "init",
  "security-review",
  "keybindings-help",
];

export type Settings = Record<string, unknown>;

export interface Base {
  steering: string;
  settings: Settings;
  hash: string;
}

const asRecord = (v: unknown): Settings => (isObj(v) ? v : {});

export async function loadBase(dir = BASE_DIR): Promise<Base> {
  const settings: unknown = await Bun.file(join(dir, "settings.json")).json();
  return {
    steering: await Bun.file(join(dir, "steering.md")).text(),
    settings: asRecord(settings),
    hash: await hashDir(dir),
  };
}

const off = (names: string[]) =>
  Object.fromEntries(names.map((n) => [n, "off"]));

export function mergeSettings(
  base: Settings,
  listedSkills: string[],
  unavailable: string[],
  deny: string[],
): Settings {
  const hidden = BUILTIN_SKILLS.filter((n) => !listedSkills.includes(n));
  const permissions = asRecord(base["permissions"]);
  const baseDeny = permissions["deny"];
  return {
    ...base,
    permissions: {
      ...permissions,
      deny: [
        ...(isStrList(baseDeny) ? baseDeny : []),
        ...unavailable.map((n) => `Skill(skill:${n})`),
        ...deny,
      ],
    },
    skillOverrides: {
      ...off(hidden),
      ...asRecord(base["skillOverrides"]),
      ...off(unavailable),
    },
  };
}

function mergeSteering(base: string, own: string): string {
  return own.trim() === "" ? base : `${base.trimEnd()}\n\n${own.trim()}\n`;
}

/** What one phase receives: the base merged with the phase's own steering and guards. */
export function phaseConfig(
  base: Base,
  workflow: Workflow,
  phase: Phase,
): { settings: Settings; steering: string } {
  return {
    settings: mergeSettings(
      base.settings,
      Object.keys(workflow.skills),
      phase.guards.unavailable_skills,
      phase.guards.deny,
    ),
    steering: mergeSteering(base.steering, phase.steering),
  };
}
