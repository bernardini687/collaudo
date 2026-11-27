import { readText, type Fleet } from "./fleet.ts";
import { archiveDirOf, cantieri, MAIN_SPRITE, parseGara } from "./gara.ts";
import { parsePhaseRecords } from "./runner.ts";
import { parseState } from "./routine.ts";
import { isObj } from "./workflow.ts";

const fileName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

const parsed = (text: string | null): Record<string, unknown> => {
  if (text === null) return {};
  try {
    const v: unknown = JSON.parse(text);
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
};

/** The collaudo line of a cantiere, from its collaudo record. */
function collaudoLine(text: string | null): string {
  if (text === null) return "not yet judged";
  const record = parsed(text);
  if (record["started"] === true) {
    return `app started in ${String(record["start_ms"])} ms`;
  }
  const line = record["last_line"];
  return typeof line === "string" ? `did not start (${line})` : "did not start";
}

/**
 * The state of a gara, read from its archive on the main Sprite: each cantiere's work orders,
 * phases and outcomes, and what the routine is waiting for, and why.
 */
export async function status(fleet: Fleet, name: string): Promise<string> {
  const archive = archiveDirOf(name);
  const config = await readText(fleet, MAIN_SPRITE, `${archive}/gara.yaml`);
  if (config === null) throw new Error(`${MAIN_SPRITE} has no gara ${name}`);
  const gara = parseGara(config);
  const meta = parsed(
    await readText(fleet, MAIN_SPRITE, `${archive}/gara.json`),
  );
  const stateText = await readText(fleet, MAIN_SPRITE, `${archive}/state.json`);
  const state = parseState(stateText ?? "{}");

  const ended = meta["ended_at"] !== null && meta["ended_at"] !== undefined;
  let health = ended ? "finished" : "running";
  if (state.error !== null) health = `stopped: ${state.error}`;
  const lines = [
    `${gara.name}: ${health}${meta["torn_down"] === true ? " (apps torn down)" : ""}`,
  ];
  if (state.wait !== null) {
    lines.push(
      `waiting: ${state.wait.reason}${state.wait.until === null ? "" : ` (until ${state.wait.until})`}`,
    );
  }
  for (const cantiere of cantieri(gara)) {
    const dir = `${archive}/cantieri/${cantiere.id}`;
    lines.push(
      "",
      `${cantiere.template} × ${cantiere.workflow} #${cantiere.repetition} (${cantiere.sprite})`,
    );
    const records = parsePhaseRecords(
      (await readText(fleet, MAIN_SPRITE, `${dir}/phases.jsonl`)) ?? "",
    );
    for (const [workOrder, phases] of Map.groupBy(
      records,
      (r) => r.work_order,
    )) {
      lines.push(
        `  ${fileName(workOrder)}: ${phases.map((p) => `${p.phase} ${p.outcome}`).join(", ")}`,
      );
    }
    if (state.dispatched?.cantiere === cantiere.id) {
      lines.push(
        `  now: ${fileName(state.dispatched.work_order)} from phase ${state.dispatched.phase}`,
      );
    }
    lines.push(
      `  collaudo: ${collaudoLine(await readText(fleet, MAIN_SPRITE, `${dir}/collaudo.json`))}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
