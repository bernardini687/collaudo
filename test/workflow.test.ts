import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../src/build.ts";
import { hashDir } from "../src/hash.ts";
import { renderWorkflow } from "../src/render.ts";
import { localSource } from "../src/source.ts";
import { parseWorkflow, WorkflowError } from "../src/workflow.ts";

const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8")) as unknown;

const valid = (skillHash: string, extra = "") => `
name: fixture
harness: claude-code
skills:
  fx:
    fetched: { source: owner/repo, commit: abc123, path: skills/fx }
    hash: "${skillHash}"
  simplify: built-in
phases:
  - name: one
    prompt: /fx {work_order}
    model: any-model-id
    effort: medium
    timeout: 45m
    steering: |
      Work from {work_order_base}.
    guards: { unavailable_skills: [simplify], deny: ["Bash(rm *)"] }
${extra}`;

function problemsOf(text: string): string[] {
  try {
    parseWorkflow(text);
  } catch (error) {
    if (error instanceof WorkflowError) return error.problems;
    throw error;
  }
  return [];
}

describe("validate", () => {
  const ok = valid("0".repeat(64));

  test("accepts a valid workflow and doesn't check model ids", () => {
    expect(problemsOf(ok)).toEqual([]);
  });

  const rejections: [string, (t: string) => string, RegExp][] = [
    [
      "a missing top-level field",
      (t) => t.replace("harness: claude-code\n", ""),
      /missing harness/u,
    ],
    [
      "a missing phase field",
      (t) => t.replace("    model: any-model-id\n", ""),
      /phases\[0\]: missing model/u,
    ],
    [
      "a missing guards field",
      (t) => t.replace(/ {4}guards:.*\n/u, ""),
      /missing guards/u,
    ],
    [
      "an unlisted slash skill",
      (t) => t.replace("/fx {work_order}", "/nope {work_order}"),
      /\/nope is neither listed/u,
    ],
    [
      "a guarded skill that isn't listed",
      (t) => t.replace("[simplify]", "[ghost]"),
      /guarded skill ghost isn't listed/u,
    ],
    [
      "a timeout that doesn't parse",
      (t) => t.replace("45m", "soon"),
      /timeout: "soon" doesn't parse/u,
    ],
    [
      "an invalid effort",
      (t) => t.replace("medium", "extreme"),
      /effort: "extreme"/u,
    ],
    [
      "an unknown prompt variable",
      (t) => t.replace("{work_order}", "{wo}"),
      /prompt: unknown variable \{wo\}/u,
    ],
    [
      "an unknown steering variable",
      (t) => t.replace("{work_order_base}", "{base}"),
      /steering: unknown variable \{base\}/u,
    ],
    [
      "a hyphenated variable",
      (t) => t.replace("{work_order}", "{work-order}"),
      /prompt: unknown variable \{work-order\}/u,
    ],
    [
      "a skill without its fetched source",
      (t) => t.replace("source: owner/repo, ", ""),
      /skills\.fx: missing or non-string fetched\.source/u,
    ],
    [
      "a skill without a hash",
      (t) => t.replace(/ {4}hash: .*\n/u, ""),
      /skills\.fx: missing or non-string hash/u,
    ],
  ];
  test.each(rejections)("rejects %s", (_name, mutate, message) => {
    expect(problemsOf(mutate(ok)).join("\n")).toMatch(message);
  });

  test("accepts a plain-text prompt", () => {
    expect(
      problemsOf(
        ok.replace(
          "/fx {work_order}",
          "simplify changes since {work_order_base}",
        ),
      ),
    ).toEqual([]);
  });
});

