import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restoreMissingGare } from "./backup.ts";
import { buildBundles } from "./bundles.ts";
import { CALL_MS, call, type Fleet } from "./fleet.ts";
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
import { routineServiceOf, runningGare } from "./routine-service.ts";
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
  /** The local backup of gare; launch puts back every one the main Sprite lacks. */
  backupDir: string;
  now?: () => Date;
}

/** What the routine needs of Collaudo itself on the main Sprite. */
const SNAPSHOT_PATHS = ["src", "base", "assets", "package.json", "bun.lock"];
const PAGES_PORT = 8080;
const INSTALL_MS = 300_000;
const SCC_URL =
  "https://github.com/boyter/scc/releases/download/v4.1.0/scc_Linux_x86_64.tar.gz";

/** The size count and the hidden suite run on the main Sprite: it needs `scc` and Chromium. */
const provisionTools = (snapshot: string) =>
  `mkdir -p bin && (command -v scc >/dev/null || curl -fsSL ${SCC_URL} | tar -xz -C bin scc) && cd ${snapshot} && bunx playwright install --with-deps chromium`;

const writeJson = (path: string, value: unknown) =>
  Bun.write(path, `${JSON.stringify(value, null, 2)}\n`);

/** Like `Promise.all`, but waits for every operation, so a rollback never races one still running. */
async function settled(operations: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(operations)).find(
    (r) => r.status === "rejected",
  );
  if (failed !== undefined) throw failed.reason;
}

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
  const secretFiles = [
    [secrets.claudeTokenFile, "claude-token"],
    [secrets.spritesTokenFile, "sprites-token"],
    [secrets.recipientFile, "recipient"],
  ] as const;
  for (const [file] of secretFiles) {
    if (!(await Bun.file(file).exists())) {
      throw new Error(`secret file ${file} is missing`);
    }
  }
  const config = await Bun.file(options.garaFile).text();
  const gara = parseGara(config);
  const archive = archiveDirOf(gara.name);
  const grid = cantieri(gara);
  const { commit, repo } = await inspectRepo(repoDir);

  const stage = await mkdtemp(join(tmpdir(), "collaudo-launch-"));
  try {
    const staged = join(stage, "archive");
    await mkdir(staged);
    await Bun.write(join(staged, "gara.yaml"), config);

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
    await writeJson(join(staged, "bundles.json"), bundles);
    await writeJson(join(staged, "gara.json"), {
      collaudo: { commit, repo },
      started_at: (options.now?.() ?? new Date()).toISOString(),
      ended_at: null,
      weekly_usage: null,
      torn_down: false,
      work_orders: await listWorkOrders(blueprint, gara.workOrders),
    });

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
    const [running] = await runningGare(fleet);
    if (running !== undefined) {
      throw new GaraError([
        `${running} is still running on ${MAIN_SPRITE}: launch once it has finished`,
      ]);
    }
    await restoreMissingGare(fleet, options.backupDir);
    const taken = await fleet.exec(
      MAIN_SPRITE,
      ["bash", "-c", `test -e ${archive}`],
      { timeoutMs: CALL_MS },
    );
    if (taken.code === 0) {
      throw new GaraError([`${gara.name} is already on ${MAIN_SPRITE}`]);
    }

    const ship = async (): Promise<void> => {
      await settled([
        fleet.push(MAIN_SPRITE, staged, archive),
        fleet.push(MAIN_SPRITE, code, snapshot),
        fleet.push(MAIN_SPRITE, bin, "bin/collaudo", { mode: 0o755 }),
      ]);
      await settled([
        call(
          fleet,
          MAIN_SPRITE,
          `cd ${snapshot} && bun install --frozen-lockfile --production`,
          INSTALL_MS,
        ).then(() =>
          call(fleet, MAIN_SPRITE, provisionTools(snapshot), INSTALL_MS),
        ),
        call(fleet, MAIN_SPRITE, "mkdir -p secrets && chmod 700 secrets").then(
          () =>
            settled(
              secretFiles.map(([local, remote]) =>
                fleet.push(MAIN_SPRITE, local, `secrets/${remote}`, {
                  mode: 0o600,
                }),
              ),
            ),
        ),
      ]);

      const index = `${snapshot}/src/index.ts`;
      await fleet.registerService(MAIN_SPRITE, {
        name: "pages",
        cmd: "bun",
        args: [index, "serve", "gare", commit, String(PAGES_PORT)],
        port: PAGES_PORT,
      });
      await fleet.setUrlAuth(MAIN_SPRITE, "public");
      await fleet.registerService(MAIN_SPRITE, {
        name: routineServiceOf(gara.name),
        cmd: "bun",
        args: [index, "routine", gara.name],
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
