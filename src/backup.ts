import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { call, type Fleet } from "./fleet.ts";
import { archiveDirOf, MAIN_SPRITE } from "./gara.ts";

const GARE = "gare";

/**
 * Adds the main Sprite's gare to the local backup folder. The backup is incremental: a gara on the
 * main Sprite replaces its copy, and a gara only in the backup stays.
 */
export async function backUpGare(
  fleet: Fleet,
  backupDir: string,
): Promise<void> {
  await fleet.pull(MAIN_SPRITE, GARE, backupDir);
}

/** The name of every gara on the main Sprite. */
export async function gareOnMain(fleet: Fleet): Promise<string[]> {
  const out = await call(
    fleet,
    MAIN_SPRITE,
    `mkdir -p ${GARE} && ls -1 ${GARE}`,
  );
  return out.split("\n").filter((name) => name !== "");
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
): Promise<string[]> {
  const local = await backedUp(backupDir);
  if (local.length === 0) return [];
  const present = new Set(await gareOnMain(fleet));
  const missing = local.filter((name) => !present.has(name));
  for (const name of missing) {
    await fleet.push(MAIN_SPRITE, join(backupDir, name), archiveDirOf(name));
  }
  return missing;
}
