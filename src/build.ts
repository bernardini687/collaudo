import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { BASE_DIR, loadBase, mergeSettings, phaseConfig } from "./base.ts";
import { hashDir } from "./hash.ts";
import type { SkillSource } from "./source.ts";
import { parseWorkflow } from "./workflow.ts";

export interface BuildOptions {
  workflowFile: string;
  outDir: string;
  source: SkillSource;
  baseDir?: string;
}

const writeJson = (path: string, value: unknown) =>
  Bun.write(path, `${JSON.stringify(value, null, 2)}\n`);

export async function buildBundle({
  workflowFile,
  outDir,
  source,
  baseDir = BASE_DIR,
}: BuildOptions): Promise<void> {
  const text = await Bun.file(workflowFile).text();
  const workflow = parseWorkflow(text);
  const base = await loadBase(baseDir);

  const staging = `${outDir}.partial`;
  await rm(staging, { recursive: true, force: true });
  try {
    const config = join(staging, "config");
    await mkdir(join(config, "skills"), { recursive: true });
    await mkdir(join(config, "hooks"), { recursive: true });

    const skills: Record<string, unknown> = {};
    const mismatches: string[] = [];
    for (const [name, skill] of Object.entries(workflow.skills)) {
      if (skill === "built-in") {
        skills[name] = { kind: "built-in" };
        continue;
      }
      const dest = join(config, "skills", name);
      await source.fetch(skill, dest);
      const hash = await hashDir(dest);
      if (hash !== skill.hash) {
        mismatches.push(
          `skill ${name}: workflow pins hash ${skill.hash}, fetched ${hash}`,
        );
      }
      skills[name] = { kind: "fetched", ...skill, hash };
    }
    if (mismatches.length > 0) {
      throw new Error(`content hash mismatch\n${mismatches.join("\n")}`);
    }

    const listed = Object.keys(workflow.skills);
    await writeJson(
      join(config, "settings.json"),
      mergeSettings(base.settings, listed, [], []),
    );
    await copyFile(
      join(baseDir, "guard-bash.sh"),
      join(config, "hooks", "guard-bash.sh"),
    );

    for (const phase of workflow.phases) {
      const dir = join(staging, "phases", phase.name);
      await mkdir(dir, { recursive: true });
      const { settings, steering } = phaseConfig(base, workflow, phase);
      await writeJson(join(dir, "settings.json"), settings);
      await Bun.write(join(dir, "steering.md"), steering);
    }

    await writeJson(join(staging, "manifest.json"), {
      workflow: {
        name: workflow.name,
        harness: workflow.harness,
        sha256: Bun.CryptoHasher.hash("sha256", text, "hex"),
      },
      skills,
      base: { hash: base.hash },
      phases: workflow.phases.map(
        ({ name, prompt, model, effort, timeout }) => ({
          name,
          prompt,
          model,
          effort,
          timeout,
        }),
      ),
    });

    await rm(outDir, { recursive: true, force: true });
    await rename(staging, outDir);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
