import { describe, expect, test } from "bun:test";
import { SCAFFOLD, SPRITE, record, sh, useRig } from "./routine-rig.ts";

const rig = useRig();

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

    const home = fleet.home(SPRITE);
    expect(await sh(home, "ls", "secrets")).toBe("");
    expect(await sh(home, "ls", "-a")).not.toContain("suite");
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
});
