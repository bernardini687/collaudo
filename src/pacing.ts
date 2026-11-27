import type { Clock } from "./collaudo.ts";
import { call, type Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";
import { GATE, type PhaseRecord } from "./runner.ts";
import { type Reading, summarise } from "./stream.ts";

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
  await call(fleet, MAIN_SPRITE, "mkdir -p probe-config");
  const run = await fleet.exec(
    MAIN_SPRITE,
    [
      "bash",
      "-c",
      `CLAUDE_CONFIG_DIR="$HOME/probe-config" CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/secrets/claude-token")" ` +
        `claude -p "Reply with the word ok." --output-format stream-json --verbose --model ${PROBE_MODEL}`,
    ],
    { timeoutMs: PROBE_MS },
  );
  return summarise(run.stdout).readings;
}

/** What a phase record says the seat's windows were when the phase ended. */
export function readingOf(record: PhaseRecord): Reading {
  const reading: Reading = {};
  const five = record.five_hour.last;
  if (five !== null) {
    reading.five_hour = {
      utilization: five,
      ...(record.resets?.five_hour === undefined
        ? {}
        : { resets_at: record.resets.five_hour }),
    };
  }
  const seven = record.seven_day_last;
  if (seven !== null) {
    reading.seven_day = {
      utilization: seven,
      ...(record.resets?.seven_day === undefined
        ? {}
        : { resets_at: record.resets.seven_day }),
    };
  }
  return reading;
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
    return (this.reading.seven_day?.utilization ?? 0) >= GATE;
  }

  /** How long until the instant, or a whole window when it isn't known. */
  untilReset(resetAt: string | undefined): number {
    return resetAt === undefined
      ? WINDOW_MS
      : Date.parse(resetAt) - this.#clock.now();
  }

  /** Sleeps past the reset and forgets the five-hour reading, which the reset made stale. */
  async waitForReset(
    resetAt: string | undefined,
    reason: string,
  ): Promise<{ from: string; until: string }> {
    const from = this.#clock.now();
    const until =
      from + Math.max(0, this.untilReset(resetAt)) + RESET_MARGIN_MS;
    const wait = { reason, until: new Date(until).toISOString() };
    await this.#onWait(wait);
    await this.#clock.sleep(until - from);
    await this.#onWait(null);
    delete this.reading.five_hour;
    return { from: new Date(from).toISOString(), until: wait.until };
  }

  async openFiveHour(): Promise<void> {
    const five = this.reading.five_hour;
    if (five === undefined || five.utilization < GATE) return;
    await this.waitForReset(five.resets_at, "the five-hour gate is closed");
  }
}
