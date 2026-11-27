import { describe, expect, test } from "bun:test";
import { cantieri, GaraError, parseGara } from "../src/gara.ts";

const CONFIG = `
name: gara-1
blueprint: kanban@kanban-v1
templates:
  - { name: bun-backend, scaffold: "bun create x/y ." }
  - { name: bare, scaffold: "" }
workflows: [workflows/a.yaml, workflows/b.yaml]
repetitions: 2
work_orders: 3
foreword: Hello
notes: Careful
`;

const problemsOf = (text: string): string[] => {
  try {
    parseGara(text);
  } catch (error) {
    if (error instanceof GaraError) return error.problems;
    throw error;
  }
  return [];
};

describe("gara config", () => {
  test("parses every field", () => {
    const gara = parseGara(CONFIG);
    expect(gara.blueprint).toEqual({ name: "kanban", tag: "kanban-v1" });
    expect(gara.templates).toEqual([
      { name: "bun-backend", scaffold: "bun create x/y ." },
      { name: "bare", scaffold: "" },
    ]);
    expect(gara.workflows.map((w) => w.name)).toEqual(["a", "b"]);
    expect(gara.workOrders).toBe(3);
    expect(gara.foreword).toBe("Hello");
  });

  test("accepts `all` work orders", () => {
    expect(
      parseGara(CONFIG.replace("work_orders: 3", "work_orders: all"))
        .workOrders,
    ).toBe("all");
  });

  test.each([
    ["name: gara-1", "", "name"],
    ["blueprint: kanban@kanban-v1", "blueprint: kanban", "blueprint"],
    ["repetitions: 2", "repetitions: 0", "repetitions"],
    ["work_orders: 3", "work_orders: some", "work_orders"],
    ['scaffold: ""', "scaffold: 4", "templates[1]"],
    [
      "workflows: [workflows/a.yaml, workflows/b.yaml]",
      "workflows: []",
      "workflows",
    ],
  ])("rejects a bad field: %s", (from, to, mentions) => {
    const problems = problemsOf(CONFIG.replace(from, to));
    expect(problems.join("\n")).toContain(mentions);
  });
});

describe("cantieri", () => {
  test("are the grid of templates × workflows, repeated, with collaudo- names", () => {
    const grid = cantieri(parseGara(CONFIG));
    expect(grid).toHaveLength(8);
    expect(grid.map((c) => c.sprite)).toContain(
      "collaudo-gara-1-bun-backend-b-1",
    );
    expect(grid.every((c) => c.sprite.startsWith("collaudo-"))).toBe(true);
  });

  test("lowercase and reduce each part to letters, digits and hyphens", () => {
    const gara = parseGara(
      CONFIG.replace("name: gara-1", "name: Gära_2").replace(
        "repetitions: 2",
        "repetitions: 1",
      ),
    );
    expect(cantieri(gara)[0]?.sprite).toBe("collaudo-gra2-bun-backend-a-1");
  });

  test("refuse names that collide", () => {
    const gara = parseGara(
      CONFIG.replace("name: bare", "name: Bun-Backend").replace(
        "repetitions: 2",
        "repetitions: 1",
      ),
    );
    expect(() => cantieri(gara)).toThrow(/collides/u);
  });

  test("refuse names that don't fit the Sprites rules", () => {
    const gara = parseGara(CONFIG.replace("bun-backend", "x".repeat(60)));
    expect(() => cantieri(gara)).toThrow(/name rules/u);
  });
});
