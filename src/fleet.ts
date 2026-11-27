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
  registerService(
    name: string,
    service: { name: string; cmd: string; args: string[]; port: number },
  ): Promise<void>;
  setUrlAuth(name: string, auth: "sprite" | "public"): Promise<void>;
  /** Fetches a path of the Sprite's URL, sending the bearer token. */
  fetchUrl(
    name: string,
    path: string,
    options: { timeoutMs: number },
  ): Promise<FetchResult>;
  /** When the Sprite was last warm; liveness is never read from a single status. */
  liveness(name: string): Promise<{ lastWarmingAt: Date | undefined }>;
  destroy(name: string): Promise<void>;
}
