import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Archive, readArchive } from "./archive.ts";
import { backUpGare, gareOnMain } from "./backup.ts";
import type { Fleet } from "./fleet.ts";
import { cantieri, MAIN_SPRITE } from "./gara.ts";

/**
 * Destroys a gara's workers once hand QA is over, marks the gara "apps torn down" in its archive,
 * then adds the main Sprite's gare to the local backup. It never touches the main Sprite or
 * anything else in the archive, and it runs only when asked.
 */
export async function teardown(
  fleet: Fleet,
  name: string,
  options: { backupDir: string; force?: boolean },
): Promise<string[]> {
  const archive = await readArchive(fleet, name);
  if (running(archive) && options.force !== true) {
    throw new Error(
      `${name} is still running: its workers are being driven. Wait for it, or pass --force`,
    );
  }
  const destroyed: string[] = [];
  for (const { sprite: worker } of cantieri(archive.gara)) {
    if (worker === MAIN_SPRITE || !(await fleet.exists(worker))) continue;
    await fleet.destroy(worker);
    destroyed.push(worker);
  }
  await markTornDown(fleet, archive);
  await backUpGare(fleet, options.backupDir);
  return destroyed;
}

/**
 * Marks every gara torn down, adds them all to the local backup, then destroys every `collaudo-`
 * Sprite, the main one last. A failed backup destroys nothing.
 */
export async function teardownAll(
  fleet: Fleet,
  options: { backupDir: string; force?: boolean },
): Promise<string[]> {
  if (await fleet.exists(MAIN_SPRITE)) {
    const archives = await Promise.all(
      (await gareOnMain(fleet)).map((name) => readArchive(fleet, name)),
    );
    const live = archives.filter((archive) => running(archive));
    if (live.length > 0 && options.force !== true) {
      throw new Error(
        `${live.map((a) => a.gara.name).join(", ")} still running: wait for it, or pass --force`,
      );
    }
    for (const archive of archives) await markTornDown(fleet, archive);
    await backUpGare(fleet, options.backupDir);
  }
  const sprites = (await fleet.list()).toSorted(
    (a, b) => Number(a === MAIN_SPRITE) - Number(b === MAIN_SPRITE),
  );
  for (const sprite of sprites) await fleet.destroy(sprite);
  return sprites;
}

const running = ({ ended, state }: Archive): boolean =>
  !ended && state.error === null;

async function markTornDown(
  fleet: Fleet,
  { dir, meta }: Archive,
): Promise<void> {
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
}
