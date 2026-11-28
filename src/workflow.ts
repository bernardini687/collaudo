const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const VARIABLES = ["work_order", "work_order_base"] as const;

export interface FetchedSkill {
  source: string;
  commit: string;
  path: string;
  hash: string;
}

type Skill = "built-in" | FetchedSkill;

export interface Phase {
  name: string;
  prompt: string;
  model: string;
  effort: (typeof EFFORTS)[number];
  timeout: string;
  steering: string;
  guards: { unavailable_skills: string[]; deny: string[] };
}

export interface Workflow {
  name: string;
  harness: string;
  skills: Record<string, Skill>;
  phases: Phase[];
}

type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
export const isStrList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((item) => isStr(item));
/** The skill a phase prompt starts with, as in `/implement …`. */
export const promptSkill = (prompt: string): string | undefined =>
  /^\/([\w-]+)/u.exec(prompt)?.[1];
const isEffort = (v: unknown): v is Phase["effort"] =>
  EFFORTS.some((e) => e === v);

export class WorkflowError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

/** A positive whole number of seconds, minutes or hours, like 45m. */
const isTimeout = (timeout: string) => /^0*[1-9]\d*[smh]$/u.test(timeout);

function unknownVariables(text: string): string[] {
  const names = [...text.matchAll(/\{([^{}\s]+)\}/gu)].map((m) => m[1] ?? "");
  return names.filter((n) => !(VARIABLES as readonly string[]).includes(n));
}

function checkSkills(raw: unknown, problems: string[]): Record<string, Skill> {
  const skills: Record<string, Skill> = {};
  if (!isObj(raw)) {
    problems.push(
      "skills: must be a map of skill name to `built-in` or {fetched: {source, commit, path}, hash}",
    );
    return skills;
  }
  for (const [name, value] of Object.entries(raw)) {
    if (value === "built-in") {
      skills[name] = "built-in";
    } else if (isObj(value)) {
      const { fetched, hash } = value;
      const pin = isObj(fetched) ? fetched : {};
      const { source, commit, path } = pin;
      if (isStr(source) && isStr(commit) && isStr(path) && isStr(hash)) {
        skills[name] = { source, commit, path, hash };
      } else {
        const missing = [
          ...["source", "commit", "path"]
            .filter((k) => !isStr(pin[k]))
            .map((k) => `fetched.${k}`),
          ...(isStr(hash) ? [] : ["hash"]),
        ];
        problems.push(
          `skills.${name}: missing or non-string ${missing.join(", ")} (quote a hash that looks like a number)`,
        );
      }
    } else {
      problems.push(
        `skills.${name}: must be \`built-in\` or {fetched: {source, commit, path}, hash}`,
      );
    }
  }
  return skills;
}

function checkPhase(
  raw: unknown,
  at: string,
  skills: Record<string, Skill>,
  problems: string[],
): Phase | undefined {
  if (!isObj(raw)) {
    problems.push(`${at}: must be a map`);
    return undefined;
  }
  const before = problems.length;
  for (const key of [
    "name",
    "prompt",
    "model",
    "effort",
    "timeout",
    "steering",
    "guards",
  ]) {
    if (!(key in raw)) problems.push(`${at}: missing ${key}`);
  }
  for (const key of ["name", "prompt", "model", "timeout", "steering"]) {
    if (key in raw && !isStr(raw[key]))
      problems.push(`${at}.${key}: must be a string`);
  }
  const { name, prompt, model, effort, timeout, steering, guards } = raw;
  if (isStr(effort) && !isEffort(effort)) {
    problems.push(
      `${at}.effort: "${effort}" is not one of ${EFFORTS.join(", ")}`,
    );
  } else if ("effort" in raw && !isStr(effort)) {
    problems.push(`${at}.effort: must be one of ${EFFORTS.join(", ")}`);
  }
  if (isStr(timeout) && !isTimeout(timeout)) {
    problems.push(
      `${at}.timeout: "${timeout}" doesn't parse; use a number and s, m or h, like 45m`,
    );
  }
  for (const key of ["prompt", "steering"] as const) {
    const text = raw[key];
    if (isStr(text)) {
      for (const v of new Set(unknownVariables(text))) {
        problems.push(
          `${at}.${key}: unknown variable {${v}}; only ${VARIABLES.map((n) => `{${n}}`).join(" and ")} are allowed`,
        );
      }
    }
  }
  if (isStr(prompt)) {
    const skill = promptSkill(prompt);
    if (skill !== undefined && !(skill in skills)) {
      problems.push(
        `${at}.prompt: /${skill} is neither listed in skills nor built in`,
      );
    }
  }
  let unavailable: string[] = [];
  let deny: string[] = [];
  if (guards !== undefined) {
    if (isObj(guards)) {
      const u = guards["unavailable_skills"] ?? [];
      const d = guards["deny"] ?? [];
      if (isStrList(u)) unavailable = u;
      else
        problems.push(
          `${at}.guards.unavailable_skills: must be a list of skill names`,
        );
      if (isStrList(d)) deny = d;
      else problems.push(`${at}.guards.deny: must be a list of deny rules`);
      for (const s of unavailable) {
        if (!(s in skills))
          problems.push(
            `${at}.guards: guarded skill ${s} isn't listed in skills`,
          );
      }
    } else {
      problems.push(`${at}.guards: must be a map`);
    }
  }
  if (
    problems.length > before ||
    !isStr(name) ||
    !isStr(prompt) ||
    !isStr(model) ||
    !isEffort(effort) ||
    !isStr(timeout) ||
    !isStr(steering)
  )
    return undefined;
  return {
    name,
    prompt,
    model,
    effort,
    timeout,
    steering,
    guards: { unavailable_skills: unavailable, deny },
  };
}

export function parseWorkflow(text: string): Workflow {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(text);
  } catch (error) {
    throw new WorkflowError([
      `not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  if (!isObj(raw))
    throw new WorkflowError(["a workflow file must be a YAML map"]);
  for (const key of ["name", "harness", "skills", "phases"]) {
    if (!(key in raw)) problems.push(`missing ${key}`);
  }
  for (const key of ["name", "harness"]) {
    if (key in raw && !isStr(raw[key]))
      problems.push(`${key}: must be a string`);
  }
  const skills = "skills" in raw ? checkSkills(raw["skills"], problems) : {};
  const phases: Phase[] = [];
  if ("phases" in raw) {
    const list = raw["phases"];
    if (!Array.isArray(list) || list.length === 0) {
      problems.push("phases: must be a non-empty list");
    } else {
      list.forEach((p: unknown, i) => {
        const phase = checkPhase(p, `phases[${i}]`, skills, problems);
        if (phase) phases.push(phase);
      });
    }
  }
  if (problems.length > 0) throw new WorkflowError(problems);
  return {
    name: String(raw["name"]),
    harness: String(raw["harness"]),
    skills,
    phases,
  };
}
