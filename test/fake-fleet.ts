import { chmod, cp, mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ExecOptions,
  type ExecResult,
  type Fleet,
  type FetchResult,
} from "../src/fleet.ts";
import { MAIN_SPRITE, SPRITE_PREFIX } from "../src/gara.ts";

interface FakeSprite {
  home: string;
  token: string;
  isPublic: boolean;
  services: { proc: Bun.Subprocess; port: number | undefined }[];
  server: Bun.Server<undefined>;
  lastWarmingAt: Date | undefined;
}

/** Each "Sprite" is a home directory with processes and a localhost URL that checks a bearer token. */
export class FakeFleet implements Fleet {
  readonly #root: string;
  readonly #env: Record<string, string>;
  readonly #sprites = new Map<string, FakeSprite>();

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

  home(name: string): string {
    return this.#sprite(name).home;
  }

  names(): string[] {
    return [...this.#sprites.keys()];
  }

  exists(name: string): Promise<boolean> {
    return Promise.resolve(this.#sprites.has(name));
  }

  async create(name: string, labels: string[]): Promise<void> {
    if (!name.startsWith(SPRITE_PREFIX)) {
      throw new Error(`the org token is limited to ${SPRITE_PREFIX}: ${name}`);
    }
    if (labels.includes(MAIN_SPRITE) && name !== MAIN_SPRITE) {
      throw new Error(`${name} must not carry the ${MAIN_SPRITE} label`);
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
    sprite.lastWarmingAt = new Date();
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
    const dest = join(this.#sprite(name).home, remote);
    await mkdir(dirname(dest), { recursive: true });
    await cp(local, dest, { recursive: true });
    if (options.mode !== undefined) {
      await chmod(dest, options.mode);
    }
  }

  async pull(name: string, remote: string, local: string): Promise<void> {
    const source = join(this.#sprite(name).home, remote);
    await stat(source);
    await mkdir(dirname(local), { recursive: true });
    await cp(source, local, { recursive: true });
  }

  registerService(
    name: string,
    service: { name: string; cmd: string; args: string[]; port?: number },
  ): Promise<void> {
    const sprite = this.#sprite(name);
    const proc = Bun.spawn([service.cmd, ...service.args], {
      cwd: sprite.home,
      env: this.#envWith(
        service.port === undefined ? {} : { PORT: String(service.port) },
      ),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    sprite.services.push({ proc, port: service.port });
    return Promise.resolve();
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
    for (const service of sprite.services) service.proc.kill("SIGKILL");
    await sprite.server.stop(true);
    await rm(sprite.home, { recursive: true, force: true });
    this.#sprites.delete(name);
  }

  async destroyAll(): Promise<void> {
    for (const name of this.#sprites.keys()) await this.destroy(name);
  }
}
