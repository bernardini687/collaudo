/** Runs one step of a long command, showing the user what it is waiting on. */
export type Progress = <T>(label: string, run: () => Promise<T>) => Promise<T>;

interface Output {
  isTTY?: boolean;
  columns?: number;
  write(text: string): unknown;
}

const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const TICK_MS = 80;
const CLEAR_LINE = "\r\u001B[2K";

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** Runs a step, then writes its outcome and time. */
async function timed<T>(
  label: string,
  started: number,
  run: () => Promise<T>,
  now: () => number,
  finish: (line: string) => void,
): Promise<T> {
  let mark = "✗";
  try {
    const result = await run();
    mark = "✓";
    return result;
  } finally {
    finish(`${mark} ${label} ${seconds(now() - started)}\n`);
  }
}

/**
 * Writes a line for each step as it ends, with its time. On a terminal, a spinner line shows the
 * steps still running and how long each has taken so far; elsewhere, each step also gets a line
 * as it starts.
 */
export function terminalProgress(
  out: Output = process.stderr,
  now: () => number = () => performance.now(),
): Progress {
  if (out.isTTY !== true) {
    return (label, run) => {
      out.write(`… ${label}\n`);
      return timed(label, now(), run, now, (line) => {
        out.write(line);
      });
    };
  }

  const running = new Set<{ label: string; started: number }>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const draw = (): void => {
    const at = now();
    const spinner = FRAMES[Math.floor(at / TICK_MS) % FRAMES.length];
    const steps = [...running]
      .map(({ label, started }) => `${label} ${seconds(at - started)}`)
      .join(" · ");
    const text = `${spinner} ${steps}`;
    out.write(CLEAR_LINE + text.slice(0, (out.columns ?? 80) - 1));
  };

  return (label, run) => {
    const entry = { label, started: now() };
    running.add(entry);
    timer ??= setInterval(draw, TICK_MS);
    draw();
    return timed(label, entry.started, run, now, (line) => {
      running.delete(entry);
      out.write(CLEAR_LINE + line);
      if (running.size === 0) {
        clearInterval(timer);
        timer = undefined;
      } else {
        draw();
      }
    });
  };
}
