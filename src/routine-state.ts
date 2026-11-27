import type { DoneMarker } from "./runner.ts";
import { parseReading, type Reading } from "./stream.ts";
import type { Wait } from "./pacing.ts";
import { isObj } from "./workflow.ts";

export type HandBackReason = NonNullable<DoneMarker["reason"]>;

export const isHandBackReason = (v: unknown): v is HandBackReason =>
  v === "paused_for_headroom" || v === "usage_limit";

export type StopCause = "usage_limit" | "infrastructure_failure";

const isStopCause = (v: unknown): v is StopCause =>
  v === "usage_limit" || v === "infrastructure_failure";

/** A wedge of a worker; its work order is null when the wedge was during the collaudo. */
interface Recovery {
  work_order: number | null;
  note: string;
}

/** Where a cantiere is in the work order it is carrying out. */
export interface Cursor {
  work_order: string;
  /** The phase the next dispatch starts from. */
  from: number;
  /** How many dispatches of it have been made, so that no two share an id. */
  attempt: number;
  /** Whether a phase that hit the usage limit has had its second chance. */
  rerun: boolean;
  /** When a wait on the seat's usage that a hand-back asked for is over, if one is in progress. */
  resume_at?: string;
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
  stopped: Record<string, StopCause>;
  /** The wedges of each cantiere's worker, and what was done about them. */
  recoveries: Record<string, Recovery[]>;
  /** The cantieri whose workers are set up. */
  provisioned: string[];
  /** The cantieri whose workers are being replaced. */
  restoring: string[];
  /** For each cantiere, the first work order (by index) and phase not yet recorded. */
  next: Record<string, { work_order: number; phase: number }>;
  /** For each cantiere, the work order it is carrying out. */
  cursors: Record<string, Cursor>;
  /** The latest utilisation of the shared seat, and whether the first reading has been taken. */
  reading: Reading;
  probed: boolean;
  /** Why the routine stopped, when it did. */
  error: string | null;
}

export const emptyState = (): RoutineState => ({
  dispatched: null,
  completed: [],
  wait: null,
  waits: [],
  stopped: {},
  recoveries: {},
  provisioned: [],
  restoring: [],
  next: {},
  cursors: {},
  reading: {},
  probed: false,
  error: null,
});

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? (v as unknown[]).filter((x) => typeof x === "string") : [];

function parseCursor(v: unknown): Cursor | undefined {
  if (
    !isObj(v) ||
    typeof v["work_order"] !== "string" ||
    typeof v["from"] !== "number" ||
    typeof v["attempt"] !== "number"
  ) {
    return undefined;
  }
  return {
    work_order: v["work_order"],
    from: v["from"],
    attempt: v["attempt"],
    rerun: v["rerun"] === true,
    ...(typeof v["resume_at"] === "string"
      ? { resume_at: v["resume_at"] }
      : {}),
  };
}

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
      if (isStopCause(cause)) state.stopped[id] = cause;
    }
  }
  const recoveries = v["recoveries"];
  if (isObj(recoveries)) {
    for (const [id, list] of Object.entries(recoveries)) {
      if (!Array.isArray(list)) continue;
      state.recoveries[id] = (list as unknown[]).flatMap((entry) =>
        isObj(entry) &&
        (entry["work_order"] === null ||
          typeof entry["work_order"] === "number") &&
        typeof entry["note"] === "string"
          ? [{ work_order: entry["work_order"], note: entry["note"] }]
          : [],
      );
    }
  }
  state.provisioned = strings(v["provisioned"]);
  state.restoring = strings(v["restoring"]);
  const next = v["next"];
  if (isObj(next)) {
    for (const [id, at] of Object.entries(next)) {
      if (
        isObj(at) &&
        typeof at["work_order"] === "number" &&
        typeof at["phase"] === "number"
      ) {
        state.next[id] = { work_order: at["work_order"], phase: at["phase"] };
      }
    }
  }
  const cursors = v["cursors"];
  if (isObj(cursors)) {
    for (const [id, c] of Object.entries(cursors)) {
      const cursor = parseCursor(c);
      if (cursor !== undefined) state.cursors[id] = cursor;
    }
  }
  state.reading = parseReading(v["reading"]);
  state.probed = v["probed"] === true;
  if (typeof v["error"] === "string") state.error = v["error"];
  return state;
}
