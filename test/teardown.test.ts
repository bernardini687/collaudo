import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_SPRITE } from "../src/gara.ts";
import { routineServiceOf } from "../src/routine-service.ts";
import { teardown, teardownAll } from "../src/teardown.ts";
import { FakeFleet, killable } from "./fake-fleet.ts";
import { failure, rejection } from "./harness.ts";

const CONFIG = `
name: gara-1
blueprint: kanban@v1
templates:
  - { name: tmpl, scaffold: "" }
workflows: [workflows/b.yaml]
repetitions: 2
work_orders: 1
`;
const WORKERS = ["collaudo-gara-1-tmpl-b-1", "collaudo-gara-1-tmpl-b-2"];
const META = {
  torn_down: false,
  ended_at: "2026-11-28T07:00:00Z",
  extra: "kept",
};

let dir = "";
let backupDir = "";
let fleet = new FakeFleet("/nonexistent");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "teardown-"));
  fleet = new FakeFleet(join(dir, "fleet"));
  backupDir = join(dir, "backup");
  await fleet.create(MAIN_SPRITE, [MAIN_SPRITE]);
  const local = join(dir, "seed");
  await mkdir(join(local, "cantieri"), { recursive: true });
  await writeFile(join(local, "gara.yaml"), CONFIG);
  await writeFile(join(local, "gara.json"), JSON.stringify(META));
  await writeFile(join(local, "cantieri", "repo.bundle"), "bundle");
  await fleet.push(MAIN_SPRITE, local, "gare/gara-1");
  for (const worker of WORKERS) await fleet.create(worker, []);
  await fleet.create("collaudo-other-gara-tmpl-b-1", []);
});
afterEach(async () => {
  await fleet.destroyAll();
  await rm(dir, { recursive: true, force: true });
});

const seedMeta = async (meta: unknown): Promise<string> => {
  const file = join(dir, "meta.json");
  await writeFile(file, JSON.stringify(meta));
  return file;
};

const archive = (file: string) =>
  readFile(join(fleet.home(MAIN_SPRITE), "gare", "gara-1", file), "utf8");

describe("collaudo teardown", () => {
  test("destroys the gara's workers and no other Sprite", async () => {
    await teardown(fleet, "gara-1", { backupDir });
    expect(fleet.names().toSorted()).toEqual([
      MAIN_SPRITE,
      "collaudo-other-gara-tmpl-b-1",
    ]);
  });

  test("marks the gara's apps torn down, and leaves the archive otherwise as it was", async () => {
    await teardown(fleet, "gara-1", { backupDir });
    expect(JSON.parse(await archive("gara.json"))).toEqual({
      ...META,
      torn_down: true,
    });
    expect(await archive("gara.yaml")).toBe(CONFIG);
    expect(await archive("cantieri/repo.bundle")).toBe("bundle");
  });

  test("lists the Sprites once, rather than asking after each worker", async () => {
    const ops: string[] = [];
    const counted = killable(fleet, ({ op }) => {
      ops.push(op);
      return false;
    }).fleet;
    await teardown(counted, "gara-1", { backupDir });
    expect(ops.filter((op) => op === "list")).toHaveLength(1);
    expect(ops).not.toContain("exists");
  });

  test("can be run again after a worker is already gone", async () => {
    await fleet.destroy(WORKERS[0] ?? "");
    await teardown(fleet, "gara-1", { backupDir });
    expect(fleet.names()).not.toContain(WORKERS[1]);
    expect(JSON.parse(await archive("gara.json"))).toMatchObject({
      torn_down: true,
    });
  });

  test("refuses a gara whose routine is still up, unless forced", async () => {
    await fleet.upRoutine("gara-1");
    const error = await rejection(teardown(fleet, "gara-1", { backupDir }));
    expect(String(error)).toMatch(/gara-1 still running/u);
    expect(fleet.names()).toHaveLength(4);
    await teardown(fleet, "gara-1", { backupDir, force: true });
    expect(fleet.names()).toHaveLength(2);
  });

  test("tears down an unfinished gara whose routine is down", async () => {
    await fleet.push(
      MAIN_SPRITE,
      await seedMeta({ torn_down: false, ended_at: null }),
      "gare/gara-1/gara.json",
    );
    await fleet.upRoutine("gara-1");
    await fleet.stopService(MAIN_SPRITE, routineServiceOf("gara-1"));
    await fleet.upRoutine("gara-2");
    await teardown(fleet, "gara-1", { backupDir });
    expect(fleet.names()).toHaveLength(2);
  });

  test("adds the main Sprite's gare, torn down, to the backup and keeps what was there", async () => {
    await mkdir(join(backupDir, "gara-0"), { recursive: true });
    await writeFile(join(backupDir, "gara-0", "gara.yaml"), "earlier\n");
    await teardown(fleet, "gara-1", { backupDir });
    const backedUp = (file: string) =>
      readFile(join(backupDir, "gara-1", file), "utf8");
    expect(JSON.parse(await backedUp("gara.json"))).toMatchObject({
      torn_down: true,
    });
    expect(await backedUp("cantieri/repo.bundle")).toBe("bundle");
    expect(await readFile(join(backupDir, "gara-0", "gara.yaml"), "utf8")).toBe(
      "earlier\n",
    );
  });

  test("refuses a gara the main Sprite doesn't know, destroying nothing", async () => {
    expect(await failure(teardown(fleet, "gara-9", { backupDir }))).toMatch(
      /gara-9/u,
    );
    expect(fleet.names()).toHaveLength(4);
  });
});

describe("collaudo teardown --all", () => {
  test("backs up every gara, torn down, then destroys every collaudo- Sprite, the main one included", async () => {
    await teardownAll(fleet, { backupDir });
    expect(fleet.names()).toEqual([]);
    expect(
      JSON.parse(
        await readFile(join(backupDir, "gara-1", "gara.json"), "utf8"),
      ),
    ).toMatchObject({ torn_down: true });
  });

  test("refuses while a gara's routine is up, unless forced, destroying nothing", async () => {
    await fleet.upRoutine("gara-1");
    expect(await failure(teardownAll(fleet, { backupDir }))).toMatch(
      /gara-1 still running/u,
    );
    expect(fleet.names()).toHaveLength(4);
    await teardownAll(fleet, { backupDir, force: true });
    expect(fleet.names()).toEqual([]);
  });

  test("destroys nothing when the backup fails", async () => {
    await writeFile(backupDir, "a file where the backup folder goes");
    await rejection(teardownAll(fleet, { backupDir }));
    expect(fleet.names()).toHaveLength(4);
    expect(JSON.parse(await archive("gara.json"))).toEqual(META);
  });

  test("passes over anything under gare/ that isn't a gara", async () => {
    await fleet.push(MAIN_SPRITE, await seedMeta({}), "gare/stray.json");
    await mkdir(join(fleet.home(MAIN_SPRITE), "gare", "half-restored"));
    await teardownAll(fleet, { backupDir });
    expect(fleet.names()).toEqual([]);
  });
});
