import { loadBase, phaseConfig } from "./base.ts";
import type { Workflow } from "./workflow.ts";

export async function renderWorkflow(
  workflow: Workflow,
  baseDir?: string,
): Promise<string> {
  const base = await loadBase(baseDir);
  return workflow.phases
    .map((phase) => {
      const { settings, steering } = phaseConfig(base, workflow, phase);
      return [
        `=== phase: ${phase.name} (${phase.model}, effort ${phase.effort}, timeout ${phase.timeout}) ===`,
        "--- prompt ---",
        phase.prompt,
        "--- steering ---",
        steering.trimEnd(),
        "--- settings ---",
        JSON.stringify(settings, null, 2),
      ].join("\n");
    })
    .join("\n\n");
}
