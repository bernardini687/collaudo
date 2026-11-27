import { join } from "node:path";
import { loadBase, phaseConfig } from "./base.ts";
import { buildBundle } from "./build.ts";
import type { Gara } from "./gara.ts";
import { hashDir } from "./hash.ts";
import type { SkillSource } from "./source.ts";
import { parseWorkflow } from "./workflow.ts";

/**
 * Validates and builds every workflow of a gara, once, into `<outDir>/<name>`. Each workflow's
 * phases are checked before its skills are fetched. Returns
 * each bundle's hash with the base layer's hash beside it. Workflow files are the repo's.
 */
export async function buildBundles(options: {
  workflows: Gara["workflows"];
  repoDir: string;
  outDir: string;
  source: SkillSource;
}): Promise<Record<string, { hash: string; base_hash: string }>> {
  const baseDir = join(options.repoDir, "base");
  const base = await loadBase(baseDir);
  const bundles: Record<string, { hash: string; base_hash: string }> = {};
  for (const workflow of options.workflows) {
    const workflowFile = join(options.repoDir, workflow.file);
    const parsed = parseWorkflow(await Bun.file(workflowFile).text());
    for (const phase of parsed.phases) phaseConfig(base, parsed, phase);
    const outDir = join(options.outDir, workflow.name);
    await buildBundle({
      workflowFile,
      outDir,
      source: options.source,
      baseDir,
    });
    bundles[workflow.name] = {
      hash: await hashDir(outDir),
      base_hash: base.hash,
    };
  }
  return bundles;
}
