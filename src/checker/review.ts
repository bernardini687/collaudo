import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, type ExecResult, type Fleet } from "../fleet.ts";
import type { Gate } from "../pacing.ts";
import { summarise } from "../stream.ts";
import { isObj } from "../workflow.ts";
import {
  type Dimension,
  OUTCOMES,
  PROMPT,
  STEERING,
  type TestOutcome,
} from "./rubric.ts";

/** Story 41: the repo's own tests, found and run. */
interface TestRecord {
  command: string | null;
  count: number | null;
  passed: number | null;
  failed: number | null;
  outcome: TestOutcome;
}

export interface Review {
  scores: Record<Dimension, { score: number; reason: string }>;
  tests: TestRecord;
}

const REVIEW_MODEL = "claude-opus-5-5";
const REVIEW_EFFORT = "high";
const REVIEW_MS = 20 * 60_000;
const CLEAN_UP = "rm -rf review review-meta review-config";

/** Its own, not the workflow base's: the reviewer never runs under a workflow bundle. */
const SETTINGS = {
  autoMemoryEnabled: false,
  permissions: {
    deny: [
      "Edit",
      "Write",
      "MultiEdit",
      "NotebookEdit",
      "Skill",
      "WebFetch",
      "WebSearch",
      "Bash(git commit *)",
      "Bash(git push *)",
      "Bash(gh *)",
    ],
  },
};

/** The text of the reviewer's answer, without a code fence around it. */
const unfenced = (text: string): string =>
  /^```(?:json)?\s*\n([\s\S]*?)\n```$/u.exec(text.trim())?.[1] ?? text.trim();

const toCount = (v: unknown): number | null | undefined =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0)
    ? v
    : undefined;

/** Checks the reviewer's answer against its schema; throws naming the first thing wrong. */
function parseReview(text: string): Review {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced(text));
  } catch {
    throw new Error("the review is not JSON");
  }
  if (!isObj(parsed)) throw new Error("the review is not an object");
  const { scores, tests } = parsed;
  if (!isObj(scores)) throw new Error("the review has no scores");
  const scored = (dimension: Dimension): Review["scores"][Dimension] => {
    const entry = scores[dimension];
    if (
      !isObj(entry) ||
      typeof entry["score"] !== "number" ||
      !Number.isInteger(entry["score"]) ||
      entry["score"] < 1 ||
      entry["score"] > 5 ||
      typeof entry["reason"] !== "string" ||
      entry["reason"].trim() === ""
    ) {
      throw new Error(
        `the ${dimension} score is not a 1-5 score with a reason`,
      );
    }
    return { score: entry["score"], reason: entry["reason"] };
  };
  const checked: Review["scores"] = {
    structure: scored("structure"),
    readability: scored("readability"),
    test_quality: scored("test_quality"),
    robustness: scored("robustness"),
  };
  if (!isObj(tests)) throw new Error("the review has no tests record");
  const { command } = tests;
  const outcome = OUTCOMES.find((o) => o === tests["outcome"]);
  const count = toCount(tests["count"]);
  const passed = toCount(tests["passed"]);
  const failed = toCount(tests["failed"]);
  if (
    (command !== null && typeof command !== "string") ||
    count === undefined ||
    passed === undefined ||
    failed === undefined ||
    outcome === undefined
  ) {
    throw new Error("the tests record is malformed");
  }
  return {
    scores: checked,
    tests: { command, count, passed, failed, outcome },
  };
}

/**
 * One reviewer session on the worker, in a throwaway copy of the final repo (no history, only the
 * blueprint's spec), under its own clean config directory. It waits out a closed five-hour gate,
 * but the weekly ceiling doesn't bind it. Throws when the session fails or its answer is invalid.
 */
export async function review(
  fleet: Fleet,
  sprite: string,
  gate?: Gate,
): Promise<Review> {
  await gate?.openFiveHour();
  await call(
    fleet,
    sprite,
    `${CLEAN_UP} && git clone -q cantiere review && rm -rf review/.git && mkdir review-config && ` +
      "{ find review/blueprint -mindepth 1 ! -name spec.md -delete 2>/dev/null || true; }",
  );
  const local = await mkdtemp(join(tmpdir(), "review-"));
  try {
    await Promise.all([
      writeFile(join(local, "prompt.md"), PROMPT),
      writeFile(join(local, "steering.md"), STEERING),
      writeFile(
        join(local, "settings.json"),
        JSON.stringify(SETTINGS, null, 2),
      ),
    ]);
    await fleet.push(sprite, local, "review-meta");
  } finally {
    await rm(local, { recursive: true, force: true });
  }
  let run: ExecResult;
  try {
    run = await fleet.exec(
      sprite,
      [
        "bash",
        "-c",
        `cd review && CLAUDE_CONFIG_DIR="$HOME/review-config" CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/secrets/claude-token")" ` +
          `claude -p "$(cat "$HOME/review-meta/prompt.md")" --output-format stream-json --verbose ` +
          `--model ${REVIEW_MODEL} --effort ${REVIEW_EFFORT} ` +
          `--append-system-prompt-file "$HOME/review-meta/steering.md" ` +
          `--settings "$HOME/review-meta/settings.json" --permission-mode bypassPermissions`,
      ],
      { timeoutMs: REVIEW_MS },
    );
  } finally {
    await call(fleet, sprite, CLEAN_UP);
  }
  if (run.timedOut) throw new Error("the review session timed out");
  const session = summarise(run.stdout);
  gate?.observe(session.readings);
  if (session.results === 0 || session.resultFailed) {
    throw new Error(
      `the review session failed: ${session.summary || run.stderr.trim().slice(0, 200) || `exit ${run.code}`}`,
    );
  }
  return parseReview(session.summary);
}
