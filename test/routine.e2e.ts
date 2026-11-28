import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OUTSIDE_CHECKS } from "../src/suite/tests.ts";
import type { FakeFleet } from "./fake-fleet.ts";
import { init, rateLimit, result } from "./harness.ts";
import {
  type CollaudoRecord,
  SCAFFOLD,
  SPRITE,
  record,
  sh,
  useRig,
} from "./routine-rig.ts";

const rig = useRig();

const REACH = OUTSIDE_CHECKS.reach.name;
const REFERENCE = join(import.meta.dir, "..", "reference");
const SLOW_SERVE =
  '#!/bin/sh\nsleep 2\ncd "$(dirname "$0")" && exec bun server.ts\n';

const reach = (collaudo: CollaudoRecord) =>
  collaudo.results.find((r) => r.name === REACH);

/** Makes the Sprite's URL stall on its first `stalls` fetches once the suite has run. */
function stallAfterSuite(fleet: FakeFleet, stalls: number): void {
  let suiteRan = false;
  let stalled = 0;
  const exec = fleet.exec.bind(fleet);
  const fetchUrl = fleet.fetchUrl.bind(fleet);
  fleet.exec = (name, cmd, options) => {
    if (cmd.join(" ").includes("suite.js")) suiteRan = true;
    return exec(name, cmd, options);
  };
  fleet.fetchUrl = (name, path, options) => {
    if (suiteRan && stalled < stalls) {
      stalled += 1;
      return Promise.reject(new Error("The operation timed out."));
    }
    return fetchUrl(name, path, options);
  };
}

describe("the collaudo of a finished cantiere", () => {
  test("judges a started app 40/40, then drops the token and opens the URL", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD, {
      app: "reference",
      workOrders: "all",
    });
    await run();
    const collaudo = await record(archiveDir);
    expect(collaudo.started).toBe(true);
    expect(collaudo.start_ms).toBeGreaterThanOrEqual(0);
    expect(collaudo.stories).toHaveLength(40);
    expect(collaudo.stories.filter((s) => s.state !== "accepted")).toEqual([]);
    expect(collaudo.results.length).toBeGreaterThanOrEqual(40);
    expect(
      collaudo.results.find((r) => r.name === OUTSIDE_CHECKS.start.name),
    ).toMatchObject({ story: 4, passed: true });
    expect(reach(collaudo)).toMatchObject({ story: 2, passed: true });

    const home = fleet.home(SPRITE);
    expect(await sh(home, "ls", "secrets")).toBe("");
    expect(await sh(home, "ls", "-a")).not.toContain("suite");
    expect(await sh(home, "ls", "collaudo", "out")).not.toContain("suite");
    const visitor = await fetch(fleet.urlOf(SPRITE));
    expect(visitor.status).toBe(200);
  }, 180_000);

  test("shows the stories of unattempted work orders as not attempted, keeping the real result", async () => {
    const { run, archiveDir } = await rig.setup(SCAFFOLD, {
      app: "reference",
      workOrders: "3",
    });
    await run();
    const collaudo = await record(archiveDir);
    const attempted = collaudo.stories.filter(
      (s) => s.state !== "not attempted",
    );
    const skipped = collaudo.stories.filter((s) => s.state === "not attempted");
    expect(attempted.length).toBeGreaterThan(0);
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.filter((s) => s.result !== "accepted")).toEqual([]);
  }, 180_000);

  test("gives the URL three tries for story 2, so a stall of the proxy costs a try", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD, {
      app: "reference",
    });
    stallAfterSuite(fleet, 2);
    await run();
    const collaudo = await record(archiveDir);
    expect(reach(collaudo)).toMatchObject({ story: 2, passed: true });
    expect(collaudo.stories.find((s) => s.story === 2)?.state).toBe("accepted");
  }, 180_000);

  test("fails story 2 when the URL never answers, whatever the suite saw on the worker", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD, {
      app: "reference",
    });
    stallAfterSuite(fleet, 3);
    await run();
    const collaudo = await record(archiveDir);
    expect(reach(collaudo)).toMatchObject({
      story: 2,
      passed: false,
      error: "The operation timed out.",
    });
    expect(collaudo.stories.find((s) => s.story === 2)?.state).toBe(
      "some tests fail",
    );
    expect(collaudo.stories.find((s) => s.story === 1)?.state).toBe("accepted");
  }, 180_000);

  test("times ./serve from its own start on the worker, so the wait before the app answers counts", async () => {
    const events = [
      init(["implement"], "m"),
      rateLimit(0.1, 0.1),
      result("done"),
    ];
    const { run, archiveDir } = await rig.setup(SCAFFOLD, {
      app: "reference",
      sessions: [
        { layDown: REFERENCE, events },
        {
          edits: [{ path: "serve", content: SLOW_SERVE, executable: true }],
          events,
        },
      ],
    });
    await run();
    const collaudo = await record(archiveDir);
    expect(collaudo.started).toBe(true);
    expect(collaudo.start_ms).toBeGreaterThanOrEqual(2000);
    expect(collaudo.start_ms).toBeLessThan(15_000);
  }, 180_000);
});
