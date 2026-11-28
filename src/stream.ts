import { isObj } from "./workflow.ts";

export interface Window {
  utilization: number;
  resets_at?: string;
}

/** The latest utilisation of each usage window, as far as it is known. */
export interface Reading {
  five_hour?: Window;
  seven_day?: Window;
}

export interface Session {
  model: string | undefined;
  skills: string[];
  /** Each call of the Skill tool, by skill, in order. */
  skillCalls: string[];
  /** Sub-agents the session launched. */
  subagents: number;
  results: number;
  turns: number;
  summary: string;
  resultFailed: boolean;
  usageLimitHit: boolean;
  resetAt: string | undefined;
  tokens: Record<string, unknown>;
  permissionDenials: { tool: string; input: string }[];
  fiveHourFirst: number | null;
  readings: Reading;
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === "number" ? v : undefined;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Reset instants arrive as epoch seconds or as text; both become ISO strings. */
function instant(v: unknown): string | undefined {
  const when =
    typeof v === "number" ? new Date(v * 1000) : new Date(str(v) ?? "");
  return Number.isNaN(when.getTime()) ? undefined : when.toISOString();
}

function window(v: unknown): Window | undefined {
  if (!isObj(v)) return undefined;
  const utilization = num(v["utilization"]);
  if (utilization === undefined) return undefined;
  const resets = instant(v["resets_at"] ?? v["resetsAt"]);
  return resets === undefined
    ? { utilization }
    : { utilization, resets_at: resets };
}

export function parseReading(v: unknown): Reading {
  const reading: Reading = {};
  if (!isObj(v)) return reading;
  const five = window(v["five_hour"]);
  const seven = window(v["seven_day"]);
  if (five !== undefined) reading.five_hour = five;
  if (seven !== undefined) reading.seven_day = seven;
  return reading;
}

const LIMIT_TEXT = /hit your .*limit|limit reached/iu;

/** Folds a stream-json transcript into what the runner records about a session. */
export function summarise(transcript: string): Session {
  const session: Session = {
    model: undefined,
    skills: [],
    skillCalls: [],
    subagents: 0,
    results: 0,
    turns: 0,
    summary: "",
    resultFailed: false,
    usageLimitHit: false,
    resetAt: undefined,
    tokens: {},
    permissionDenials: [],
    fiveHourFirst: null,
    readings: {},
  };
  for (const line of transcript.split("\n")) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObj(event)) continue;
    const { type, subtype } = event;
    if (type === "system" && subtype === "init") {
      session.model = str(event["model"]);
      session.skills = list(event["skills"]).filter(
        (s): s is string => typeof s === "string",
      );
    } else if (type === "assistant" && isObj(event["message"])) {
      for (const block of list(event["message"]["content"])) {
        if (!isObj(block) || block["type"] !== "tool_use") continue;
        const input = isObj(block["input"]) ? block["input"] : {};
        const skill = str(input["skill"]);
        if (block["name"] === "Skill" && skill !== undefined) {
          session.skillCalls.push(skill);
        }
        if (block["name"] === "Agent" || block["name"] === "Task") {
          session.subagents += 1;
        }
      }
    } else if (type === "rate_limit_event") {
      const info = event["rate_limit_info"];
      if (!isObj(info)) continue;
      const windows = parseReading(info["unifiedWindows"]);
      session.fiveHourFirst ??= windows.five_hour?.utilization ?? null;
      Object.assign(session.readings, windows);
      if (info["status"] === "rejected") {
        session.usageLimitHit = true;
        session.resetAt = instant(info["resetsAt"]) ?? session.resetAt;
      }
    } else if (type === "result") {
      session.results += 1;
      session.turns += num(event["num_turns"]) ?? 0;
      session.summary = str(event["result"]) ?? "";
      session.resultFailed =
        event["is_error"] === true || (str(subtype) ?? "success") !== "success";
      session.tokens = isObj(event["modelUsage"]) ? event["modelUsage"] : {};
      if (session.resultFailed && LIMIT_TEXT.test(session.summary)) {
        session.usageLimitHit = true;
      }
      for (const denial of list(event["permission_denials"])) {
        if (!isObj(denial)) continue;
        session.permissionDenials.push({
          tool: str(denial["tool_name"]) ?? "unknown",
          input: JSON.stringify(denial["tool_input"] ?? null).slice(0, 120),
        });
      }
    }
  }
  return session;
}
