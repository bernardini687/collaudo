import type { Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";

const PREFIX = "routine-";

/**
 * The main Sprite's Service that drives a gara. It is named after the gara, so the Sprite itself
 * says which gara is running, and the routine stops it once the gara ends or fails.
 */
export const routineServiceOf = (gara: string): string => `${PREFIX}${gara}`;

/** The gare whose routine is up on the main Sprite, which must exist. Launch never starts a second one. */
export async function runningGare(fleet: Fleet): Promise<string[]> {
  return (await fleet.services(MAIN_SPRITE))
    .filter((service) => service.up && service.name.startsWith(PREFIX))
    .map((service) => service.name.slice(PREFIX.length));
}
