export type StoryState = "accepted" | "some tests fail" | "rejected";

export interface TestResult {
  story: number;
  workOrder: number;
  name: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export function foldStories(
  results: Pick<TestResult, "story" | "passed">[],
): Map<number, StoryState> {
  const tally = new Map<number, { passed: number; total: number }>();
  for (const { story, passed } of results) {
    const entry = tally.get(story) ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (passed) entry.passed += 1;
    tally.set(story, entry);
  }
  const states = new Map<number, StoryState>();
  for (const [story, { passed, total }] of tally) {
    if (passed === total) states.set(story, "accepted");
    else if (passed === 0) states.set(story, "rejected");
    else states.set(story, "some tests fail");
  }
  return states;
}

type GridState = StoryState | "not attempted" | "app never answered";

export interface StoryVerdict {
  story: number;
  workOrder: number;
  state: GridState;
  /** What the tests said, kept even when the story was not attempted; null when the app never answered. */
  result: StoryState | null;
}

/** One state per story of the 40-story grid, from the suite's tests and their per-test results. */
export function foldGrid(
  tests: { story: number; workOrder: number }[],
  results: Pick<TestResult, "story" | "passed">[],
  context: { started: boolean; attemptedWorkOrders: ReadonlySet<number> },
): StoryVerdict[] {
  const folded = foldStories(results);
  const seen = new Set<number>();
  const grid: StoryVerdict[] = [];
  for (const { story, workOrder } of tests) {
    if (seen.has(story)) continue;
    seen.add(story);
    const result = context.started ? (folded.get(story) ?? null) : null;
    const state: GridState = context.started
      ? context.attemptedWorkOrders.has(workOrder)
        ? (result ?? "rejected")
        : "not attempted"
      : "app never answered";
    grid.push({ story, workOrder, state, result });
  }
  return grid.toSorted((a, b) => a.story - b.story);
}
