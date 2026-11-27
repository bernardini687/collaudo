import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseState } from "../src/routine.ts";
import { parsePhaseRecords } from "../src/runner.ts";
import { isObj, isStrList } from "../src/workflow.ts";
import { verdict } from "../src/verdict.ts";
import {
  type FakeSession,
  init,
  rateLimit,
  rejected,
  result,
} from "./harness.ts";
import { readJson, useRig } from "./routine-rig.ts";

const rig = useRig();

const GRID = { templates: ["bun", "bare"], workflows: ["a", "b"] };

/** A phase that edits a file and reports the seat's utilisation afterwards. */
const phase = (
  n: number,
  five = 0.1,
  seven = 0.1,
  resets: { five?: number; seven?: number } = {},
): FakeSession => ({
  edits: [{ path: `p${n}.txt`, content: `${n}\n` }],
  sleepMs: 15,
  events: [
    init(["implement"], "m"),
    rateLimit(five, seven, resets),
    result("done"),
  ],
});

const phases = (count: number): FakeSession[] =>
  Array.from({ length: count }, (_, n) => phase(n));

/** Each finished work order as `cantiere:work-order-number`, in the order they finished. */
const completed = async (archiveDir: string): Promise<string[]> => {
  const state = parseState(
    await readFile(join(archiveDir, "state.json"), "utf8"),
  );
  return state.completed.map(
    (c) =>
      `${c.cantiere.replace("gara-1-", "")}:${Number(/\/(\d+)-/u.exec(c.work_order)?.[1])}`,
  );
};

describe("the order of a full grid", () => {
  test("goes round-robin by work order, one place further along each round, one phase at a time", async () => {
    const { run, archiveDir, scriptPath } = await rig.setup("", {
      ...GRID,
      workOrders: "2",
      sessions: phases(8),
    });
    await run();

    expect(await completed(archiveDir)).toEqual([
      "bun-b-1:1",
      "bare-a-1:1",
      "bare-b-1:1",
      "bun-a-1:1",
      "bare-a-1:2",
      "bare-b-1:2",
      "bun-a-1:2",
      "bun-b-1:2",
    ]);
    expect(await Bun.file(`${scriptPath}.overlap`).exists()).toBe(false);
  }, 60_000);
});

const inSeconds = (seconds: number): number =>
  Math.floor(Date.now() / 1000) + seconds;

/** A session whose rate-limit event is a rejection: the usage limit, hit midway. */
const limited = (resetsAt: number): FakeSession => ({
  edits: [{ path: "lost.txt", content: "rolled back\n" }],
  events: [
    init(["implement"], "m"),
    rejected(resetsAt),
    result("You've hit your limit", { is_error: true, subtype: "error" }),
  ],
});

interface Call {
  probe: boolean;
  cwd: string;
  args: string[];
}

const toCall = (line: string): Call => {
  const parsed: unknown = JSON.parse(line);
  if (
    !isObj(parsed) ||
    typeof parsed["probe"] !== "boolean" ||
    typeof parsed["cwd"] !== "string" ||
    !isStrList(parsed["args"])
  ) {
    throw new TypeError(`not a recorded call: ${line}`);
  }
  return { probe: parsed["probe"], cwd: parsed["cwd"], args: parsed["args"] };
};

const readCalls = async (scriptPath: string): Promise<Call[]> =>
  (await readFile(`${scriptPath}.calls`, "utf8"))
    .trim()
    .split("\n")
    .map((line) => toCall(line));

/** The sessions that took a phase, as opposed to the probe and the reviewer. */
const phaseCalls = async (scriptPath: string): Promise<Call[]> =>
  (await readCalls(scriptPath)).filter((c) => c.cwd.endsWith("/cantiere"));

/** Each phase record of a cantiere as `phase:outcome`. */
const outcomes = async (archiveDir: string, id: string): Promise<string[]> =>
  parsePhaseRecords(
    await readFile(join(archiveDir, "cantieri", id, "phases.jsonl"), "utf8"),
  ).map((record) => `${record.phase}:${record.outcome}`);

