import type { Clock } from "./collaudo.ts";
import { type Fleet, runHeadless } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";
import { closedWindows, type PhaseRecord } from "./runner.ts";
import { type Reading, summarise, type Window } from "./stream.ts";

const WINDOW_MS = 5 * 3_600_000;

/** A reset further off than a five-hour window can be is the week's, not the gate's. */
export const MAX_WAIT_MS = WINDOW_MS + 5 * 60_000;

/** Waking right on the reset instant risks a clock that runs a little early. */
const RESET_MARGIN_MS = 60_000;

/** What the routine waits for, and until when. */
export interface Wait {
  reason: string;
  until: string;
}

const PROBE_MODEL = "claude-haiku-5-5";
const PROBE_MS = 5 * 60_000;

/** A tiny Haiku session on the main Sprite, whose rate-limit events give the first reading. */
export async function probe(fleet: Fleet): Promise<Reading> {
  const run = await runHeadless(fleet, MAIN_SPRITE, {
    configDir: "probe-config",
    prompt: { text: "Reply with the word ok." },
    model: PROBE_MODEL,
    timeoutMs: PROBE_MS,
  });
  return summarise(run.stdout).readings;
}

const windowOf = (
  utilization: number | null,
  resetsAt: string | undefined,
): Window | undefined =>
  utilization === null
    ? undefined
    : {
        utilization,
        ...(resetsAt === undefined ? {} : { resets_at: resetsAt }),
      };

/** What a phase record says the seat's windows were when the phase ended. */
export function readingOf(record: PhaseRecord): Reading {
  const five = windowOf(record.five_hour.last, record.resets?.five_hour);
  const seven = windowOf(record.seven_day_last, record.resets?.seven_day);
  return {
    ...(five === undefined ? {} : { five_hour: five }),
    ...(seven === undefined ? {} : { seven_day: seven }),
  };
}

/** What the shared checker's reviewer needs of the seat. */
export interface Gate {
  /** Waits out a closed five-hour gate. The weekly ceiling doesn't bind it. */
  openFiveHour(): Promise<void>;
  observe(reading: Reading): void;
}

/**
 * The shared Claude seat as Mr. Collaudo sees it: the latest five-hour and seven-day readings,
 * and the waiting, on the injected clock, that the gate and the ceiling ask for.
 */
export class Pacer implements Gate {
  reading: Reading = {};
  readonly #clock: Clock;
  readonly #onWait: (wait: Wait | null) => Promise<void>;

  constructor(clock: Clock, onWait: (wait: Wait | null) => Promise<void>) {
    this.#clock = clock;
    this.#onWait = onWait;
  }

  observe(reading: Reading): void {
    Object.assign(this.reading, reading);
  }

  weeklyCeilingReached(): boolean {
    const { seven_day } = this.reading;
    return seven_day !== undefined && closedWindows({ seven_day }).length > 0;
  }

  /** How long until the instant, or a whole window when it isn't known. */
  untilReset(resetAt: string | undefined): number {
    return resetAt === undefined
      ? WINDOW_MS
      : Date.parse(resetAt) - this.#clock.now();
  }

  /** When a wait for the reset would end: past it, with a margin, and not before now. */
  plan(resetAt: string | undefined, reason: string): Wait & { from: string } {
    const from = this.#clock.now();
    const until =
      from + Math.max(0, this.untilReset(resetAt)) + RESET_MARGIN_MS;
    return {
      reason,
      from: new Date(from).toISOString(),
      until: new Date(until).toISOString(),
    };
  }

  /** Sleeps until the wait is over and forgets the five-hour reading, which the reset made stale. */
  async sit(wait: Wait): Promise<void> {
    await this.#onWait({ reason: wait.reason, until: wait.until });
    await this.#clock.sleep(
      Math.max(0, Date.parse(wait.until) - this.#clock.now()),
    );
    await this.#onWait(null);
    delete this.reading.five_hour;
  }

  async openFiveHour(): Promise<void> {
    const five = this.reading.five_hour;
    if (five === undefined || closedWindows({ five_hour: five }).length === 0) {
      return;
    }
    await this.sit(this.plan(five.resets_at, "the five-hour gate is closed"));
  }
}
