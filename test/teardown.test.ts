import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_SPRITE } from "../src/gara.ts";
import { teardown } from "../src/teardown.ts";
import { FakeFleet } from "./fake-fleet.ts";
import { rejection } from "./harness.ts";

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
let fleet = new FakeFleet("/nonexistent");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "teardown-"));
  fleet = new FakeFleet(join(dir, "fleet"));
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
    await teardown(fleet, "gara-1");
    expect(fleet.names().toSorted()).toEqual([
      MAIN_SPRITE,
      "collaudo-other-gara-tmpl-b-1",
    ]);
  });

  test("marks the gara's apps torn down, and leaves the archive otherwise as it was", async () => {
    await teardown(fleet, "gara-1");
    expect(JSON.parse(await archive("gara.json"))).toEqual({
      ...META,
      torn_down: true,
    });
    expect(await archive("gara.yaml")).toBe(CONFIG);
    expect(await archive("cantieri/repo.bundle")).toBe("bundle");
  });

  test("can be run again after a worker is already gone", async () => {
    await fleet.destroy(WORKERS[0] ?? "");
    await teardown(fleet, "gara-1");
    expect(fleet.names()).not.toContain(WORKERS[1]);
    expect(JSON.parse(await archive("gara.json"))).toMatchObject({
      torn_down: true,
    });
  });

  test("refuses a gara still running, unless forced", async () => {
    await fleet.push(
      MAIN_SPRITE,
      await seedMeta({ torn_down: false, ended_at: null }),
      "gare/gara-1/gara.json",
    );
    const error = await rejection(teardown(fleet, "gara-1"));
    expect(String(error)).toMatch(/still running/u);
    expect(fleet.names()).toHaveLength(4);
    await teardown(fleet, "gara-1", { force: true });
    expect(fleet.names()).toHaveLength(2);
  });

  test("refuses a gara the main Sprite doesn't know, destroying nothing", async () => {
    const error = await teardown(fleet, "gara-9").then(
      () => "",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(error).toMatch(/gara-9/u);
    expect(fleet.names()).toHaveLength(4);
  });
});
