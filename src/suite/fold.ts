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
