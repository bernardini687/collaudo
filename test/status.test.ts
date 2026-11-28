import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_SPRITE } from "../src/gara.ts";
import { status } from "../src/status.ts";
import { FakeFleet } from "./fake-fleet.ts";
import { failure } from "./harness.ts";

const CONFIG = `
name: gara-1
blueprint: kanban@v1
templates:
  - { name: tmpl, scaffold: "" }
workflows: [workflows/b.yaml]
repetitions: 2
work_orders: 2
`;

const WORKER = (n: number) => `collaudo-gara-1-tmpl-b-${n}`;
const phase = (workOrder: string, name: string, outcome: string) =>
  JSON.stringify({
    work_order: workOrder,
    phase: name,
    outcome,
    flags: {},
    start_commit: "a",
    end_commit: "b",
  });

let dir = "";
let fleet = new FakeFleet("/nonexistent");

/** Seeds the main Sprite's archive of gara-1 with the given files, relative to the archive. */
async function seed(files: Record<string, string>) {
  const local = join(dir, "seed");
  for (const [path, text] of Object.entries({
    "gara.yaml": CONFIG,
    "gara.json": JSON.stringify({ torn_down: false, ended_at: null }),
    "state.json": JSON.stringify({ dispatched: null, completed: [] }),
    ...files,
  })) {
    await mkdir(join(local, path, ".."), { recursive: true });
    await writeFile(join(local, path), text);
  }
  await fleet.push(MAIN_SPRITE, local, "gare/gara-1");
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "status-"));
  fleet = new FakeFleet(join(dir, "fleet"));
  await fleet.create(MAIN_SPRITE, [MAIN_SPRITE]);
});
afterEach(async () => {
  await fleet.destroyAll();
  await rm(dir, { recursive: true, force: true });
});

describe("collaudo status", () => {
  test("shows each cantiere's work orders and phase outcomes", async () => {
    await seed({
      "cantieri/gara-1-tmpl-b-1/phases.jsonl": [
        phase("blueprint/work-orders/01-first.md", "implement", "ok"),
        phase("blueprint/work-orders/01-first.md", "simplify", "timeout"),
      ].join("\n"),
    });
    await fleet.registerService(MAIN_SPRITE, {
      name: "routine-gara-1",
      cmd: "sleep",
      args: ["60"],
    });
    const text = await status(fleet, "gara-1");
    expect(text).toContain("gara-1: running");
    expect(text).toContain("tmpl × b #1");
    expect(text).toMatch(/01-first\.md: implement ok, simplify timeout/u);
    expect(text).toContain("tmpl × b #2");
  });

  test("shows what is in flight and what the routine is waiting for, and why", async () => {
    await seed({
      "state.json": JSON.stringify({
        dispatched: {
          cantiere: "gara-1-tmpl-b-2",
          work_order: "blueprint/work-orders/02-second.md",
          phase: 1,
          id: "d1",
          deadline: "2026-11-28T03:00:00.000Z",
        },
        completed: [],
        wait: {
          reason: "paused for headroom: five-hour window at 93%",
          until: "2026-11-28T02:00:00.000Z",
        },
      }),
    });
    const text = await status(fleet, "gara-1");
    expect(text).toMatch(/02-second\.md from phase 1/u);
    expect(text).toContain(
      "waiting: paused for headroom: five-hour window at 93% (until 2026-11-28T02:00:00.000Z)",
    );
  });

  test("shows the collaudo of a judged cantiere, and a cantiere whose app did not start", async () => {
    await seed({
      "cantieri/gara-1-tmpl-b-1/collaudo.json": JSON.stringify({
        started: true,
        start_ms: 812,
      }),
      "cantieri/gara-1-tmpl-b-2/collaudo.json": JSON.stringify({
        started: false,
        start_ms: null,
        last_line: "serve: cannot start",
      }),
    });
    const text = await status(fleet, "gara-1");
    expect(text).toContain("collaudo: app started in 812 ms");
    expect(text).toContain("collaudo: did not start (serve: cannot start)");
  });

  test("says when the routine stopped with an error, and when the apps are torn down", async () => {
    await seed({
      "state.json": JSON.stringify({
        dispatched: null,
        completed: [],
        error: "collaudo-x handed back; pacing is not implemented",
      }),
      "gara.json": JSON.stringify({ torn_down: true, ended_at: null }),
    });
    const text = await status(fleet, "gara-1");
    expect(text).toContain(
      "stopped: collaudo-x handed back; pacing is not implemented",
    );
    expect(text).toContain("apps torn down");
  });

  test("says not running when the gara is unfinished and no routine drives it", async () => {
    await seed({});
    await rm(join(fleet.home(MAIN_SPRITE), "gare", "gara-1", "state.json"));
    await fleet.registerService(MAIN_SPRITE, {
      name: "routine-gara-0",
      cmd: "sleep",
      args: ["60"],
    });
    expect(await status(fleet, "gara-1")).toContain(
      "gara-1: not running (no routine is driving it)",
    );
  });

  test("says finished once the gara has ended", async () => {
    await seed({
      "gara.json": JSON.stringify({
        torn_down: false,
        ended_at: "2026-11-28T07:00:00Z",
      }),
    });
    expect(await status(fleet, "gara-1")).toContain("gara-1: finished");
  });

  test("a gara the main Sprite doesn't know is an error", async () => {
    expect(await failure(status(fleet, "gara-9"))).toMatch(/gara-9/u);
  });

  test("does not touch any worker", async () => {
    await seed({});
    await fleet.create(WORKER(1), []);
    await status(fleet, "gara-1");
    expect(fleet.names().toSorted()).toEqual([WORKER(1), MAIN_SPRITE]);
  });
});
