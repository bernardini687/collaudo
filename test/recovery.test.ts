import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { verdict } from "../src/verdict.ts";
import {
  outcomes,
  phaseSessions,
  readState,
  sh,
  SPRITE,
  startsRunner,
  useRig,
} from "./routine-rig.ts";

const rig = useRig();

const ID = "gara-1-tmpl-b-1";

describe("a wedged worker", () => {
  test("is replaced by a fresh Sprite restored from the last bundle, and its work order is re-run once", async () => {
    const { run, archiveDir, fleet, clock, scriptPath } = await rig.setup("", {
      archive: true,
    });
    fleet.hang = (ms) => clock.sleep(ms);
    fleet.wedgeWhen(SPRITE, startsRunner);
    await run();

    expect(await outcomes(archiveDir, ID)).toEqual([
      "implement:ok",
      "simplify:ok",
    ]);
    expect(await phaseSessions(scriptPath)).toBe(2);
    expect(fleet.browserInstalls).toEqual([SPRITE, SPRITE]);

    const repo = join(fleet.home(SPRITE), "cantiere");
    expect(await sh(repo, "git", "remote")).toBe("");
    expect(await sh(repo, "git", "rev-list", "--count", "HEAD")).toBe("3");

    const state = await readState(archiveDir);
    expect(state.recoveries[ID]).toHaveLength(1);
    expect(state.recoveries[ID]?.[0]?.work_order).toBe(1);
    expect(state.stopped).toEqual({});

    const [certificate] = (await verdict(archiveDir)).certificates;
    expect(certificate?.cost.incidents).toEqual([
      expect.stringContaining("WO1: "),
    ]);
    expect(certificate?.works.map((w) => w.state)).toEqual(["incident"]);
  }, 60_000);

  test("keeps the work already archived when it wedges on a later work order", async () => {
    const { run, archiveDir, fleet, clock } = await rig.setup("", {
      workOrders: "2",
    });
    fleet.hang = (ms) => clock.sleep(ms);
    fleet.wedgeWhen(SPRITE, (cmd) => startsRunner(cmd, "02-more"));
    await run();

    expect(await outcomes(archiveDir, ID)).toEqual([
      "implement:ok",
      "simplify:ok",
      "implement:ok",
      "simplify:ok",
    ]);
    const repo = join(fleet.home(SPRITE), "cantiere");
    expect(await sh(repo, "ls")).toContain("a.txt");
    expect(await sh(repo, "ls")).toContain("d.txt");
    expect(await sh(repo, "git", "rev-list", "--count", "HEAD")).toBe("5");
  }, 60_000);

  test("stops its cantiere as infrastructure failure on a second wedge, which is still judged", async () => {
    const { run, archiveDir, fleet, clock, scriptPath } = await rig.setup("", {
      workOrders: "2",
      archive: true,
    });
    fleet.hang = (ms) => clock.sleep(ms);
    fleet.wedgeWhen(SPRITE, (cmd) => startsRunner(cmd, "02-more"), 2);
    await run();

    expect(await outcomes(archiveDir, ID)).toEqual([
      "implement:ok",
      "simplify:ok",
      "implement:not_run",
      "simplify:not_run",
    ]);
    expect(await phaseSessions(scriptPath)).toBe(2);
    const state = await readState(archiveDir);
    expect(state.stopped).toEqual({ [ID]: "infrastructure_failure" });
    expect(state.recoveries[ID]).toHaveLength(2);

    const [certificate] = (await verdict(archiveDir)).certificates;
    expect(certificate?.verdict.word).toBe("STOPPED");
    expect(certificate?.cause).toBe("infrastructure failure");
    expect(certificate?.works.map((w) => w.state)).toEqual([
      "clean",
      "not_run",
    ]);
    expect(certificate?.cost.incidents).toEqual([
      expect.stringContaining("WO2: worker wedged ("),
      expect.stringContaining("WO2: worker wedged again ("),
    ]);
    expect(
      await Bun.file(
        join(archiveDir, "cantieri", ID, "collaudo.json"),
      ).exists(),
    ).toBe(true);
  }, 60_000);

  test("during the collaudo is recovered once from the final bundle, and the collaudo given again", async () => {
    const { run, archiveDir, fleet, clock } = await rig.setup("", {
      archive: true,
    });
    fleet.hang = (ms) => clock.sleep(ms);
    fleet.wedgeWhen(SPRITE, (cmd) => cmd.join(" ").includes("collaudo-app"));
    await run();

    expect(await outcomes(archiveDir, ID)).toEqual([
      "implement:ok",
      "simplify:ok",
    ]);
    expect(await sh(join(fleet.home(SPRITE), "cantiere"), "ls")).toContain(
      "b.txt",
    );
    const state = await readState(archiveDir);
    expect(state.recoveries[ID]).toHaveLength(1);
    expect(state.recoveries[ID]?.[0]).toMatchObject({ work_order: null });
    expect(state.stopped).toEqual({});

    const [certificate] = (await verdict(archiveDir)).certificates;
    expect(certificate?.cost.incidents).toEqual([
      expect.stringContaining("Collaudo: worker wedged"),
    ]);
    expect(certificate?.works.map((w) => w.state)).toEqual(["clean"]);
    expect(certificate?.verdict.word).toBe("DID NOT START");
  }, 60_000);
});
