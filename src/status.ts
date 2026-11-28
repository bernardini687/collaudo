import { basename } from "node:path";
import { parseObject, readArchive } from "./archive.ts";
import { readText, type Fleet } from "./fleet.ts";
import { cantieri, MAIN_SPRITE } from "./gara.ts";
import { runningGare } from "./routine-service.ts";
import { parsePhaseRecords } from "./runner.ts";

/** The collaudo line of a cantiere, from its collaudo record. */
function collaudoLine(text: string | null): string {
  if (text === null) return "not yet judged";
  const record = parseObject(text);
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
  const {
    dir: archive,
    gara,
    meta,
    state,
    ended,
  } = await readArchive(fleet, name);

  const health =
    state.error === null
      ? ended
        ? "finished"
        : (await runningGare(fleet)).includes(name)
          ? "running"
          : "not running (no routine is driving it)"
      : `stopped: ${state.error}`;
  const lines = [
    `${gara.name}: ${health}${meta["torn_down"] === true ? " (apps torn down)" : ""}`,
  ];
  if (state.wait !== null) {
    lines.push(`waiting: ${state.wait.reason} (until ${state.wait.until})`);
  }
  const sites = await Promise.all(
    cantieri(gara).map(async (cantiere) => {
      const dir = `${archive}/cantieri/${cantiere.id}`;
      const [phases, collaudo] = await Promise.all([
        readText(fleet, MAIN_SPRITE, `${dir}/phases.jsonl`),
        readText(fleet, MAIN_SPRITE, `${dir}/collaudo.json`),
      ]);
      return { cantiere, phases, collaudo };
    }),
  );
  for (const { cantiere, phases, collaudo } of sites) {
    lines.push(
      "",
      `${cantiere.template} × ${cantiere.workflow} #${cantiere.repetition} (${cantiere.sprite})`,
    );
    const records = parsePhaseRecords(phases ?? "");
    for (const [workOrder, done] of Map.groupBy(records, (r) => r.work_order)) {
      lines.push(
        `  ${basename(workOrder)}: ${done.map((p) => `${p.phase} ${p.outcome}`).join(", ")}`,
      );
    }
    if (state.dispatched?.cantiere === cantiere.id) {
      lines.push(
        `  now: ${basename(state.dispatched.work_order)} from phase ${state.dispatched.phase}`,
      );
    }
    lines.push(`  collaudo: ${collaudoLine(collaudo)}`);
  }
  return `${lines.join("\n")}\n`;
}
