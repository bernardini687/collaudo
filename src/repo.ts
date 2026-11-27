import { mkdir } from "node:fs/promises";

/** Runs a local command and returns its stdout; a non-zero exit throws with its stderr. */
export async function run(
  cmd: string[],
  options: { cwd?: string; stdin?: Buffer; env?: Record<string, string> } = {},
): Promise<Buffer> {
  const proc = Bun.spawn(cmd, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined
      ? {}
      : { env: { ...process.env, ...options.env } }),
    stdin: options.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).bytes(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(" ")}: ${err.trim()}`);
  return Buffer.from(out);
}

export const git = async (
  repoDir: string,
  ...args: string[]
): Promise<string> =>
  (await run(["git", ...args], { cwd: repoDir })).toString("utf8").trim();

/** Extracts the tree `git archive` makes of `paths` at `ref` into `dest`. */
export async function checkout(
  repoDir: string,
  ref: string,
  paths: string[],
  dest: string,
  strip = 0,
): Promise<void> {
  const tar = await run(
    ["git", "archive", "--format=tar", ref, "--", ...paths],
    { cwd: repoDir },
  );
  await mkdir(dest, { recursive: true });
  await run(
    [
      "tar",
      "-xf",
      "-",
      ...(strip === 0 ? [] : ["--strip-components", String(strip)]),
    ],
    { cwd: dest, stdin: tar },
  );
}

/** `git@github.com:o/r.git` and `https://github.com/o/r.git` both become `https://github.com/o/r`. */
function webUrl(remote: string): string {
  const ssh = /^git@([^:]+):(.+?)(?:\.git)?$/u.exec(remote);
  if (ssh !== null) return `https://${ssh[1]}/${ssh[2]}`;
  return remote.replace(/\.git$/u, "");
}

export async function inspectRepo(
  repoDir: string,
): Promise<{ commit: string; repo: string }> {
  if ((await git(repoDir, "status", "--porcelain")) !== "") {
    throw new Error(
      "the working tree has uncommitted changes: commit them, so the verdict names the exact Collaudo that judged it",
    );
  }
  const remote = await git(
    repoDir,
    "config",
    "--get",
    "remote.origin.url",
  ).catch(() => "");
  return {
    commit: await git(repoDir, "rev-parse", "HEAD"),
    repo: webUrl(remote),
  };
}
