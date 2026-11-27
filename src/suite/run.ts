import { chromium } from "playwright";
import { App } from "./app.ts";
import type { TestResult } from "./fold.ts";
import { type SuiteTest, TESTS } from "./tests.ts";

export interface SuiteOptions {
  baseUrl: string;
  /** Sent as `Authorization: Bearer <token>` on every request. */
  token?: string;
}

const TEST_TIMEOUT_MS = 30_000;
const CONCURRENCY = 4;

export async function runSuite(options: SuiteOptions): Promise<TestResult[]> {
  const browser = await chromium.launch();
  const extraHTTPHeaders: Record<string, string> =
    options.token === undefined
      ? {}
      : { Authorization: `Bearer ${options.token}` };

  async function runOne(test: SuiteTest): Promise<TestResult> {
    const started = Date.now();
    const context = await browser.newContext({
      baseURL: options.baseUrl,
      extraHTTPHeaders,
    });
    let timer: Timer | undefined;
    let outcome: { passed: true } | { passed: false; error: string };
    let durationMs = 0;
    try {
      const app = new App(await context.newPage());
      await Promise.race([
        test.run(app),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("test timed out"));
          }, TEST_TIMEOUT_MS);
        }),
      ]);
      outcome = { passed: true };
    } catch (error) {
      outcome = {
        passed: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      durationMs = Date.now() - started;
      clearTimeout(timer);
      await context.close();
    }
    return {
      story: test.story,
      workOrder: test.workOrder,
      name: test.name,
      ...outcome,
      durationMs,
    };
  }

  try {
    const results: TestResult[] = [];
    const queue = [...TESTS];
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      for (let test = queue.shift(); test !== undefined; test = queue.shift()) {
        results.push(await runOne(test));
      }
    });
    await Promise.all(workers);
    return results.toSorted(
      (a, b) => a.story - b.story || a.name.localeCompare(b.name),
    );
  } finally {
    await browser.close();
  }
}
