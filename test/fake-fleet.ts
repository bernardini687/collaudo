import { chmod, cp, mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ExecOptions,
  type ExecResult,
  type Fleet,
  type FetchResult,
  CALL_MS,
} from "../src/fleet.ts";
import { MAIN_SPRITE, SPRITE_PREFIX } from "../src/gara.ts";
import { routineServiceOf } from "../src/routine-service.ts";

interface FakeSprite {
  home: string;
  token: string;
  isPublic: boolean;
  services: {
    name: string;
    proc: Bun.Subprocess;
    port: number | undefined;
  }[];
  server: Bun.Server<undefined>;
  lastWarmingAt: Date | undefined;
  /** A wedged Sprite answers nothing: its calls time out or fail. */
  wedged: boolean;
}

/** Stops a Service and whatever it started, as a Sprite does. */
function killGroup(proc: Bun.Subprocess): void {
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

/** Each "Sprite" is a home directory with processes and a localhost URL that checks a bearer token. */
export class FakeFleet implements Fleet {
  readonly #root: string;
  readonly #env: Record<string, string>;
  readonly #sprites = new Map<string, FakeSprite>();
  readonly #wedges = new Map<
    string,
    { when: (cmd: string[]) => boolean; times: number }
  >();

  /**
   * Browser installs reach the internet, so they are recorded and not run: the Sprites use the
   * host's browsers, from the PLAYWRIGHT_BROWSERS_PATH the fleet is given.
   */
  readonly browserInstalls: string[] = [];

  /** What a call to a wedged Sprite costs in time: its whole timeout. Tests point it at their clock. */
  hang: (ms: number) => Promise<void> = () => Promise.resolve();

  constructor(root: string, env: Record<string, string> = {}) {
    this.#root = root;
    this.#env = env;
  }

  #sprite(name: string): FakeSprite {
    const sprite = this.#sprites.get(name);
    if (sprite === undefined) throw new Error(`no Sprite named ${name}`);
    return sprite;
  }

  /** The environment of a process on a Sprite: the fake's own PATH comes first. */
  #envWith(extra: Record<string, string>): Record<string, string | undefined> {
    return {
      ...process.env,
      ...this.#env,
      PATH: `${this.#env["PATH"] ?? ""}:${process.env["PATH"] ?? ""}`,
      ...extra,
    };
  }

  /**
   * Fault injection: the Sprite wedges when it is asked to run a command that `when` accepts, and
   * that command is not run. A Sprite made again under the same name wedges the same way, up to
   * `times` wedges in all.
   */
  wedgeWhen(name: string, when: (cmd: string[]) => boolean, times = 1): void {
    this.#wedges.set(name, { when, times });
  }

  /** A call to a wedged Sprite takes a minute, then fails. */
  async #live(name: string): Promise<FakeSprite> {
    const sprite = this.#sprite(name);
    if (sprite.wedged) {
      await this.hang(CALL_MS);
      throw new Error(`${name} is wedged`);
    }
    return sprite;
  }

  home(name: string): string {
    return this.#sprite(name).home;
  }

  names(): string[] {
    return [...this.#sprites.keys()];
  }

  list(): Promise<string[]> {
    return Promise.resolve(this.names());
  }

  exists(name: string): Promise<boolean> {
    return Promise.resolve(this.#sprites.has(name));
  }

  async create(name: string): Promise<void> {
    if (!name.startsWith(SPRITE_PREFIX)) {
      throw new Error(`the org token is limited to ${SPRITE_PREFIX}: ${name}`);
    }
    if (this.#sprites.has(name)) throw new Error(`${name} already exists`);
    const home = join(this.#root, name);
    await mkdir(home, { recursive: true });
    const token = crypto.randomUUID();
    const sprite: FakeSprite = {
      home,
      token,
      isPublic: false,
      services: [],
      lastWarmingAt: undefined,
      wedged: false,
      server: Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: (request) => this.#proxy(sprite, request),
      }),
    };
    this.#sprites.set(name, sprite);
  }

  async #proxy(sprite: FakeSprite, request: Request): Promise<Response> {
    const bearer = request.headers.get("authorization");
    if (!sprite.isPublic && bearer !== `Bearer ${sprite.token}`) {
      return new Response("unauthorized", { status: 401 });
    }
    const service = sprite.services.find((s) => s.port !== undefined);
    if (service === undefined)
      return new Response("no service", { status: 502 });
    const { pathname, search } = new URL(request.url);
    try {
      return await fetch(
        `http://127.0.0.1:${service.port}${pathname}${search}`,
      );
    } catch {
      return new Response("service not answering", { status: 502 });
    }
  }

  async exec(
    name: string,
    cmd: string[],
    options: ExecOptions,
  ): Promise<ExecResult> {
    const sprite = this.#sprite(name);
    const wedge = this.#wedges.get(name);
    if (wedge !== undefined && wedge.times > 0 && wedge.when(cmd)) {
      wedge.times -= 1;
      sprite.wedged = true;
    }
    if (sprite.wedged) {
      await this.hang(options.timeoutMs);
      return { code: -1, stdout: "", stderr: "wedged", timedOut: true };
    }
    sprite.lastWarmingAt = new Date();
    if (cmd.join(" ").includes("install --with-deps chromium")) {
      this.browserInstalls.push(name);
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    }
    const proc = Bun.spawn(cmd, {
      cwd: sprite.home,
      env: this.#envWith({ HOME: sprite.home }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }, options.timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { code, stdout, stderr, timedOut };
  }

  async push(
    name: string,
    local: string,
    remote: string,
    options: { mode?: number } = {},
  ): Promise<void> {
    const dest = join((await this.#live(name)).home, remote);
    await mkdir(dirname(dest), { recursive: true });
    await cp(local, dest, { recursive: true });
    if (options.mode !== undefined) {
      await chmod(dest, options.mode);
    }
  }

  async pull(name: string, remote: string, local: string): Promise<void> {
    const source = join((await this.#live(name)).home, remote);
    await stat(source);
    await mkdir(dirname(local), { recursive: true });
    await cp(source, local, { recursive: true });
  }

  async registerService(
    name: string,
    service: { name: string; cmd: string; args: string[]; port?: number },
  ): Promise<void> {
    const sprite = this.#sprite(name);
    await this.removeService(name, service.name);
    const proc = Bun.spawn([service.cmd, ...service.args], {
      cwd: sprite.home,
      env: this.#envWith(
        service.port === undefined ? {} : { PORT: String(service.port) },
      ),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    });
    sprite.services.push({ name: service.name, proc, port: service.port });
  }

  services(name: string): Promise<{ name: string; up: boolean }[]> {
    return Promise.resolve(
      this.#sprite(name).services.map(({ name: service, proc }) => ({
        name: service,
        up: proc.exitCode === null && proc.signalCode === null,
      })),
    );
  }

  async removeService(name: string, service: string): Promise<void> {
    await this.stopService(name, service);
    const sprite = this.#sprite(name);
    sprite.services = sprite.services.filter((s) => s.name !== service);
  }

  /** A gara's routine Service on the main Sprite, a placeholder that stays up until it is stopped. */
  upRoutine(gara: string): Promise<void> {
    return this.registerService(MAIN_SPRITE, {
      name: routineServiceOf(gara),
      cmd: "sleep",
      args: ["60"],
    });
  }

  /** What `sprite-env services stop` does on a real Sprite. */
  async stopService(name: string, service: string): Promise<void> {
    for (const s of this.#sprite(name).services) {
      if (s.name !== service) continue;
      killGroup(s.proc);
      await s.proc.exited;
    }
  }

  setUrlAuth(name: string, auth: "sprite" | "public"): Promise<void> {
    this.#sprite(name).isPublic = auth === "public";
    return Promise.resolve();
  }

  async fetchUrl(
    name: string,
    path: string,
    options: { timeoutMs: number },
  ): Promise<FetchResult> {
    const response = await fetch(`${this.urlOf(name)}${path}`, {
      headers: { authorization: `Bearer ${this.#sprite(name).token}` },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  }

  async opensWithoutToken(
    name: string,
    options: { timeoutMs: number },
  ): Promise<boolean> {
    const response = await fetch(this.urlOf(name), {
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    await response.body?.cancel();
    return response.status !== 401;
  }

  /** The URL without credentials, for checking what a visitor would see. */
  urlOf(name: string): string {
    return `http://127.0.0.1:${this.#sprite(name).server.port}`;
  }

  access(name: string): Promise<{ url: string; token: string }> {
    return Promise.resolve({
      url: this.urlOf(name),
      token: this.#sprite(name).token,
    });
  }

  liveness(name: string): Promise<{ lastWarmingAt: Date | undefined }> {
    return Promise.resolve({ lastWarmingAt: this.#sprite(name).lastWarmingAt });
  }

  async destroy(name: string): Promise<void> {
    const sprite = this.#sprite(name);
    for (const service of sprite.services) killGroup(service.proc);
    await sprite.server.stop(true);
    await rm(sprite.home, { recursive: true, force: true });
    this.#sprites.delete(name);
  }

  async destroyAll(): Promise<void> {
    for (const name of this.#sprites.keys()) await this.destroy(name);
  }
}

/** A call a routine makes on the fleet, as a test would want to recognise it. */
export interface FleetCall {
  op: keyof Fleet;
  name: string;
  cmd?: string[];
  /** The remote path of a push or a pull. */
  remote?: string;
}

/**
 * The fleet as one run of the routine sees it, and a promise that settles when that run is killed.
 * The run dies when it is about to make the first call `when` accepts: that call and every one
 * after it never return, so nothing the run does is seen again.
 */
export function killable(
  fleet: Fleet,
  when: (call: FleetCall) => boolean,
): { fleet: Fleet; killed: Promise<void> } {
  const { promise: killed, resolve: kill } = Promise.withResolvers<void>();
  let dead = false;
  const gate = async (call: FleetCall): Promise<void> => {
    if (!dead && when(call)) {
      dead = true;
      kill();
    }
    if (dead) await new Promise<never>(() => {});
  };
  return {
    killed,
    fleet: {
      create: async (name) => {
        await gate({ op: "create", name });
        await fleet.create(name);
      },
      exists: async (name) => {
        await gate({ op: "exists", name });
        return await fleet.exists(name);
      },
      list: async () => {
        await gate({ op: "list", name: "" });
        return await fleet.list();
      },
      exec: async (name, cmd, options) => {
        await gate({ op: "exec", name, cmd });
        return await fleet.exec(name, cmd, options);
      },
      push: async (name, local, remote, options) => {
        await gate({ op: "push", name, remote });
        await fleet.push(name, local, remote, options);
      },
      pull: async (name, remote, local) => {
        await gate({ op: "pull", name, remote });
        await fleet.pull(name, remote, local);
      },
      registerService: async (name, service) => {
        await gate({ op: "registerService", name });
        await fleet.registerService(name, service);
      },
      services: async (name) => {
        await gate({ op: "services", name });
        return await fleet.services(name);
      },
      removeService: async (name, service) => {
        await gate({ op: "removeService", name });
        await fleet.removeService(name, service);
      },
      setUrlAuth: async (name, auth) => {
        await gate({ op: "setUrlAuth", name });
        await fleet.setUrlAuth(name, auth);
      },
      fetchUrl: async (name, path, options) => {
        await gate({ op: "fetchUrl", name });
        return await fleet.fetchUrl(name, path, options);
      },
      opensWithoutToken: async (name, options) => {
        await gate({ op: "opensWithoutToken", name });
        return await fleet.opensWithoutToken(name, options);
      },
      access: async (name) => {
        await gate({ op: "access", name });
        return await fleet.access(name);
      },
      liveness: async (name) => {
        await gate({ op: "liveness", name });
        return await fleet.liveness(name);
      },
      destroy: async (name) => {
        await gate({ op: "destroy", name });
        await fleet.destroy(name);
      },
    },
  };
}
