import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readText, type Fleet } from "./fleet.ts";
import { archiveDirOf, cantieri, MAIN_SPRITE, parseGara } from "./gara.ts";
import { parseState } from "./routine.ts";
import { isObj } from "./workflow.ts";

/**
 * Destroys a gara's workers once hand QA is over, and marks the gara "apps torn down" in its
 * archive. It never touches the main Sprite or anything else in the archive, and it runs only
 * when asked.
 */
export async function teardown(
  fleet: Fleet,
  name: string,
  options: { force?: boolean } = {},
): Promise<string[]> {
  const archive = archiveDirOf(name);
  const config = await readText(fleet, MAIN_SPRITE, `${archive}/gara.yaml`);
  if (config === null) throw new Error(`${MAIN_SPRITE} has no gara ${name}`);
  const metaFile = `${archive}/gara.json`;
  const meta: unknown = JSON.parse(
    (await readText(fleet, MAIN_SPRITE, metaFile)) ?? "{}",
  );
  const running = isObj(meta) && (meta["ended_at"] ?? null) === null;
  const state = parseState(
    (await readText(fleet, MAIN_SPRITE, `${archive}/state.json`)) ?? "{}",
  );
  if (running && state.error === null && options.force !== true) {
    throw new Error(
      `${name} is still running: its workers are being driven. Wait for it, or pass --force`,
    );
  }
  const workers = cantieri(parseGara(config)).map((c) => c.sprite);
  const destroyed: string[] = [];
  for (const worker of workers) {
    if (worker === MAIN_SPRITE || !(await fleet.exists(worker))) continue;
    await fleet.destroy(worker);
    destroyed.push(worker);
  }

  const local = await mkdtemp(join(tmpdir(), "collaudo-teardown-"));
  try {
    const file = join(local, "gara.json");
    await Bun.write(
      file,
      `${JSON.stringify({ ...(isObj(meta) ? meta : {}), torn_down: true }, null, 2)}\n`,
    );
    await fleet.push(MAIN_SPRITE, file, metaFile);
  } finally {
    await rm(local, { recursive: true, force: true });
  }
  return destroyed;
}
