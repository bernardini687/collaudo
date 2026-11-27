#!/usr/bin/env bun
import { buildBundle } from "./build.ts";
import { renderWorkflow } from "./render.ts";
import { codeload } from "./source.ts";
import { parseWorkflow, WorkflowError } from "./workflow.ts";

const USAGE = `Usage:
  collaudo validate <workflow.yaml>
  collaudo render <workflow.yaml>
  collaudo build <workflow.yaml> <out-dir>`;

async function main(args: string[]): Promise<void> {
  const [command, file, out] = args;
  if (command === undefined || file === undefined) throw new Error(USAGE);
  const text = await Bun.file(file).text();
  switch (command) {
    case "validate": {
      const workflow = parseWorkflow(text);
      console.log(`${file}: valid (${workflow.phases.length} phases)`);
      return;
    }
    case "render":
      console.log(await renderWorkflow(parseWorkflow(text)));
      return;
    case "build": {
      if (out === undefined) throw new Error(USAGE);
      await buildBundle({ workflowFile: file, outDir: out, source: codeload });
      console.log(`bundle written to ${out}`);
      return;
    }
    default:
      throw new Error(USAGE);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof WorkflowError) {
    console.error(
      `invalid workflow:\n${error.problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exit(1);
}
