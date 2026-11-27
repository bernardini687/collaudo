import { readdir } from "node:fs/promises";
import { join } from "node:path";

export async function hashDir(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .toSorted();
  const hasher = new Bun.CryptoHasher("sha256");
  for (const file of files) {
    hasher.update(file);
    hasher.update("\0");
    hasher.update(await Bun.file(join(dir, file)).bytes());
    hasher.update("\0");
  }
  return hasher.digest("hex");
}
