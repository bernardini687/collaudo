import { join } from "node:path";
import { call, type Fleet } from "./fleet.ts";

/** Where a worker keeps Playwright; the hidden suite resolves it from here at the collaudo. */
export const WORKER_MODULES = "collaudo/node_modules";
const PACKAGES = ["playwright", "playwright-core"];
const INSTALL_MS = 600_000;

/**
 * Gives a worker the same Chromium whatever its impresa: Playwright installs it with the system
 * libraries it needs, and `chromium` on the PATH points at it.
 */
export async function installBrowser(
  fleet: Fleet,
  sprite: string,
  nodeModulesDir: string,
): Promise<void> {
  await Promise.all(
    PACKAGES.map((name) =>
      fleet.push(
        sprite,
        join(nodeModulesDir, name),
        `${WORKER_MODULES}/${name}`,
      ),
    ),
  );
  await call(
    fleet,
    sprite,
    `node ${WORKER_MODULES}/playwright/cli.js install --with-deps chromium && mkdir -p .local/bin && ln -sf "$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | head -n 1)" .local/bin/chromium`,
    INSTALL_MS,
  );
}
