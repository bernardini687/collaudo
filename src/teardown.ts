import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Archive, listGare, readArchive } from "./archive.ts";
import { backUpGare } from "./backup.ts";
import type { Fleet } from "./fleet.ts";
import { cantieri, MAIN_SPRITE } from "./gara.ts";
import { runningGara } from "./routine-service.ts";

interface TeardownOptions {
  /** The local backup the gare are added to. */
  backupDir: string;
  force?: boolean;
}

/**
 * Destroys a gara's workers once hand QA is over, marks the gara "apps torn down" in its archive,
 * then adds the main Sprite's gare to the local backup. It never touches the main Sprite or
 * anything else in the archive, and it runs only when asked.
 */
export async function teardown(
  fleet: Fleet,
  name: string,
  options: TeardownOptions,
): Promise<string[]> {
  const archive = await readArchive(fleet, name);
  await refuseRunning(fleet, options, name);
  const destroyed: string[] = [];
  for (const { sprite: worker } of cantieri(archive.gara)) {
    if (worker === MAIN_SPRITE || !(await fleet.exists(worker))) continue;
    await fleet.destroy(worker);
    destroyed.push(worker);
  }
  const local = await mkdtemp(join(tmpdir(), "collaudo-teardown-"));
  try {
    const file = join(local, "gara.json");
    await writeTornDown(file, archive);
    await fleet.push(MAIN_SPRITE, file, `${archive.dir}/gara.json`);
  } finally {
    await rm(local, { recursive: true, force: true });
  }
  await backUpGare(fleet, options.backupDir);
  return destroyed;
}

/**
 * Adds every gara to the local backup, marked torn down there, then destroys every `collaudo-`
 * Sprite, the main one last. A failed backup destroys nothing and marks nothing.
 */
export async function teardownAll(
  fleet: Fleet,
  options: TeardownOptions,
): Promise<string[]> {
  if (await fleet.exists(MAIN_SPRITE)) {
    const archives = await Promise.all(
      (await listGare(fleet)).map((name) => readArchive(fleet, name)),
    );
    await refuseRunning(fleet, options);
    await backUpGare(fleet, options.backupDir);
    for (const archive of archives) {
      await writeTornDown(
        join(options.backupDir, archive.gara.name, "gara.json"),
        archive,
      );
    }
  }
  const sprites = await fleet.list();
  const workers = sprites.filter((sprite) => sprite !== MAIN_SPRITE);
  for (const worker of workers) await fleet.destroy(worker);
  if (sprites.includes(MAIN_SPRITE)) await fleet.destroy(MAIN_SPRITE);
  return sprites;
}

/** Refuses while the routine drives the gara named, or any gara when none is named. */
async function refuseRunning(
  fleet: Fleet,
  options: TeardownOptions,
  name?: string,
): Promise<void> {
  if (options.force === true) return;
  const running = await runningGara(fleet);
  if (running === null || (name !== undefined && running !== name)) return;
  throw new Error(
    `${running} still running: its workers are being driven. Wait for it, or pass --force`,
  );
}

const writeTornDown = (file: string, { meta }: Archive) =>
  Bun.write(file, `${JSON.stringify({ ...meta, torn_down: true }, null, 2)}\n`);
