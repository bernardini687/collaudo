import { afterAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { VARIANTS } from "../reference/variants.ts";
import { foldStories, type TestResult } from "../src/suite/fold.ts";
import { runSuite } from "../src/suite/run.ts";
import { OUTSIDE_CHECKS } from "../src/suite/tests.ts";
import { waitUntilServing } from "./harness.ts";

const SUITE_TIMEOUT_MS = 180_000;
/** Story 4 is the collaudo's start measurement alone; every other story has browser tests. */
const STORIES = Array.from({ length: 40 }, (_, index) => index + 1).filter(
  (story) => story !== OUTSIDE_CHECKS.start.story,
);
const servers: Subprocess[] = [];

async function judge(variant: string, port: number): Promise<TestResult[]> {
  const server = Bun.spawn(["./reference/serve"], {
    env: { ...process.env, PORT: String(port), COLLAUDO_VARIANT: variant },
    stdout: "ignore",
    stderr: "inherit",
  });
  servers.push(server);
  const baseUrl = `http://localhost:${port}`;
  await waitUntilServing(baseUrl);
  try {
    return await runSuite({ baseUrl });
  } finally {
    server.kill();
  }
}

afterAll(() => {
  for (const server of servers) server.kill();
});

describe("hidden suite", () => {
  test(
    "accepts every story it tests on the reference build",
    async () => {
      const results = await judge("", 18_100);
      const failed = results.filter((result) => !result.passed);
      expect(failed.map((r) => `${r.story} ${r.name}: ${r.error}`)).toEqual([]);
      const states = foldStories(results);
      expect(STORIES.filter((s) => states.get(s) !== "accepted")).toEqual([]);
      expect([...states.keys()].toSorted((a, b) => a - b)).toEqual(STORIES);
      for (const result of results) {
        expect(result.workOrder).toBeGreaterThanOrEqual(1);
        expect(result.workOrder).toBeLessThanOrEqual(6);
      }
    },
    SUITE_TIMEOUT_MS,
  );

  for (const [index, variant] of VARIANTS.entries()) {
    test(
      `rejects exactly stories ${variant.breaks.join(", ")} on ${variant.name}`,
      async () => {
        const results = await judge(variant.name, 18_101 + index);
        const rejected = [
          ...new Set(
            results.filter((result) => !result.passed).map((r) => r.story),
          ),
        ].toSorted((a, b) => a - b);
        expect(rejected).toEqual(variant.breaks);
      },
      SUITE_TIMEOUT_MS,
    );
  }
});

describe("foldStories", () => {
  test("folds per-test results into per-story states", () => {
    const states = foldStories([
      { story: 1, passed: true },
      { story: 1, passed: true },
      { story: 2, passed: true },
      { story: 2, passed: false },
      { story: 3, passed: false },
      { story: 3, passed: false },
    ]);
    expect([...states]).toEqual([
      [1, "accepted"],
      [2, "some tests fail"],
      [3, "rejected"],
    ]);
  });
});
