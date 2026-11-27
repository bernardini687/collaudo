export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  /** Every call to a Sprite has one. */
  timeoutMs: number;
}

export interface FetchResult {
  status: number;
  body: string;
}

/**
 * Every operation the routine performs on a Sprite. Remote paths are relative to the Sprite's home
 * directory, and commands run there.
 */
export interface Fleet {
  /** The name must start with `collaudo-`. Only the main Sprite carries the `collaudo-main` label. */
  create(name: string, labels: string[]): Promise<void>;
  exists(name: string): Promise<boolean>;
  exec(name: string, cmd: string[], options: ExecOptions): Promise<ExecResult>;
  /** Copies a local file or directory to the Sprite. */
  push(
    name: string,
    local: string,
    remote: string,
    options?: { mode?: number },
  ): Promise<void>;
  /** Copies a file or directory from the Sprite. */
  pull(name: string, remote: string, local: string): Promise<void>;
  /** A Service that answers HTTP names its port; one that only runs does not. */
  registerService(
    name: string,
    service: { name: string; cmd: string; args: string[]; port?: number },
  ): Promise<void>;
  setUrlAuth(name: string, auth: "sprite" | "public"): Promise<void>;
  /** Fetches a path of the Sprite's URL, sending the bearer token. */
  fetchUrl(
    name: string,
    path: string,
    options: { timeoutMs: number },
  ): Promise<FetchResult>;
  /** Where a Sprite is reached from outside, and the bearer token that opens it. */
  access(name: string): Promise<{ url: string; token: string }>;
  /** When the Sprite was last warm; liveness is never read from a single status. */
  liveness(name: string): Promise<{ lastWarmingAt: Date | undefined }>;
  destroy(name: string): Promise<void>;
}

/** What one call to a Sprite may take, unless it says otherwise. */
export const CALL_MS = 60_000;

/** Runs a bash script on a Sprite and returns its stdout; a timeout or a non-zero exit throws. */
export async function call(
  fleet: Fleet,
  sprite: string,
  script: string,
  limitMs = CALL_MS,
): Promise<string> {
  const run = await fleet.exec(sprite, ["bash", "-c", script], {
    timeoutMs: limitMs,
  });
  if (run.timedOut) throw new Error(`${sprite}: timed out: ${script}`);
  if (run.code !== 0) {
    throw new Error(`${sprite}: exit ${run.code}: ${script}\n${run.stderr}`);
  }
  return run.stdout;
}

/** Reads a text file from a Sprite, or null when it isn't there. */
export async function readText(
  fleet: Fleet,
  sprite: string,
  path: string,
): Promise<string | null> {
  const run = await fleet.exec(
    sprite,
    ["bash", "-c", `cat ${JSON.stringify(path)}`],
    { timeoutMs: CALL_MS },
  );
  if (run.timedOut) throw new Error(`${sprite}: timed out reading ${path}`);
  return run.code === 0 ? run.stdout : null;
}
