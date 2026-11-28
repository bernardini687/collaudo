import { describe, expect, test } from "bun:test";
import { terminalProgress } from "../src/progress.ts";
import { failure } from "./harness.ts";

const recorder = (isTTY: boolean) => {
  const written: string[] = [];
  return {
    isTTY,
    columns: 40,
    written,
    write: (text: string) => written.push(text),
  };
};

const clock =
  (...times: number[]) =>
  () =>
    times.shift() ?? 0;

describe("outside a terminal", () => {
  test("writes a line as each step starts and one with its time as it ends", async () => {
    const out = recorder(false);
    const progress = terminalProgress(out, clock(0, 1500));
    expect(await progress("pushing", () => Promise.resolve(7))).toBe(7);
    expect(out.written).toEqual(["… pushing\n", "✓ pushing 1.5s\n"]);
  });

  test("marks a step that fails, and passes its error on", async () => {
    const out = recorder(false);
    const progress = terminalProgress(out, clock(0, 200));
    const failed = progress("installing", () =>
      Promise.reject(new Error("no network")),
    );
    expect(await failure(failed)).toBe("no network");
    expect(out.written.at(-1)).toBe("✗ installing 0.2s\n");
  });
});

describe("on a terminal", () => {
  test("shows the running steps on one line, and leaves a line per finished step", async () => {
    const out = recorder(true);
    const progress = terminalProgress(
      out,
      clock(0, 0, 1000, 1000, 2000, 2000, 3000),
    );
    const install = Promise.withResolvers<void>();
    const first = progress("installing", () => install.promise);
    const second = progress("pushing", () => Promise.resolve());
    await second;
    install.resolve();
    await first;
    const screen = out.written.join("");
    expect(screen).toContain("installing 1.0s · pushing 0.0s");
    expect(screen).toContain("✓ pushing 1.0s\n");
    expect(screen).toEndWith("✓ installing 3.0s\n");
  });

  test("keeps the spinner line within the terminal's width", async () => {
    const out = recorder(true);
    await terminalProgress(out, clock())("x".repeat(100), () =>
      Promise.resolve(),
    );
    const spinner = out.written[0]?.replace("\r\u001B[2K", "") ?? "";
    expect(spinner.length).toBe(39);
  });
});
