import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundles } from "./bundles.ts";
import { call, type Fleet } from "./fleet.ts";
import {
  archiveDirOf,
  cantieri,
  GaraError,
  MAIN_SPRITE,
  parseGara,
} from "./gara.ts";
import { checkout, git, inspectRepo } from "./repo.ts";
import { buildRunner } from "./runner-build.ts";
import { listWorkOrders } from "./routine.ts";
import type { SkillSource } from "./source.ts";

interface LaunchSecrets {
  claudeTokenFile: string;
  spritesTokenFile: string;
  recipientFile: string;
}

export interface LaunchOptions {
  garaFile: string;
  /** The Collaudo checkout: its workflows, blueprints, base layer and code. */
  repoDir: string;
  fleet: Fleet;
  secrets: LaunchSecrets;
  source: SkillSource;
  now?: () => Date;
}

/** What the routine needs of Collaudo itself on the main Sprite. */
const SNAPSHOT_PATHS = ["src", "base", "assets", "package.json", "bun.lock"];
const PAGES_PORT = 8080;
const INSTALL_MS = 300_000;

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Hands a gara to Mr. Collaudo: builds everything on the laptop, ships one snapshot to the main
 * Sprite, pushes the secrets and starts the routine. Nothing reaches a Sprite until every check
 * on the laptop has passed.
 */
export async function launch(options: LaunchOptions): Promise<{
  gara: string;
  commit: string;
  cantieri: number;
}> {
  const { fleet, repoDir, secrets } = options;
  for (const file of [
    secrets.claudeTokenFile,
    secrets.spritesTokenFile,
    secrets.recipientFile,
  ]) {
    if (!(await Bun.file(file).exists())) {
      throw new Error(`secret file ${file} is missing`);
    }
  }
  const gara = parseGara(await Bun.file(options.garaFile).text());
  const archive = archiveDirOf(gara.name);
  const grid = cantieri(gara);
  const { commit, repo } = await inspectRepo(repoDir);

  const stage = await mkdtemp(join(tmpdir(), "collaudo-launch-"));
  try {
    const staged = join(stage, "archive");
    await mkdir(staged);
    await Bun.write(
      join(staged, "gara.yaml"),
      await Bun.file(options.garaFile).text(),
    );

    const blueprint = join(staged, "blueprint");
    const { name, tag } = gara.blueprint;
    try {
      await checkout(repoDir, tag, [`blueprints/${name}`], blueprint, 2);
    } catch {
      throw new GaraError([
        `blueprint: no ${name} at tag ${tag} in ${repoDir}`,
      ]);
    }

    const bundles = await buildBundles({
      workflows: gara.workflows,
      repoDir,
      outDir: join(staged, "bundles"),
      source: options.source,
    });
    await Bun.write(join(staged, "bundles.json"), json(bundles));
    await Bun.write(
      join(staged, "gara.json"),
      json({
        collaudo: { commit, repo },
        started_at: (options.now?.() ?? new Date()).toISOString(),
        ended_at: null,
        weekly_usage: null,
        torn_down: false,
        work_orders: await listWorkOrders(blueprint, gara.workOrders),
      }),
    );

    const code = join(stage, "code");
    const tracked = new Set(
      (await git(repoDir, "ls-tree", "--name-only", commit)).split("\n"),
    );
    await checkout(
      repoDir,
      commit,
      SNAPSHOT_PATHS.filter((path) => tracked.has(path)),
      code,
    );
    await buildRunner(join(code, "runner.js"));
    const snapshot = `snapshots/${commit}`;
    const bin = join(stage, "collaudo");
    await writeFile(
      bin,
      `#!/bin/sh\nexec bun "$HOME/${snapshot}/src/index.ts" "$@"\n`,
    );
    await chmod(bin, 0o755);

    if (!(await fleet.exists(MAIN_SPRITE))) {
      await fleet.create(MAIN_SPRITE, [MAIN_SPRITE]);
    }
    const taken = await fleet.exec(
      MAIN_SPRITE,
      ["bash", "-c", `test -e ${archive}`],
      { timeoutMs: 60_000 },
    );
    if (taken.code === 0) {
      throw new GaraError([`${gara.name} is already on ${MAIN_SPRITE}`]);
    }

    const ship = async (): Promise<void> => {
      await fleet.push(MAIN_SPRITE, staged, archive);
      await fleet.push(MAIN_SPRITE, code, snapshot);
      await fleet.push(MAIN_SPRITE, bin, "bin/collaudo", { mode: 0o755 });
      await call(
        fleet,
        MAIN_SPRITE,
        `cd ${snapshot} && bun install --frozen-lockfile --production`,
        INSTALL_MS,
      );

      await call(fleet, MAIN_SPRITE, "mkdir -p secrets && chmod 700 secrets");
      for (const [local, remote] of [
        [secrets.claudeTokenFile, "claude-token"],
        [secrets.spritesTokenFile, "sprites-token"],
        [secrets.recipientFile, "recipient"],
      ] as const) {
        await fleet.push(MAIN_SPRITE, local, `secrets/${remote}`, {
          mode: 0o600,
        });
      }

      await fleet.registerService(MAIN_SPRITE, {
        name: "pages",
        cmd: "bash",
        args: [
          "-c",
          `exec bun ${snapshot}/src/index.ts serve gare ${commit} ${PAGES_PORT}`,
        ],
        port: PAGES_PORT,
      });
      await fleet.registerService(MAIN_SPRITE, {
        name: "routine",
        cmd: "bash",
        args: ["-c", `exec bun ${snapshot}/src/index.ts routine ${gara.name}`],
      });
    };
    try {
      await ship();
    } catch (error) {
      await call(fleet, MAIN_SPRITE, `rm -rf ${archive}`).catch(() => {});
      throw error;
    }
    return { gara: gara.name, commit, cantieri: grid.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
