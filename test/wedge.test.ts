import { describe, expect, test } from "bun:test";
import { SILENCE_MS, until, Wedged, type WedgeReason } from "../src/wedge.ts";
import { Unanswered } from "../src/fleet.ts";
import { rejection } from "./harness.ts";

const MINUTE = 60_000;

/** Time that moves only when something sleeps. */
const clock = () => {
  let now = 0;
  return {
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
};

const reasonOf = async (attempt: Promise<unknown>): Promise<WedgeReason> => {
  const error = await rejection(attempt);
  if (!(error instanceof Wedged)) throw new TypeError("it was not wedged");
  return error.reason;
};

describe("waiting on a worker", () => {
  test("returns what the worker answers, whenever it comes", async () => {
    const c = clock();
    let asked = 0;
    const answer = await until("s", c, MINUTE, undefined, () =>
      Promise.resolve(++asked === 4 ? "done" : null),
    );
    expect(answer).toBe("done");
  });

  test("is wedged when the answer is late, though the worker answers every time", async () => {
    const c = clock();
    const reason = await reasonOf(
      until("s", c, MINUTE, 30 * MINUTE, () => Promise.resolve(null)),
    );
    expect(reason).toBe("late");
    expect(c.now()).toBe(31 * MINUTE);
  });

  test("is wedged when the worker has answered nothing for ten minutes, however far off the deadline", async () => {
    const c = clock();
    const reason = await reasonOf(
      until("s", c, MINUTE, 600 * MINUTE, () =>
        Promise.reject(new Unanswered("timed out")),
      ),
    );
    expect(reason).toBe("silent");
    expect(c.now()).toBe(SILENCE_MS + MINUTE);
  });

  test("counts the silence from the last answer", async () => {
    const c = clock();
    let asked = 0;
    const reason = await reasonOf(
      until("s", c, MINUTE, undefined, () => {
        asked += 1;
        return asked <= 5
          ? Promise.resolve(null)
          : Promise.reject(new Unanswered("timed out"));
      }),
    );
    expect(reason).toBe("silent");
    expect(c.now()).toBe(4 * MINUTE + SILENCE_MS + MINUTE);
  });

  test("lets an error that is not about answering go straight up", async () => {
    const error = await rejection(
      until("s", clock(), MINUTE, undefined, () =>
        Promise.reject(new Error("exit 2")),
      ),
    );
    expect(error).toEqual(new Error("exit 2"));
  });
});
