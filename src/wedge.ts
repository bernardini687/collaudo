import type { Clock } from "./collaudo.ts";
import { Unanswered } from "./fleet.ts";

/** A worker is wedged when its done-marker is this much later than its phases may take. */
export const WEDGE_GRACE_MS = 15 * 60_000;

/** A worker is wedged when it has answered nothing for this long. */
export const SILENCE_MS = 10 * 60_000;

/** Why a worker was taken for wedged. */
export type WedgeReason = "late" | "silent";

export class Wedged extends Error {
  readonly reason: WedgeReason;
  /** What made the worker wedged, in words that go into the archive. */
  readonly description: string;
  constructor(sprite: string, reason: WedgeReason) {
    const description =
      reason === "late"
        ? "its done-marker was late"
        : `it answered nothing for ${SILENCE_MS / 60_000} minutes`;
    super(`${sprite} is wedged: ${description}`);
    this.reason = reason;
    this.description = description;
  }
}

/** Runs a call to a worker, turning a failure to reach it into `Unanswered`. */
export async function reach<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof Unanswered) throw error;
    throw new Unanswered(
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Asks a worker until `ask` has something: a result other than null. A call that gets no
 * answer is tried again after `pollMs`, until the worker has been silent for SILENCE_MS or the
 * deadline, if there is one, has passed; either way it is wedged. Any other error is not about the
 * worker answering, and goes straight up.
 */
export async function until<T>(
  sprite: string,
  clock: Clock,
  pollMs: number,
  deadline: number | undefined,
  ask: () => Promise<T | null>,
): Promise<T> {
  let lastAnswer = clock.now();
  for (;;) {
    try {
      const answer = await ask();
      lastAnswer = clock.now();
      if (answer !== null) return answer;
    } catch (error) {
      if (!(error instanceof Unanswered)) throw error;
    }
    const now = clock.now();
    if (now - lastAnswer > SILENCE_MS) throw new Wedged(sprite, "silent");
    if (deadline !== undefined && now > deadline) {
      throw new Wedged(sprite, "late");
    }
    await clock.sleep(pollMs);
  }
}

/** Makes a call to a worker until it gets through; like `until`, a worker that stays silent is wedged. */
export async function retry(
  sprite: string,
  clock: Clock,
  pollMs: number,
  call: () => Promise<unknown>,
): Promise<void> {
  await until(sprite, clock, pollMs, undefined, async () => {
    await call();
    return true;
  });
}
