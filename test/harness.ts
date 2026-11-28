import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Mail, Mailer } from "../src/email.ts";

/** What one fake `claude -p` invocation does, in order: edit files, print events, then exit or hang with a child holding its output open. */
export interface FakeSession {
  edits?: { path: string; content: string; executable?: boolean }[];
  /** A directory copied over the working tree, modes kept. */
  layDown?: string;
  events?: unknown[];
  stderr?: string;
  exit?: number;
  hang?: boolean;
  /** Moves HEAD the way a forbidden agent commit would. */
  moveHead?: boolean;
  /** How long the session takes, so that two running at once would overlap. */
  sleepMs?: number;
}

export interface FakeScript {
  version: string;
  sessions: FakeSession[];
  /** What the usage probe (a Haiku session) does; it takes no turn of `sessions`. */
  probe?: FakeSession;
}

const FAKE_CLAUDE = `#!/usr/bin/env bun
import { appendFileSync, chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";

const scriptPath = process.env.FAKE_CLAUDE_SCRIPT;
const script = JSON.parse(readFileSync(scriptPath, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(script.version + " (Claude Code)");
  process.exit(0);
}
const counter = scriptPath + ".count";
const flag = (name) => args.includes("--" + name) ? args[args.indexOf("--" + name) + 1] : undefined;
const probe = flag("model") === "claude-haiku-5-5";
const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
if (!probe) writeFileSync(counter, String(n + 1));
const steeringFile = flag("append-system-prompt-file");
appendFileSync(scriptPath + ".calls", JSON.stringify({
  prompt: args[1],
  args,
  probe,
  cwd: process.cwd(),
  steering: steeringFile === undefined ? null : readFileSync(steeringFile, "utf8"),
  config: process.env.CLAUDE_CONFIG_DIR,
  token: process.env.CLAUDE_CODE_OAUTH_TOKEN,
}) + "\\n");
const active = scriptPath + ".active";
if (!probe) {
  if (existsSync(active)) appendFileSync(scriptPath + ".overlap", "overlap at call " + n + "\\n");
  writeFileSync(active, "");
}
const session = (probe ? script.probe : script.sessions[n]) ?? {};
if (session.sleepMs) await new Promise((resolve) => setTimeout(resolve, session.sleepMs));
for (const edit of session.edits ?? []) {
  writeFileSync(edit.path, edit.content);
  if (edit.executable) chmodSync(edit.path, 0o755);
}
if (session.layDown) cpSync(session.layDown, process.cwd(), { recursive: true });
if (session.moveHead) {
  spawnSync("git", ["add", "-A"]);
  spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "--allow-empty", "-m", "agent"]);
}
for (const event of session.events ?? []) console.log(JSON.stringify(event));
if (session.stderr) console.error(session.stderr);
if (!probe && !session.hang) rmSync(active, { force: true });
if (session.hang) {
  spawn("sleep", ["600"], { stdio: "inherit" });
  await new Promise(() => {});
}
process.exit(session.exit ?? 0);
`;

export async function installFakeClaude(
  dir: string,
  script: FakeScript,
): Promise<{ binDir: string; scriptPath: string }> {
  const binDir = join(dir, "bin");
  await mkdir(binDir, { recursive: true });
  const claude = join(binDir, "claude");
  await writeFile(claude, FAKE_CLAUDE);
  await chmod(claude, 0o755);
  const scriptPath = join(dir, "fake-claude.json");
  await writeFile(scriptPath, JSON.stringify(script));
  return { binDir, scriptPath };
}

export const init = (skills: string[], model = "fake-model") => ({
  type: "system",
  subtype: "init",
  model,
  skills,
});

/** An assistant message calling tools, each given as a name and its input. */
export const toolUses = (...calls: [string, Record<string, unknown>][]) => ({
  type: "assistant",
  message: {
    content: calls.map(([name, input], n) => ({
      type: "tool_use",
      id: `toolu_${n}`,
      name,
      input,
    })),
  },
});

export const rateLimit = (
  five: number,
  seven: number,
  resets: { five?: number; seven?: number } = {},
) => ({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed",
    unifiedWindows: {
      five_hour: { utilization: five, resets_at: resets.five },
      seven_day: { utilization: seven, resets_at: resets.seven },
    },
  },
});

export const rejected = (resetsAt: number) => ({
  type: "rate_limit_event",
  rate_limit_info: { status: "rejected", resetsAt },
});

export const result = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 1,
  result: text,
  modelUsage: { "fake-model": { inputTokens: 10, outputTokens: 5 } },
  permission_denials: [],
  ...extra,
});

/** What a promise rejected with, or undefined when it resolved. */
export const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {},
    (error: unknown) => error,
  );

/** The message a promise rejected with, or "" when it resolved. */
export const failure = async (attempt: Promise<unknown>): Promise<string> => {
  const error = await rejection(attempt);
  return error instanceof Error ? error.message : "";
};

/** Records what it is given to send. */
export class FakeMailer implements Mailer {
  readonly sent: Mail[] = [];
  send(mail: Mail): Promise<void> {
    this.sent.push(mail);
    return Promise.resolve();
  }
}

export async function waitUntilServing(baseUrl: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(baseUrl)).ok) return;
    } catch {
      // not listening yet
    }
    await Bun.sleep(100);
  }
  throw new Error(`${baseUrl} never answered`);
}
