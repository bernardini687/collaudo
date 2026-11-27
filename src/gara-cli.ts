import { join } from "node:path";
import { launch } from "./launch.ts";
import { routineCommand } from "./routine-main.ts";
import { codeload } from "./source.ts";
import { spritesFleet } from "./sprites.ts";
import { status } from "./status.ts";
import { teardown } from "./teardown.ts";

export const GARA_USAGE = `collaudo launch <gara.yaml> [--claude-token-file f] [--sprites-token-file f] [--recipient-file f]
  collaudo status <gara> [--sprites-token-file f]
  collaudo teardown <gara> [--force] [--sprites-token-file f]
  collaudo routine <gara>   (runs on the main Sprite)`;

const REPO = join(import.meta.dir, "..");
/** The author keeps the secrets in the git-ignored `.scratch/`; each flag overrides one. */
const SECRETS = join(REPO, ".scratch");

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
  if (target === undefined || target.startsWith("--")) {
    throw new Error(`Usage: ${GARA_USAGE}`);
  }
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

  switch (command) {
    case "launch": {
      const result = await launch({
        garaFile: target,
        repoDir: REPO,
        fleet: await fleet(),
        secrets: {
          claudeTokenFile: flag("claude-token-file", "claude-token"),
          spritesTokenFile,
          recipientFile: flag("recipient-file", "recipient"),
        },
        source: codeload,
      });
      console.log(
        `launched ${result.gara}: ${result.cantieri} cantieri, Collaudo ${result.commit.slice(0, 7)}\ncheck on it with: collaudo status ${result.gara}`,
      );
      return true;
    }
    case "status":
      process.stdout.write(await status(await fleet(), target));
      return true;
    case "teardown": {
      const destroyed = await teardown(await fleet(), target, {
        force: args.includes("--force"),
      });
      console.log(
        `${target}: ${destroyed.length} workers destroyed, apps torn down`,
      );
      return true;
    }
    case "routine":
      await routineCommand(target);
      return true;
    default:
      return false;
  }
}
