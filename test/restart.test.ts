import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePhaseRecords } from "../src/runner.ts";
import { type FakeSession, init, rateLimit, result } from "./harness.ts";
import { type FleetCall, killable } from "./fake-fleet.ts";
import { isObj } from "../src/workflow.ts";
import {
  phaseSessions,
  readJson,
  readState,
  sh,
  useRig,
} from "./routine-rig.ts";

const rig = useRig();

const GRID = { templates: ["tmpl"], workflows: ["a", "b"], workOrders: "2" };

const phase = (n: number): FakeSession => ({
  edits: [{ path: `p${n}.txt`, content: `${n}\n` }],
  sleepMs: 15,
  events: [init(["implement"], "m"), rateLimit(0.1, 0.1), result("done")],
});

/** Enough sessions for every phase and every reviewer of the grid. */
const sessions = Array.from({ length: 16 }, (_, n) => phase(n));

const isCollaudo = (
  v: unknown,
): v is { started: boolean; stories: { state: string }[] } =>
  isObj(v) && typeof v["started"] === "boolean" && Array.isArray(v["stories"]);

/** Everything about a gara's archive that doesn't depend on when it ran. */
const summary = async (archiveDir: string) => {
  const state = await readState(archiveDir);
  const cantieri: Record<string, unknown> = {};
  for (const id of (await readdir(join(archiveDir, "cantieri"))).toSorted()) {
    const dir = join(archiveDir, "cantieri", id);
    const clone = join(await mkdtemp(join(tmpdir(), "restart-")), "repo");
    await sh(tmpdir(), "git", "clone", "-q", join(dir, "repo.bundle"), clone);
    const collaudo = await readJson(join(dir, "collaudo.json"));
    if (!isCollaudo(collaudo)) throw new Error("not a collaudo record");
    cantieri[id] = {
      phases: parsePhaseRecords(
        await readFile(join(dir, "phases.jsonl"), "utf8"),
      ).map((r) => `${r.work_order}:${r.phase}:${r.outcome}`),
      commits: (await sh(clone, "git", "log", "--format=%s")).split("\n"),
      started: collaudo.started,
      stories: collaudo.stories.map((s) => s.state),
    };
  }
  return {
    completed: state.completed,
    stopped: state.stopped,
    recoveries: state.recoveries,
    runOrder: await readJson(join(archiveDir, "run-order.json")),
    cantieri,
  };
};

const nth = (n: number, accepts: (call: FleetCall) => boolean) => {
  let seen = 0;
  return (call: FleetCall) => accepts(call) && ++seen === n;
};

const runs = (call: FleetCall, text: string) =>
  call.op === "exec" && (call.cmd ?? []).join(" ").includes(text);

describe("a routine killed and restarted mid-gara", () => {
  const killPoints: [string, (call: FleetCall) => boolean][] = [
    [
      "while a worker is at work, before it has written its done-marker",
      nth(1, (call) => runs(call, "cat out/done.json")),
    ],
    [
      "between one work order and the next dispatch of a worker",
      nth(
        2,
        (call) =>
          call.op === "push" && call.remote === "collaudo/dispatch.json",
      ),
    ],
    [
      "while collecting a worker that has written its done-marker",
      nth(
        1,
        (call) => call.op === "pull" && call.remote === "out/phases.jsonl",
      ),
    ],
  ];

  test.each(killPoints)(
    "ends in the same archive as an uninterrupted gara, %s",
    async (_, when) => {
      const baseline = await rig.setup("", { ...GRID, sessions });
      await baseline.run();

      const killed = await rig.setup("", { ...GRID, sessions });
      const doomed = killable(killed.fleet, when);
      void killed.run({ fleet: doomed.fleet });
      await doomed.killed;
      await killed.run();

      expect(await summary(killed.archiveDir)).toEqual(
        await summary(baseline.archiveDir),
      );
      expect(await phaseSessions(killed.scriptPath)).toBe(
        await phaseSessions(baseline.scriptPath),
      );
      expect(await phaseSessions(killed.scriptPath)).toBe(8);
      expect(await Bun.file(`${killed.scriptPath}.overlap`).exists()).toBe(
        false,
      );
    },
    120_000,
  );
});

describe("a routine killed and restarted while a wedged worker is being replaced", () => {
  test("replaces the worker without counting the wedge twice, then re-runs the work order", async () => {
    const { run, archiveDir, fleet, clock, scriptPath } = await rig.setup("", {
      archive: true,
    });
    fleet.hang = (ms) => clock.sleep(ms);
    fleet.wedgeWhen("collaudo-gara-1-tmpl-b-1", (cmd) =>
      runs({ op: "exec", name: "", cmd }, "collaudo/runner.js"),
    );
    const doomed = killable(
      fleet,
      nth(1, (call) => call.op === "push" && call.remote === "restore.bundle"),
    );
    void run({ fleet: doomed.fleet });
    await doomed.killed;
    expect((await readState(archiveDir)).restoring).toEqual([
      "gara-1-tmpl-b-1",
    ]);

    await run();

    const state = await readState(archiveDir);
    expect(state.restoring).toEqual([]);
    expect(state.recoveries["gara-1-tmpl-b-1"]).toHaveLength(1);
    expect(state.stopped).toEqual({});
    expect(await phaseSessions(scriptPath)).toBe(2);
  }, 60_000);
});

describe("a routine killed and restarted during a wait for the seat's usage", () => {
  test("sits out the rest of the wait and carries on from the phase that didn't run", async () => {
    const reset = Math.floor(Date.now() / 1000) + 7200;
    const { run, archiveDir, scriptPath, clock } = await rig.setup("", {
      sessions: [
        {
          ...phase(0),
          events: [
            init(["implement"], "m"),
            rateLimit(0.95, 0.4, { five: reset }),
            result("done"),
          ],
        },
        phase(1),
        phase(2),
      ],
    });
    const killed = Promise.withResolvers<void>();
    const doomed = {
      now: () => clock.now(),
      sleep: (ms: number) => {
        if (ms < 3_600_000) return clock.sleep(ms);
        killed.resolve();
        return new Promise<never>(() => {});
      },
    };
    void run({ clock: doomed });
    await killed.promise;
    expect(clock.sleeps.some((ms) => ms > 3_600_000)).toBe(false);

    await run();

    const state = await readState(archiveDir);
    expect(state.waits).toHaveLength(1);
    expect(state.wait).toBeNull();
    const waited = clock.sleeps.find((ms) => ms > 3_600_000) ?? 0;
    expect(waited).toBeGreaterThan(7_000_000);
    expect(
      parsePhaseRecords(
        await readFile(
          join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "phases.jsonl"),
          "utf8",
        ),
      ).map((r) => `${r.phase}:${r.outcome}`),
    ).toEqual(["implement:ok", "simplify:not_run", "simplify:ok"]);
    expect(await phaseSessions(scriptPath)).toBe(2);
  }, 60_000);
});
