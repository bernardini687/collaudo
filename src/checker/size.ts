import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isObj } from "../workflow.ts";

export interface Size {
  /** Lines the impresa added since the baseline, by language. */
  lines_by_language: Record<string, number>;
  files_added: number;
  /** Direct dependencies added, or `n/a` when no manifest exists. */
  dependencies_added: string[] | "n/a";
}

export const BASELINE_MESSAGE = "collaudo: baseline";

const LOCKFILES = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
]);

const EXCLUDED_DIRS = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "generated",
  "__generated__",
  "__pycache__",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
]);

function counted(path: string): boolean {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (parts[0] === "blueprint") return false;
  if (LOCKFILES.has(name) || /\.min\.(?:js|css)$/u.test(name)) return false;
  return !parts.slice(0, -1).some((p) => EXCLUDED_DIRS.has(p));
}

async function run(cwd: string, cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`${cmd.join(" ")} failed: ${stderr.trim() || code}`);
  }
  return stdout;
}

/** The keys of each of these tables in a parsed manifest. */
const tableKeys = (doc: unknown, keys: string[]): string[] =>
  isObj(doc)
    ? keys.flatMap((key) => {
        const table = doc[key];
        return isObj(table) ? Object.keys(table) : [];
      })
    : [];

/** The package name at the start of a PEP 508 requirement. */
const pep508Name = (spec: string): string =>
  spec.split(/[\s=<>!~;[]/u)[0] ?? spec;

/** Each manifest we read, and how to list its direct dependencies. */
const MANIFESTS: Record<string, (text: string) => string[]> = {
  "package.json": (text) =>
    tableKeys(JSON.parse(text), ["dependencies", "devDependencies"]),
  "requirements.txt": (text) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("-"))
      .map((spec) => pep508Name(spec)),
  "pyproject.toml": (text) => {
    const toml: unknown = Bun.TOML.parse(text);
    const project = isObj(toml) ? toml["project"] : undefined;
    const deps = isObj(project) ? project["dependencies"] : undefined;
    return Array.isArray(deps)
      ? deps
          .filter((d): d is string => typeof d === "string")
          .map((spec) => pep508Name(spec))
      : [];
  },
  "Cargo.toml": (text) =>
    tableKeys(Bun.TOML.parse(text), ["dependencies", "dev-dependencies"]),
  "go.mod": (text) =>
    [...text.matchAll(/^\s*(?:require\s+)?(\S+)\s+v\d\S*/gmu)]
      .map((m) => m[1] ?? "")
      .filter((n) => n !== "module" && n !== "go"),
  Gemfile: (text) =>
    [...text.matchAll(/^\s*gem\s+["']([^"']+)["']/gmu)].map((m) => m[1] ?? ""),
};

/** A missing manifest is `null`; a broken one lists nothing. */
async function namesAt(
  repo: string,
  rev: string,
  manifest: string,
  parse: (text: string) => string[],
): Promise<string[] | null> {
  let text: string;
  try {
    text = await run(repo, ["git", "show", `${rev}:${manifest}`]);
  } catch {
    return null;
  }
  try {
    return parse(text);
  } catch {
    return [];
  }
}

async function dependenciesAdded(
  repo: string,
  baseline: string,
): Promise<string[] | "n/a"> {
  const found = await Promise.all(
    Object.entries(MANIFESTS).map(async ([manifest, parse]) => {
      const [now, before] = await Promise.all([
        namesAt(repo, "HEAD", manifest, parse),
        namesAt(repo, baseline, manifest, parse),
      ]);
      const seen = new Set(before);
      return now === null ? null : now.filter((d) => !seen.has(d));
    }),
  );
  const present = found.filter((added) => added !== null);
  return present.length === 0 ? "n/a" : present.flat().toSorted();
}

/** The lines a file gained since the baseline, as one text. */
async function addedLines(
  repo: string,
  baseline: string,
  path: string,
): Promise<string> {
  const patch = await run(repo, [
    "git",
    "diff",
    "--no-ext-diff",
    "--no-color",
    "-U0",
    baseline,
    "HEAD",
    "--",
    path,
  ]);
  const lines = patch.split("\n");
  const first = lines.findIndex((l) => l.startsWith("@@"));
  if (first === -1) return "";
  return lines
    .slice(first)
    .filter((l) => l.startsWith("+"))
    .map((l) => `${l.slice(1)}\n`)
    .join("");
}

/**
 * Lines by language over what the impresa added, as `scc` counts them: each file is rebuilt from
 * its added lines alone, so a template's own lines in a changed file are not counted.
 */
async function linesByLanguage(
  repo: string,
  baseline: string,
  files: string[],
  scc: string,
): Promise<Record<string, number>> {
  if (files.length === 0) return {};
  const added = join(repo, "..", "added");
  for (const path of files) {
    await mkdir(join(added, dirname(path)), { recursive: true });
    await writeFile(join(added, path), await addedLines(repo, baseline, path));
  }
  const out: unknown = JSON.parse(
    await run(added, [scc, "--format", "json", ...files]),
  );
  const lines: Record<string, number> = {};
  for (const entry of Array.isArray(out) ? out : []) {
    if (!isObj(entry)) continue;
    const { Name, Lines } = entry;
    if (typeof Name === "string" && typeof Lines === "number") {
      lines[Name] = (lines[Name] ?? 0) + Lines;
    }
  }
  return lines;
}

/**
 * What the impresa added, measured over the change from the baseline commit to the final one in an
 * archived git bundle.
 */
export async function measureSize(bundle: string, scc = "scc"): Promise<Size> {
  const dir = await mkdtemp(join(tmpdir(), "size-"));
  try {
    await run(dir, ["git", "clone", "-q", bundle, "repo"]);
    const repo = join(dir, "repo");
    const baseline = (
      await run(repo, [
        "git",
        "log",
        "--fixed-strings",
        `--grep=${BASELINE_MESSAGE}`,
        "--format=%H",
        "-n1",
      ])
    ).trim();
    if (baseline === "") throw new Error("the bundle has no baseline commit");
    const changes = (
      await run(repo, [
        "git",
        "diff",
        "--name-status",
        "--no-renames",
        "-z",
        baseline,
        "HEAD",
      ])
    ).split("\0");
    const files: string[] = [];
    let added = 0;
    for (let i = 0; i + 1 < changes.length; i += 2) {
      const status = changes[i];
      const path = changes[i + 1] ?? "";
      if (status === "D" || !counted(path)) continue;
      files.push(path);
      if (status === "A") added += 1;
    }
    const [lines, dependencies] = await Promise.all([
      linesByLanguage(repo, baseline, files, scc),
      dependenciesAdded(repo, baseline),
    ]);
    return {
      lines_by_language: lines,
      files_added: added,
      dependencies_added: dependencies,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
