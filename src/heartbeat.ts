export interface HeartbeatOptions {
  /** The Task's name, such as `cantiere` or `routine`. */
  task: string;
  /** The `sprite-env` program. */
  command: string;
  intervalMs: number;
}

/**
 * Holds a Sprite awake: a Task that expires in 5 minutes and is renewed on an interval. Returns
 * the function that releases it.
 */
export async function startHeartbeat(
  options: HeartbeatOptions,
): Promise<() => Promise<void>> {
  const call = async (method: string, path: string, body?: string) => {
    try {
      const proc = Bun.spawn(
        [
          options.command,
          "curl",
          "-X",
          method,
          path,
          ...(body === undefined
            ? []
            : ["-H", "Content-Type: application/json", "-d", body]),
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
      await proc.exited;
    } catch {
      // A missed beat is retried on the next one.
    }
  };
  const path = `/v1/tasks/${options.task}`;
  await call(
    "POST",
    "/v1/tasks",
    JSON.stringify({ name: options.task, expire: "5m" }),
  );
  const timer = setInterval(() => {
    void call("PUT", path, '{"expire":"5m"}');
  }, options.intervalMs);
  return async () => {
    clearInterval(timer);
    await call("DELETE", path);
  };
}
