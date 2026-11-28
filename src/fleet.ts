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
  /** The name must start with `collaudo-`. */
  create(name: string): Promise<void>;
  exists(name: string): Promise<boolean>;
  /** Every `collaudo-` Sprite, by name. */
  list(): Promise<string[]>;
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
  /** The Sprite's Services, and whether each is up: running, or starting. */
  services(name: string): Promise<{ name: string; up: boolean }[]>;
  /** Deletes a Service and its script; a Service that isn't there is no error. */
  removeService(name: string, service: string): Promise<void>;
  setUrlAuth(name: string, auth: "sprite" | "public"): Promise<void>;
  /** Fetches a path of the Sprite's URL, sending the bearer token. */
  fetchUrl(
    name: string,
    path: string,
    options: { timeoutMs: number },
  ): Promise<FetchResult>;
  /**
   * Whether `/` of the Sprite's URL opens without a token: false when the Sprite's login stands in
   * front of it. A request that gets no answer in time throws.
   */
  opensWithoutToken(
    name: string,
    options: { timeoutMs: number },
  ): Promise<boolean>;
  /** Where a Sprite is reached from outside, and the bearer token that opens it. */
  access(name: string): Promise<{ url: string; token: string }>;
  /** When the Sprite was last warm; liveness is never read from a single status. */
  liveness(name: string): Promise<{ lastWarmingAt: Date | undefined }>;
  destroy(name: string): Promise<void>;
}

/** A call to a Sprite that got no answer: it failed to go through, or hit its timeout. */
export class Unanswered extends Error {}

/** What one call to a Sprite may take, unless it says otherwise. */
export const CALL_MS = 60_000;

/** Runs a bash script on a Sprite and returns its stdout; a timeout is `Unanswered`, a non-zero exit throws. */
export async function call(
  fleet: Fleet,
  sprite: string,
  script: string,
  limitMs = CALL_MS,
): Promise<string> {
  const run = await fleet.exec(sprite, ["bash", "-c", script], {
    timeoutMs: limitMs,
  });
  if (run.timedOut) throw new Unanswered(`${sprite}: timed out: ${script}`);
  if (run.code !== 0) {
    throw new Error(`${sprite}: exit ${run.code}: ${script}\n${run.stderr}`);
  }
  return run.stdout;
}

/** Where a Sprite keeps the Claude token, relative to its home. */
export const CLAUDE_TOKEN = "secrets/claude-token";

/** A headless `claude -p` session on a Sprite. Paths are relative to the Sprite's home. */
export interface HeadlessSession {
  /** The session's own config directory, made when missing. */
  configDir: string;
  /** The prompt itself, or a file on the Sprite that holds it. */
  prompt: { text: string } | { file: string };
  model: string;
  /** Further flags, as shell words; `$HOME` is the Sprite's home. */
  flags?: string;
  cwd?: string;
  timeoutMs: number;
}

export const shellQuote = (text: string) =>
  `'${text.replaceAll("'", `'\\''`)}'`;

/** Runs the session with its events streamed as JSON on stdout. A failed session is returned. */
export function runHeadless(
  fleet: Fleet,
  sprite: string,
  session: HeadlessSession,
): Promise<ExecResult> {
  const { configDir, prompt, model, flags, cwd } = session;
  const promptWord =
    "text" in prompt
      ? shellQuote(prompt.text)
      : `"$(cat "$HOME/${prompt.file}")"`;
  const script = [
    `mkdir -p "$HOME/${configDir}"`,
    ...(cwd === undefined ? [] : [`cd "$HOME/${cwd}"`]),
    `CLAUDE_CONFIG_DIR="$HOME/${configDir}" CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/${CLAUDE_TOKEN}")" ` +
      `claude -p ${promptWord} --output-format stream-json --verbose --model ${model}` +
      (flags === undefined ? "" : ` ${flags}`),
  ].join(" && ");
  return fleet.exec(sprite, ["bash", "-c", script], {
    timeoutMs: session.timeoutMs,
  });
}

/** Reads a text file from a Sprite, or null when it isn't there; a timeout is `Unanswered`. */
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
  if (run.timedOut) {
    throw new Unanswered(`${sprite}: timed out reading ${path}`);
  }
  return run.code === 0 ? run.stdout : null;
}
