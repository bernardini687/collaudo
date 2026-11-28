import { foldStories } from "./fold.ts";
import { runSuite } from "./run.ts";

export const SUITE_USAGE =
  "collaudo suite <base-url> [--token <token>] [--out <results.json>]";

export async function suiteCommand(args: string[]): Promise<void> {
  const flag = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const baseUrl = args[0];
  if (baseUrl === undefined || baseUrl.startsWith("--")) {
    throw new Error(`Usage: ${SUITE_USAGE}`);
  }
  const token = flag("--token");
  const out = flag("--out");
  const results = await runSuite({
    baseUrl,
    ...(token === undefined ? {} : { token }),
  });
  if (out !== undefined) await Bun.write(out, JSON.stringify(results, null, 2));
  for (const [story, state] of foldStories(results)) {
    console.log(`story ${story}: ${state}`);
  }
}

if (import.meta.main) {
  try {
    await suiteCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
