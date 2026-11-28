import { basename, dirname, join } from "node:path";

async function bundle(
  entrypoint: string,
  outFile: string,
  external: string[],
): Promise<void> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    target: "bun",
    outdir: dirname(outFile),
    naming: basename(outFile),
    external,
  });
  if (!result.success) {
    throw new Error(
      `${basename(outFile)} build failed:\n${result.logs.map((l) => l.message).join("\n")}`,
    );
  }
}

/** Bundles the runner and everything it imports into one file that needs no node_modules. */
export const buildRunner = (outFile: string): Promise<void> =>
  bundle(join(import.meta.dir, "runner.ts"), outFile, []);

/**
 * Bundles the hidden suite into one file. Playwright stays outside it: the worker resolves it from
 * the `node_modules` beside the file.
 */
export const buildSuite = (outFile: string): Promise<void> =>
  bundle(join(import.meta.dir, "suite", "cli.ts"), outFile, ["playwright"]);
