import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listGare, parseObject, readArchive } from "./archive.ts";
import { backUpGare } from "./backup.ts";
import type { Fleet } from "./fleet.ts";
import { cantieri, MAIN_SPRITE } from "./gara.ts";
import { writeJson } from "./json-file.ts";
import { runningGare } from "./routine-service.ts";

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
  const { dir, gara, meta } = await readArchive(fleet, name);
  await refuseRunning(fleet, options.force, name);
  const live = new Set(await fleet.list());
  const destroyed = cantieri(gara)
    .map(({ sprite }) => sprite)
    .filter((worker) => worker !== MAIN_SPRITE && live.has(worker));
  await Promise.all(destroyed.map((worker) => fleet.destroy(worker)));
  const local = await mkdtemp(join(tmpdir(), "collaudo-teardown-"));
  try {
    const file = join(local, "gara.json");
    await writeTornDown(file, meta);
    await fleet.push(MAIN_SPRITE, file, `${dir}/gara.json`);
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
  const sprites = await fleet.list();
  if (sprites.includes(MAIN_SPRITE)) {
    await refuseRunning(fleet, options.force);
    const gare = await listGare(fleet);
    await backUpGare(fleet, options.backupDir);
    await Promise.all(
      gare.map(async (name) => {
        const file = join(options.backupDir, name, "gara.json");
        const text = await Bun.file(file)
          .text()
          .catch(() => null);
        await writeTornDown(file, parseObject(text));
      }),
    );
  }
  await Promise.all(
    sprites
      .filter((sprite) => sprite !== MAIN_SPRITE)
      .map((worker) => fleet.destroy(worker)),
  );
  if (sprites.includes(MAIN_SPRITE)) await fleet.destroy(MAIN_SPRITE);
  return sprites;
}

/** Refuses while the routine drives the gara named, or any gara when none is named. */
async function refuseRunning(
  fleet: Fleet,
  force: boolean | undefined,
  name?: string,
): Promise<void> {
  if (force === true) return;
  const running = (await runningGare(fleet)).filter(
    (gara) => name === undefined || gara === name,
  );
  if (running.length === 0) return;
  throw new Error(
    `${running.join(", ")} still running: its workers are being driven. Wait for it, or pass --force`,
  );
}

const writeTornDown = (file: string, meta: Record<string, unknown>) =>
  writeJson(file, { ...meta, torn_down: true });
