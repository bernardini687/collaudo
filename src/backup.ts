import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { listGare } from "./archive.ts";
import type { Fleet } from "./fleet.ts";
import { archiveDirOf, MAIN_SPRITE } from "./gara.ts";

/**
 * Adds the main Sprite's gare to the local backup folder. The backup is incremental: a gara on the
 * main Sprite is copied over its earlier copy, and a gara only in the backup stays.
 */
export async function backUpGare(
  fleet: Fleet,
  backupDir: string,
): Promise<void> {
  await fleet.pull(MAIN_SPRITE, "gare", backupDir);
}

async function backedUp(backupDir: string): Promise<string[]> {
  if (!existsSync(backupDir)) return [];
  const entries = await readdir(backupDir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

/** Puts every backed-up gara the main Sprite lacks back on it; a gara already there is left alone. */
export async function restoreMissingGare(
  fleet: Fleet,
  backupDir: string,
): Promise<void> {
  const local = await backedUp(backupDir);
  if (local.length === 0) return;
  const present = new Set(await listGare(fleet));
  await Promise.all(
    local
      .filter((name) => !present.has(name))
      .map((name) =>
        fleet.push(MAIN_SPRITE, join(backupDir, name), archiveDirOf(name)),
      ),
  );
}
