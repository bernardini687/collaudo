import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchedSkill } from "./workflow.ts";

export interface SkillSource {
  /** Copies the skill's directory at its pinned commit into `dest`. */
  fetch(skill: Omit<FetchedSkill, "hash">, dest: string): Promise<void>;
}

export const codeload: SkillSource = {
  async fetch({ source, commit, path }, dest) {
    const response = await fetch(
      `https://codeload.github.com/${source}/tar.gz/${commit}`,
    );
    if (!response.ok)
      throw new Error(`codeload ${source}@${commit}: HTTP ${response.status}`);
    const tmp = await mkdtemp(join(tmpdir(), "collaudo-codeload-"));
    try {
      const tar = Bun.spawn(
        ["tar", "xz", "-C", tmp, "--strip-components", "1"],
        {
          stdin: new Uint8Array(await response.arrayBuffer()),
        },
      );
      if ((await tar.exited) !== 0)
        throw new Error(`codeload ${source}@${commit}: tar failed`);
      await cp(join(tmp, path), dest, { recursive: true });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  },
};

/** Reads skills from `<root>/<source>/<commit>/<path>`. */
export function localSource(root: string): SkillSource {
  return {
    async fetch({ source, commit, path }, dest) {
      await cp(join(root, source, commit, path), dest, { recursive: true });
    },
  };
}
