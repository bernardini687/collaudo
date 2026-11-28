import type { Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";

const PREFIX = "routine-";

/**
 * The main Sprite's Service that drives a gara. It is named after the gara, so the Sprite itself
 * says which gara is running, and the routine stops it once the gara ends or fails.
 */
export const routineServiceOf = (gara: string): string => `${PREFIX}${gara}`;

/** The gara whose routine is up on the main Sprite, or null. Launch never starts a second one. */
export async function runningGara(fleet: Fleet): Promise<string | null> {
  if (!(await fleet.exists(MAIN_SPRITE))) return null;
  const routine = (await fleet.services(MAIN_SPRITE)).find(
    (service) => service.up && service.name.startsWith(PREFIX),
  );
  return routine === undefined ? null : routine.name.slice(PREFIX.length);
}
