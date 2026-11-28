import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ExecError, SpritesClient } from "@fly/sprites";
import {
  CALL_MS,
  call,
  type ExecOptions,
  type ExecResult,
  type FetchResult,
  type Fleet,
  shellQuote,
} from "./fleet.ts";
import { SPRITE_PREFIX } from "./gara.ts";
import { run as runLocal } from "./repo.ts";

/**
 * The slice of `@fly/sprites` the adapter uses. It is declared here so a test can stand in for
 * the SDK, and so nothing here can hold a whole `Sprite` object: it embeds the token.
 */
export interface SpritesApi {
  createSprite(
    name: string,
    options: { waitForCapacity: boolean },
  ): Promise<unknown>;
  sprite(name: string): {
    execFile(
      file: string,
      args: string[],
      options: { cwd: string; signal: AbortSignal },
    ): Promise<{
      stdout: string | Buffer;
      stderr: string | Buffer;
      exitCode: number;
    }>;
    filesystem(workingDir: string): {
      writeFile(
        path: string,
        data: Buffer,
        options?: { mode?: number },
      ): Promise<void>;
      readFile(path: string, encoding: null): Promise<Buffer>;
    };
    createService(
      name: string,
      config: {
        cmd: string;
        args: string[];
        dir: string;
        httpPort?: number;
      },
      duration: string,
    ): Promise<{ next(): Promise<unknown> }>;
    updateURLSettings(settings: { auth: string }): Promise<void>;
    listServices(): Promise<{ name: string; state?: { status: string } }[]>;
    deleteService(name: string): Promise<void>;
  };
  getSprite(
    name: string,
  ): Promise<{ url?: string | undefined; lastWarmingAt?: Date | undefined }>;
  deleteSprite(name: string): Promise<void>;
  listAllSprites(prefix: string): Promise<{ name: string }[]>;
}

export interface SpritesFleetOptions {
  /** The org token, scoped by name prefix. */
  token: string;
  client?: SpritesApi;
  /** The Sprite's home directory, where every remote path and every command starts. */
  home?: string;
  /** What an API call may take; file transfers and creation get longer. */
  callMs?: number;
}

const SPRITE_HOME = "/home/sprite";
const TRANSFER_DIR = ".collaudo-transfer";
const SERVICE_DIR = ".collaudo-services";
/** Creation may wait for capacity; transfers move whole bundles. */
const CREATE_MS = 150_000;
const TRANSFER_MS = 300_000;
const SERVICE_START = "2s";

/** Keeps `~/bin` first, where launch ships the `collaudo` command. */
const BIN_FIRST = 'export PATH="$HOME/bin:$PATH"';
const WRAPPER = `${BIN_FIRST}; exec "$@"`;

const localTar = (args: string[], stdin?: Buffer): Promise<Buffer> =>
  runLocal(["tar", ...args], {
    env: { COPYFILE_DISABLE: "1" },
    ...(stdin === undefined ? {} : { stdin }),
  });

const named = (name: string): string => {
  if (!name.startsWith(SPRITE_PREFIX)) {
    throw new Error(
      `refusing to act on "${name}": Sprite names must start with ${SPRITE_PREFIX}`,
    );
  }
  return name;
};

const transferName = (): string => `${TRANSFER_DIR}/${crypto.randomUUID()}.tar`;

const scriptOf = (service: string): string => `${SERVICE_DIR}/${service}.sh`;

