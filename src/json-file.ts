import type { BunFile } from "bun";

/** Writes a value as indented JSON with a trailing newline. */
export const writeJson = (
  destination: string | BunFile,
  value: unknown,
): Promise<number> =>
  Bun.write(destination, `${JSON.stringify(value, null, 2)}\n`);