describe("the usage probe", () => {
  test("takes the first reading on the main Sprite, and every dispatch carries the latest one", async () => {
    const { run, archiveDir, scriptPath } = await rig.setup("", {
      workOrders: "2",
      probe: {
        events: [
          init([], "haiku"),
          rateLimit(0.2, 0.3, { five: inSeconds(3600) }),
          result("ok"),
        ],
      },
      sessions: [
        phase(0, 0.3, 0.4),
        phase(1, 0.35, 0.45),
        phase(2, 0.4, 0.5),
        phase(3, 0.5, 0.6),
      ],
    });
    const dispatchFile = join(
      archiveDir,
      "cantieri",
      "gara-1-tmpl-b-1",
      "dispatch.json",
    );
    let first: unknown;
    const spy = setInterval(() => {
      void Bun.file(dispatchFile)
        .json()
        .then((d: unknown) => (first ??= d))
        .catch(() => {});
    }, 5);
    await run();
    clearInterval(spy);

    const calls = await readCalls(scriptPath);
    expect(calls[0]?.probe).toBe(true);
    expect(calls[0]?.args).toContain("claude-haiku-5-5");
    expect(first).toMatchObject({
      utilisation: { five_hour: { utilization: 0.2 } },
    });
    expect(await readJson(dispatchFile)).toMatchObject({
      utilisation: {
        five_hour: { utilization: 0.35 },
        seven_day: { utilization: 0.45 },
      },
    });
  }, 60_000);
});

describe("pacing the shared seat", () => {
  test("waits out a closed gate while the worker sleeps, then dispatches from the phase that didn't run", async () => {
    const reset = inSeconds(7200);
    const { run, archiveDir, scriptPath, clock } = await rig.setup("", {
      sessions: [phase(0, 0.95, 0.4, { five: reset }), phase(1), phase(2)],
    });
    let busyDuringWait: boolean | undefined;
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      if (ms > 3_600_000) {
        busyDuringWait = await Bun.file(`${scriptPath}.active`).exists();
      }
      await sleep(ms);
    };
    await run();

    expect(await outcomes(archiveDir, "gara-1-tmpl-b-1")).toEqual([
      "implement:ok",
      "simplify:not_run",
      "simplify:ok",
    ]);
    expect((await phaseCalls(scriptPath)).length).toBe(2);
    const waited = clock.sleeps.find((ms) => ms > 3_600_000) ?? 0;
    expect(waited).toBeGreaterThan(7_200_000);
    expect(waited).toBeLessThanOrEqual(7_260_000);
    expect(busyDuringWait).toBe(false);
    expect(
      parseState(await readFile(join(archiveDir, "state.json"), "utf8")).waits,
    ).toMatchObject([{ reason: "paused_for_headroom" }]);
  }, 60_000);

  test("re-runs a phase that hit the usage limit once, after the reset, rolled back and recorded", async () => {
    const { run, archiveDir, scriptPath, clock, fleet } = await rig.setup("", {
      sessions: [limited(inSeconds(3600)), phase(1), phase(2)],
    });
    await run();

    expect(await outcomes(archiveDir, "gara-1-tmpl-b-1")).toEqual([
      "implement:usage_limit",
      "implement:ok",
      "simplify:ok",
    ]);
    expect(
      await Bun.file(
        join(fleet.home("collaudo-gara-1-tmpl-b-1"), "cantiere", "lost.txt"),
      ).exists(),
    ).toBe(false);
    expect(clock.sleeps.some((ms) => ms > 3_600_000)).toBe(true);
    expect(
      parseState(await readFile(join(archiveDir, "state.json"), "utf8")).waits,
    ).toMatchObject([{ reason: "usage_limit" }]);
    expect((await phaseCalls(scriptPath)).length).toBe(3);
    // A stale done-marker must never answer the re-dispatch of the same phase.
    expect(
      await readJson(
        join(
          fleet.home("collaudo-gara-1-tmpl-b-1"),
          "collaudo",
          "dispatch.json",
        ),
      ),
    ).toMatchObject({ id: expect.stringMatching(/:0:1$/u) as unknown });
  }, 60_000);

  test("gives up on a phase that hits the limit again, leaving the cantiere stopped and its other phases not run", async () => {
    const { run, archiveDir, scriptPath } = await rig.setup("", {
      archive: true,
      sessions: [limited(inSeconds(3600)), limited(inSeconds(7200))],
    });
    await run();

    expect(await outcomes(archiveDir, "gara-1-tmpl-b-1")).toEqual([
      "implement:usage_limit",
      "implement:usage_limit",
      "simplify:not_run",
    ]);
    expect((await phaseCalls(scriptPath)).length).toBe(2);
    expect(await readJson(join(archiveDir, "gara.json"))).toMatchObject({
      stopped: { "gara-1-tmpl-b-1": "usage_limit" },
    });
    expect((await verdict(archiveDir)).certificates[0]?.verdict.kind).toBe(
      "stopped",
    );
  }, 60_000);

  test("stops a cantiere whose reset is more than about five hours away, without waiting", async () => {
    const { run, archiveDir } = await rig.setup("", {
      sessions: [phase(0, 0.95, 0.4, { five: inSeconds(8 * 3600) })],
    });
    await run();

    expect(await outcomes(archiveDir, "gara-1-tmpl-b-1")).toEqual([
      "implement:ok",
      "simplify:not_run",
    ]);
    const state = parseState(
      await readFile(join(archiveDir, "state.json"), "utf8"),
    );
    expect(state.waits).toEqual([]);
    expect(state.stopped).toEqual({ "gara-1-tmpl-b-1": "usage_limit" });
  }, 60_000);
});