/** The production fleet: every operation of the routine on a real Sprite, through the SDK. */
export function spritesFleet(options: SpritesFleetOptions): Fleet {
  const { token } = options;
  const client: SpritesApi = options.client ?? new SpritesClient(token);
  const home = options.home ?? SPRITE_HOME;
  const callMs = options.callMs ?? CALL_MS;

  const scrub = (error: unknown): Error =>
    new Error(
      (error instanceof Error ? error.message : String(error)).replaceAll(
        token,
        "[token]",
      ),
    );

  async function limited<T>(
    what: string,
    ms: number,
    run: () => Promise<T>,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${what} timed out after ${ms} ms`));
      }, ms);
    });
    try {
      return await Promise.race([run(), deadline]);
    } catch (error) {
      throw scrub(error);
    } finally {
      clearTimeout(timer);
    }
  }

  const remote = (path: string): string =>
    path.startsWith("/") ? path : join(home, path);

  async function exec(
    name: string,
    cmd: string[],
    { timeoutMs }: ExecOptions,
  ): Promise<ExecResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("timeout");
      }, timeoutMs);
    });
    const run = client
      .sprite(named(name))
      .execFile("bash", ["-c", WRAPPER, "collaudo-exec", ...cmd], {
        cwd: home,
        signal: controller.signal,
      })
      .then(
        (r): ExecResult => ({
          code: r.exitCode,
          stdout: String(r.stdout),
          stderr: String(r.stderr),
          timedOut: false,
        }),
        (error: unknown): ExecResult => {
          if (error instanceof ExecError) {
            return {
              code: error.exitCode,
              stdout: String(error.stdout),
              stderr: String(error.stderr),
              timedOut: false,
            };
          }
          throw scrub(error);
        },
      );
    try {
      const outcome = await Promise.race([run, deadline]);
      if (outcome !== "timeout") return outcome;
      run.catch(() => {});
      return { code: -1, stdout: "", stderr: "", timedOut: true };
    } catch (error) {
      if (controller.signal.aborted) {
        return { code: -1, stdout: "", stderr: "", timedOut: true };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const sh = (name: string, script: string): Promise<ExecResult> =>
    exec(name, ["bash", "-c", script], { timeoutMs: callMs });

  const shOrThrow = (name: string, script: string): Promise<string> =>
    call(fleet, name, script, callMs);

  async function write(
    name: string,
    path: string,
    data: Buffer,
    mode?: number,
  ): Promise<void> {
    await limited(`writing ${path} on ${name}`, TRANSFER_MS, () =>
      client
        .sprite(named(name))
        .filesystem(home)
        .writeFile(remote(path), data, mode === undefined ? {} : { mode }),
    );
  }

  const read = (name: string, path: string): Promise<Buffer> =>
    limited(`reading ${path} from ${name}`, TRANSFER_MS, () =>
      client.sprite(named(name)).filesystem(home).readFile(remote(path), null),
    );

  const info = (name: string) =>
    limited(`reading ${name}`, callMs, () => client.getSprite(named(name)));

  async function access(name: string): Promise<{ url: string; token: string }> {
    const { url } = await info(name);
    if (url === undefined) throw new Error(`${name} has no URL`);
    return { url, token };
  }

  async function urlOf(name: string): Promise<string> {
    let url = urls.get(name);
    if (url === undefined) {
      url = (await access(name)).url;
      urls.set(name, url);
    }
    return url;
  }

  /** Deletes the Service if it is there; its script stays. */
  async function deleteService(name: string, service: string): Promise<void> {
    const sprite = client.sprite(named(name));
    await limited(
      `deleting Service ${service} on ${name}`,
      callMs,
      async () => {
        const present = await sprite.listServices();
        if (present.some((s) => s.name === service)) {
          await sprite.deleteService(service);
        }
      },
    );
  }

  /** A Sprite keeps its URL, so polling an app asks the API for it once. */
  const urls = new Map<string, string>();

  const fleet: Fleet = {
    async create(name) {
      named(name);
      await limited(`creating ${name}`, CREATE_MS, () =>
        client.createSprite(name, { waitForCapacity: true }),
      );
    },

    async exists(name) {
      named(name);
      const found = await limited(`listing ${name}`, callMs, () =>
        client.listAllSprites(name),
      );
      return found.some((sprite) => sprite.name === name);
    },

    async list() {
      const found = await limited("listing Sprites", callMs, () =>
        client.listAllSprites(SPRITE_PREFIX),
      );
      return found.map((sprite) => sprite.name);
    },

    exec,

    async push(name, local, remotePath, pushOptions = {}) {
      named(name);
      if ((await stat(local)).isDirectory()) {
        const tmp = transferName();
        await write(name, tmp, await localTar(["-cf", "-", "-C", local, "."]));
        await shOrThrow(
          name,
          `mkdir -p ${shellQuote(remotePath)} && tar -xf ${shellQuote(tmp)} -C ${shellQuote(remotePath)}; code=$?; rm -f ${shellQuote(tmp)}; exit $code`,
        );
        return;
      }
      await write(
        name,
        remotePath,
        Buffer.from(await Bun.file(local).arrayBuffer()),
        pushOptions.mode,
      );
    },

    async pull(name, remotePath, local) {
      named(name);
      const isDirectory =
        (await sh(name, `test -d ${shellQuote(remotePath)}`)).code === 0;
      if (!isDirectory) {
        await mkdir(dirname(local), { recursive: true });
        await Bun.write(local, await read(name, remotePath));
        return;
      }
      const tmp = transferName();
      await shOrThrow(
        name,
        `mkdir -p ${TRANSFER_DIR} && tar -cf ${shellQuote(tmp)} -C ${shellQuote(remotePath)} .`,
      );
      try {
        const tar = await read(name, tmp);
        await mkdir(local, { recursive: true });
        await localTar(["-xf", "-", "-C", local], tar);
      } finally {
        await sh(name, `rm -f ${shellQuote(tmp)}`).catch(() => {});
      }
    },

    async registerService(name, service) {
      // Creating over a Service only updates its definition: the old process keeps running, or stays dead.
      await deleteService(name, service.name);
      const script = scriptOf(service.name);
      const body = [
        "#!/bin/bash",
        BIN_FIRST,
        `exec ${[service.cmd, ...service.args].map((w) => shellQuote(w)).join(" ")}`,
        "",
      ].join("\n");
      await write(name, script, Buffer.from(body), 0o755);
      await limited(
        `registering ${service.name} on ${name}`,
        callMs,
        async () => {
          const stream = await client.sprite(name).createService(
            service.name,
            {
              cmd: "bash",
              args: [remote(script)],
              dir: home,
              ...(service.port === undefined ? {} : { httpPort: service.port }),
            },
            SERVICE_START,
          );
          while ((await stream.next()) !== null) {
            // The stream ends once the Service has started.
          }
        },
      );
    },

    async services(name) {
      const found = await limited(`listing Services on ${name}`, callMs, () =>
        client.sprite(named(name)).listServices(),
      );
      return found.map(({ name: service, state }) => ({
        name: service,
        up: state?.status === "running" || state?.status === "starting",
      }));
    },

    async removeService(name, service) {
      await deleteService(name, service);
      await shOrThrow(name, `rm -f ${shellQuote(scriptOf(service))}`);
    },

    async setUrlAuth(name, auth) {
      await limited(`setting URL auth of ${name}`, callMs, () =>
        client.sprite(named(name)).updateURLSettings({ auth }),
      );
    },

    async fetchUrl(name, path, { timeoutMs }): Promise<FetchResult> {
      const url = await urlOf(name);
      try {
        const response = await fetch(`${url.replace(/\/$/u, "")}${path}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        return { status: response.status, body: await response.text() };
      } catch (error) {
        throw scrub(error);
      }
    },

    async opensWithoutToken(name, { timeoutMs }) {
      const response = await fetch(await urlOf(name), {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel();
      const login = /sprites\.dev\/auth/u.test(
        response.headers.get("location") ?? "",
      );
      return !login && response.status !== 401 && response.status !== 403;
    },

    access,

    async liveness(name) {
      return { lastWarmingAt: (await info(name)).lastWarmingAt };
    },

    async destroy(name) {
      urls.delete(name);
      await limited(`destroying ${name}`, callMs, () =>
        client.deleteSprite(named(name)),
      );
    },
  };
  return fleet;
}
