import { join } from "node:path";
import { archiveDirOf, parseGara } from "./gara.ts";
import { gatewayMailer } from "./gateway-mailer.ts";
import { startHeartbeat } from "./heartbeat.ts";
import { parseState, runGara } from "./routine.ts";
import { spritesFleet } from "./sprites.ts";

const INBOX = "mr.collaudo@agentmail.to";
const SNAPSHOT_ROOT = join(import.meta.dir, "..");

/** Records why the routine stopped, where `collaudo status` reads it. */
async function recordError(archiveDir: string, error: unknown): Promise<void> {
  const file = join(archiveDir, "state.json");
  const state = parseState(
    (await Bun.file(file)
      .text()
      .catch(() => "")) || "{}",
  );
  state.error = error instanceof Error ? error.message : String(error);
  await Bun.write(file, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Mr. Collaudo's routine, run as a Service on the main Sprite from the snapshot launch shipped:
 * it holds a Task all night, takes the gara in `gare/<name>` through to the morning email, and
 * stops its own Service when it is done so a restart never reruns a finished gara.
 */
export async function routineCommand(name: string): Promise<void> {
  const home = process.env["HOME"] ?? "";
  const archiveDir = join(home, archiveDirOf(name));
  const secrets = join(home, "secrets");
  const gara = parseGara(await Bun.file(join(archiveDir, "gara.yaml")).text());
  const token = (await Bun.file(join(secrets, "sprites-token")).text()).trim();

  const spriteEnv = Bun.which("sprite-env");
  if (spriteEnv === null) {
    throw new Error(
      "sprite-env is missing, so nothing would hold the main Sprite awake overnight",
    );
  }
  const release = await startHeartbeat({
    task: "routine",
    command: spriteEnv,
    intervalMs: 60_000,
  });
  try {
    await runGara({
      gara,
      bundles: Object.fromEntries(
        gara.workflows.map((w) => [
          w.name,
          join(archiveDir, "bundles", w.name),
        ]),
      ),
      blueprintDir: join(archiveDir, "blueprint"),
      archiveDir,
      fleet: spritesFleet({ token }),
      runnerFile: join(SNAPSHOT_ROOT, "runner.js"),
      claudeTokenFile: join(secrets, "claude-token"),
      email: {
        mailer: gatewayMailer({ inbox: INBOX }),
        recipientFile: join(secrets, "recipient"),
      },
    });
  } catch (error) {
    await recordError(archiveDir, error);
    throw error;
  } finally {
    await release();
    await Bun.spawn([spriteEnv, "services", "stop", "routine"], {
      stdout: "ignore",
      stderr: "ignore",
    }).exited;
  }
}