describe("the weekly ceiling", () => {
  test("starts nothing new, ends every cantiere stopped by usage limit within one work order of the others, and still judges them all", async () => {
    const { run, archiveDir, scriptPath } = await rig.setup("", {
      ...GRID,
      workOrders: "3",
      archive: true,
      sessions: [...phases(9), phase(9, 0.3, 0.92)],
    });
    await run();

    expect(await completed(archiveDir)).toEqual([
      "bun-b-1:1",
      "bare-a-1:1",
      "bare-b-1:1",
      "bun-a-1:1",
      "bare-a-1:2",
    ]);
    expect((await phaseCalls(scriptPath)).length).toBe(10);
    const ids = ["bun-a", "bun-b", "bare-a", "bare-b"].map(
      (c) => `gara-1-${c}-1`,
    );
    expect(await readJson(join(archiveDir, "gara.json"))).toMatchObject({
      stopped: Object.fromEntries(ids.map((id) => [id, "usage_limit"])),
    });
    for (const id of ids) {
      expect(
        await Bun.file(
          join(archiveDir, "cantieri", id, "collaudo.json"),
        ).exists(),
      ).toBe(true);
    }
    expect(await outcomes(archiveDir, "gara-1-bun-a-1")).toEqual([
      "implement:ok",
      "simplify:ok",
      "implement:not_run",
      "simplify:not_run",
      "implement:not_run",
      "simplify:not_run",
    ]);
    expect(await outcomes(archiveDir, "gara-1-bare-a-1")).toEqual([
      "implement:ok",
      "simplify:ok",
      "implement:ok",
      "simplify:ok",
      "implement:not_run",
      "simplify:not_run",
    ]);
    const certificates = (await verdict(archiveDir)).certificates;
    expect(certificates.map((c) => c.verdict.kind)).toEqual([
      "stopped",
      "stopped",
      "stopped",
      "stopped",
    ]);
  }, 120_000);

  test("doesn't bind the reviewer, which still waits out a closed five-hour gate", async () => {
    const { run, scriptPath, clock } = await rig.setup("", {
      sessions: [
        phase(0),
        phase(1, 0.95, 0.95, {
          five: inSeconds(7200),
          seven: inSeconds(86_400 * 5),
        }),
        phase(2),
      ],
    });
    const reviewsBeforeWait: number[] = [];
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      if (ms > 3_600_000) {
        reviewsBeforeWait.push(
          (await readCalls(scriptPath)).filter((c) => c.cwd.endsWith("/review"))
            .length,
        );
      }
      await sleep(ms);
    };
    await run();

    expect(reviewsBeforeWait).toEqual([0]);
    const calls = await readCalls(scriptPath);
    expect(calls.filter((c) => c.cwd.endsWith("/review"))).toHaveLength(1);
  }, 60_000);
});
