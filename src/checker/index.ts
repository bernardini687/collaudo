import { join } from "node:path";
import type { Fleet } from "../fleet.ts";
import type { Gate } from "../pacing.ts";
import { type Review, review } from "./review.ts";
import { measureSize, type Size } from "./size.ts";

/** What the shared checker records for a cantiere; size is reported even when the review fails. */
export interface CheckerRecord {
  outcome: "ok" | "error";
  size: Size | null;
  review: Review | null;
  errors: string[];
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Applies the shared checker to a cantiere: the size from its archived bundle, and one reviewer
 * session on its worker. Never throws; any failure makes the outcome `error`.
 */
export async function runChecker(options: {
  fleet: Fleet;
  sprite: string;
  recordDir: string;
  scc?: string;
  gate?: Gate;
}): Promise<CheckerRecord> {
  const [size, reviewed] = await Promise.allSettled([
    measureSize(join(options.recordDir, "repo.bundle"), options.scc),
    review(options.fleet, options.sprite, options.gate),
  ]);
  const errors: string[] = [];
  const take = <T>(
    part: string,
    settled: PromiseSettledResult<T>,
  ): T | null => {
    if (settled.status === "fulfilled") return settled.value;
    errors.push(`${part}: ${message(settled.reason)}`);
    return null;
  };
  const record = { size: take("size", size), review: take("review", reviewed) };
  return { outcome: errors.length === 0 ? "ok" : "error", ...record, errors };
}
