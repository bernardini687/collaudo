import { join } from "node:path";
import { launch } from "./launch.ts";
import { terminalProgress } from "./progress.ts";
import { routineCommand } from "./routine-main.ts";
import { codeload } from "./source.ts";
import { spritesFleet } from "./sprites.ts";
import { status } from "./status.ts";
import { teardown, teardownAll } from "./teardown.ts";

export const GARA_USAGE = `collaudo launch <gara.yaml> [--claude-token-file f] [--sprites-token-file f] [--recipient-file f]
  collaudo status <gara> [--sprites-token-file f]
  collaudo teardown <gara>|--all [--force] [--sprites-token-file f]
  collaudo routine <gara>   (runs on the main Sprite)`;

const REPO = join(import.meta.dir, "..");
/** The author keeps the secrets in the git-ignored `.scratch/`; each flag overrides one. */
const SECRETS = join(REPO, ".scratch");
/** The local, incremental backup of every gara: teardowns add to it, launch puts it back. */
const BACKUP_DIR = join(SECRETS, "gare");

const usage = () => new Error(`Usage: ${GARA_USAGE}`);

/** The commands that act on a gara. Returns false for a command that isn't one of them. */
export async function garaCommand(args: string[]): Promise<boolean> {
  const [command, target] = args;
  if (
    command !== "launch" &&
    command !== "status" &&
    command !== "teardown" &&
    command !== "routine"
  ) {
    return false;
  }
  const named =
    target === undefined || target.startsWith("--") ? undefined : target;
  const flag = (name: string, fallback: string): string => {
    const at = args.indexOf(`--${name}`);
    if (at === -1) return join(SECRETS, fallback);
    const file = args[at + 1];
    if (file === undefined || file.startsWith("--")) {
      throw new Error(`--${name} needs a file\nUsage: ${GARA_USAGE}`);
    }
    return file;
  };
  const spritesTokenFile = flag("sprites-token-file", "sprites-token");
  const fleet = () =>
    Bun.file(spritesTokenFile)
      .text()
      .then((token) => spritesFleet({ token: token.trim() }));
  const teardownOptions = {
    backupDir: BACKUP_DIR,
    force: args.includes("--force"),
  };

  if (command === "teardown" && args.includes("--all")) {
    if (named !== undefined) throw usage();
    const destroyed = await teardownAll(await fleet(), teardownOptions);
    console.log(
      `${destroyed.length} Sprites destroyed, the main one included; gare backed up to ${BACKUP_DIR}`,
    );
    return true;
  }
  if (named === undefined) throw usage();

  switch (command) {
    case "launch": {
      const result = await launch({
        garaFile: named,
        repoDir: REPO,
        fleet: await fleet(),
        secrets: {
          claudeTokenFile: flag("claude-token-file", "claude-token"),
          spritesTokenFile,
          recipientFile: flag("recipient-file", "recipient"),
        },
        source: codeload,
        backupDir: BACKUP_DIR,
        progress: terminalProgress(),
      });
      console.log(
        `launched ${result.gara}: ${result.cantieri} cantieri, Collaudo ${result.commit.slice(0, 7)}\ncheck on it with: collaudo status ${result.gara}`,
      );
      return true;
    }
    case "status":
      process.stdout.write(await status(await fleet(), named));
      return true;
    case "teardown": {
      const destroyed = await teardown(await fleet(), named, teardownOptions);
      console.log(
        `${named}: ${destroyed.length} workers destroyed, apps torn down; gare backed up to ${BACKUP_DIR}`,
      );
      return true;
    }
    case "routine":
      await routineCommand(named);
      return true;
    default:
      return false;
  }
}
