import { basename, dirname, join } from "node:path";

/** Bundles the runner and everything it imports into one file that needs no node_modules. */
export async function buildRunner(outFile: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "runner.ts")],
    target: "bun",
    outdir: dirname(outFile),
    naming: basename(outFile),
  });
  if (!result.success) {
    throw new Error(
      `runner build failed:\n${result.logs.map((l) => l.message).join("\n")}`,
    );
  }
}