describe("render and build", () => {
  let dir: string;
  let skillsRoot: string;
  let skillHash: string;
  let baseDir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "collaudo-test-"));
    skillsRoot = join(dir, "skills-src");
    const skillDir = join(skillsRoot, "owner/repo/abc123/skills/fx");
    await mkdir(join(skillDir, "sub"), { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "# fx\n");
    await writeFile(join(skillDir, "sub", "more.md"), "more\n");
    skillHash = await hashDir(skillDir);
    baseDir = join(dir, "base");
    await cp(join(import.meta.dir, "..", "base"), baseDir, { recursive: true });
    await writeFile(join(dir, "wf.yaml"), valid(skillHash));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  test("hash is sha256 over sorted paths and bytes, NUL-separated", () => {
    const expected = new Bun.CryptoHasher("sha256")
      .update("SKILL.md\0# fx\n\0sub/more.md\0more\n\0")
      .digest("hex");
    expect(skillHash).toBe(expected);
  });

  test("render prints prompt, merged steering base-first and merged settings", async () => {
    const out = await renderWorkflow(parseWorkflow(valid(skillHash)), baseDir);
    const base = await readFile(join(baseDir, "steering.md"), "utf8");
    expect(out).toContain("/fx {work_order}");
    expect(out.indexOf(base.trim())).toBeGreaterThan(-1);
    expect(out.indexOf(base.trim())).toBeLessThan(
      out.indexOf("Work from {work_order_base}."),
    );
    expect(out).toContain('"autoMemoryEnabled": false');
    expect(out).toContain("Skill(skill:simplify)");
    expect(out).toContain("Bash(rm *)");
  });

  test("build writes config tree, per-phase files and a manifest", async () => {
    const outDir = join(dir, "bundle");
    await buildBundle({
      workflowFile: join(dir, "wf.yaml"),
      outDir,
      source: localSource(skillsRoot),
      baseDir,
    });

    expect(
      await readFile(join(outDir, "config/skills/fx/SKILL.md"), "utf8"),
    ).toBe("# fx\n");
    const settings = await readJson(join(outDir, "config/settings.json"));
    expect(settings).toMatchObject({
      autoMemoryEnabled: false,
      skillOverrides: {
        init: "off",
        "security-review": "off",
        "keybindings-help": "off",
        ship: "off",
        "ship-local": "off",
        steward: "off",
      },
    });
    const text = JSON.stringify(settings);
    expect(text).not.toContain('"simplify"');
    expect(text).not.toContain("WebFetch");
    expect(text).not.toContain("WebSearch");
    expect(
      await Bun.file(join(outDir, "config/hooks/guard-bash.sh")).exists(),
    ).toBe(true);

    const phaseSettings = await readJson(
      join(outDir, "phases/one/settings.json"),
    );
    expect(phaseSettings).toMatchObject({
      skillOverrides: { simplify: "off" },
    });
    expect(JSON.stringify(phaseSettings)).toContain("Skill(skill:simplify)");
    expect(JSON.stringify(phaseSettings)).toContain("Bash(rm *)");
    const steering = await readFile(
      join(outDir, "phases/one/steering.md"),
      "utf8",
    );
    expect(steering).toStartWith(
      (await readFile(join(baseDir, "steering.md"), "utf8")).trimEnd(),
    );
    expect(steering).toContain("Work from {work_order_base}.");

    expect(await readJson(join(outDir, "manifest.json"))).toMatchObject({
      workflow: { name: "fixture" },
      skills: { fx: { hash: skillHash }, simplify: { kind: "built-in" } },
      base: { hash: await hashDir(baseDir) },
      phases: [{ name: "one" }],
    });
  });

  test("a hash mismatch fails the build and leaves no bundle", async () => {
    await writeFile(join(dir, "wf.yaml"), valid("f".repeat(64)));
    const outDir = join(dir, "bundle");
    const failure = await buildBundle({
      workflowFile: join(dir, "wf.yaml"),
      outDir,
      source: localSource(skillsRoot),
      baseDir,
    }).then(
      () => "built",
      (error: Error) => error.message,
    );
    expect(failure).toMatch(/hash mismatch/u);
    expect(await Bun.file(join(outDir, "manifest.json")).exists()).toBe(false);
  });
});

describe("the first gara's workflows", () => {
  const files: [string, [string, string][]][] = [
    ["implement", [["claude-sonnet-5-5", "medium"]]],
    [
      "implement-simplify-review",
      [
        ["claude-sonnet-5-5", "medium"],
        ["claude-sonnet-5-5", "high"],
        ["claude-opus-5-5", "medium"],
      ],
    ],
  ];

  test.each(files)("%s validates", async (name, modelsAndEfforts) => {
    const text = await Bun.file(
      join(import.meta.dir, "..", "workflows", `${name}.yaml`),
    ).text();
    const workflow = parseWorkflow(text);
    expect(workflow.phases.map((p) => [p.model, p.effort])).toEqual(
      modelsAndEfforts,
    );
  });

  test("B declares its timeouts, simplify and the guarded implement phase", async () => {
    const text = await Bun.file(
      join(
        import.meta.dir,
        "..",
        "workflows",
        "implement-simplify-review.yaml",
      ),
    ).text();
    const workflow = parseWorkflow(text);
    expect(workflow.phases.map((p) => p.timeout)).toEqual([
      "30m",
      "20m",
      "30m",
    ]);
    expect(workflow.skills["simplify"]).toBe("built-in");
    expect(workflow.phases[0]?.guards.unavailable_skills).toEqual([
      "code-review",
    ]);
  });
});
