import type { Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";

const PREFIX = "routine-";

/**
 * The main Sprite's Service that drives a gara. It is named after the gara, so the Sprite itself
 * says which gara is running, and the routine stops it once the gara ends or fails.
 */
export const routineServiceOf = (gara: string): string => `${PREFIX}${gara}`;

const routinesOn = async (fleet: Fleet) =>
  (await fleet.services(MAIN_SPRITE)).filter((service) =>
    service.name.startsWith(PREFIX),
  );

const garaOf = (service: { name: string }): string =>
  service.name.slice(PREFIX.length);

/** The gare whose routine is up on the main Sprite, which must exist. */
export async function runningGare(fleet: Fleet): Promise<string[]> {
  return (await routinesOn(fleet)).filter((s) => s.up).map((s) => garaOf(s));
}

/**
 * Deletes every finished routine Service on the main Sprite, so the next gara's routine is the only
 * one there. While a routine is up it deletes nothing, and returns that routine's gara.
 */
export async function clearRoutines(fleet: Fleet): Promise<string | undefined> {
  const routines = await routinesOn(fleet);
  const running = routines.find((s) => s.up);
  if (running !== undefined) return garaOf(running);
  await Promise.all(
    routines.map((s) => fleet.removeService(MAIN_SPRITE, s.name)),
  );
  return undefined;
}
