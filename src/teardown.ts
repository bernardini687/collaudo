import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readArchive } from "./archive.ts";
import type { Fleet } from "./fleet.ts";
import { cantieri, MAIN_SPRITE } from "./gara.ts";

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
  const { dir, gara, meta, state, ended } = await readArchive(fleet, name);
  if (!ended && state.error === null && options.force !== true) {
    throw new Error(
      `${name} is still running: its workers are being driven. Wait for it, or pass --force`,
    );
  }
  const destroyed: string[] = [];
  for (const { sprite: worker } of cantieri(gara)) {
    if (worker === MAIN_SPRITE || !(await fleet.exists(worker))) continue;
    await fleet.destroy(worker);
    destroyed.push(worker);
  }

  const local = await mkdtemp(join(tmpdir(), "collaudo-teardown-"));
  try {
    const file = join(local, "gara.json");
    await Bun.write(
      file,
      `${JSON.stringify({ ...meta, torn_down: true }, null, 2)}\n`,
    );
    await fleet.push(MAIN_SPRITE, file, `${dir}/gara.json`);
  } finally {
    await rm(local, { recursive: true, force: true });
  }
  return destroyed;
}
