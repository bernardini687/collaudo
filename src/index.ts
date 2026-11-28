#!/usr/bin/env bun
import { buildBundle } from "./build.ts";
import { GARA_USAGE, garaCommand } from "./gara-cli.ts";
import { renderWorkflow } from "./render.ts";
import { buildRunner } from "./worker-scripts.ts";
import { servePages } from "./serve.ts";
import { codeload } from "./source.ts";
import { suiteCommand, SUITE_USAGE } from "./suite/cli.ts";
import { parseWorkflow, WorkflowError } from "./workflow.ts";

const USAGE = `Usage:
  collaudo validate <workflow.yaml>
  collaudo render <workflow.yaml>
  collaudo build <workflow.yaml> <out-dir>
  collaudo build-runner <out-file>
  collaudo serve <gare-dir> <commit> [port]
  ${SUITE_USAGE}
  ${GARA_USAGE}`;

async function main(args: string[]): Promise<void> {
  const [command, file, out] = args;
  if (command === "suite") {
    await suiteCommand(args.slice(1));
    return;
  }
  if (await garaCommand(args)) return;
  if (command === undefined || file === undefined) throw new Error(USAGE);
  switch (command) {
    case "validate": {
      const workflow = parseWorkflow(await Bun.file(file).text());
      console.log(`${file}: valid (${workflow.phases.length} phases)`);
      return;
    }
    case "render":
      console.log(
        await renderWorkflow(parseWorkflow(await Bun.file(file).text())),
      );
      return;
    case "build": {
      if (out === undefined) throw new Error(USAGE);
      await buildBundle({ workflowFile: file, outDir: out, source: codeload });
      console.log(`bundle written to ${out}`);
      return;
    }
    case "build-runner":
      await buildRunner(file);
      console.log(`runner written to ${file}`);
      return;
    case "serve": {
      if (out === undefined) throw new Error(USAGE);
      const port = Number(args[3] ?? 8080);
      if (!Number.isInteger(port) || port < 0 || port > 65_535)
        throw new Error(USAGE);
      const server = servePages({ root: file, commit: out }, port);
      console.log(`serving ${file} on port ${server.port}`);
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
