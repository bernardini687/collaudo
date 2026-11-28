import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecError } from "@fly/sprites";
import { failure } from "./harness.ts";
import { spritesFleet, type SpritesApi } from "../src/sprites.ts";

/** The slice of the SDK the adapter uses, with a local directory standing in for a Sprite's home. */
function fakeSdk(home: string) {
  const calls: string[] = [];
  const services: {
    name: string;
    config: Record<string, unknown>;
    state?: { status: string };
  }[] = [];
  const urlSettings: unknown[] = [];
  const warm = new Map<string, Date | undefined>();
  const resolveIn = (path: string) =>
    path.startsWith("/") ? path : join(home, path);
  const handle = (name: string) => ({
    async execFile(
      file: string,
      args: string[],
      options: { cwd?: string; signal?: AbortSignal },
    ) {
      calls.push(`exec ${name} ${file} ${args.join(" ")}`);
      const proc = Bun.spawn([file, ...args], {
        cwd: options.cwd ?? home,
        env: { ...process.env, HOME: home },
        stdout: "pipe",
        stderr: "pipe",
      });
      const aborted = new Promise<never>((_, reject) => {
        options.signal?.addEventListener("abort", () => {
          proc.kill("SIGKILL");
          reject(new Error("Command execution was aborted"));
        });
      });
      const [stdout, stderr, exitCode] = await Promise.race([
        Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]),
        aborted,
      ]);
      const result = { stdout, stderr, exitCode };
      if (exitCode !== 0) throw new ExecError("failed", result);
      return result;
    },
    filesystem: () => ({
      async writeFile(
        path: string,
        data: string | Buffer,
        o?: { mode?: number },
      ) {
        calls.push(`write ${name} ${path}`);
        const full = resolveIn(path);
        await mkdir(join(full, ".."), { recursive: true });
        await writeFile(
          full,
          data,
          o?.mode === undefined ? {} : { mode: o.mode },
        );
      },
      readFile: (path: string) => readFile(resolveIn(path)),
    }),
    listServices: () => Promise.resolve(services),
    deleteService(service: string) {
      calls.push(`delete service ${service}`);
      services.splice(
        services.findIndex(({ name: n }) => n === service),
        1,
      );
      return Promise.resolve();
    },
    createService(service: string, config: Record<string, unknown>) {
      services.push({ name: service, config });
      return Promise.resolve({ next: () => Promise.resolve(null) });
    },
    updateURLSettings(settings: unknown) {
      urlSettings.push(settings);
      return Promise.resolve();
    },
  });
  const known = new Set<string>();
  const api: SpritesApi = {
    createSprite(name, options) {
      calls.push(`create ${name} ${Object.keys(options).join(",")}`);
      known.add(name);
      return Promise.resolve({});
    },
    sprite: handle,
    getSprite: (name) =>
      Promise.resolve({
        url: `https://${name}.example.test`,
        lastWarmingAt: warm.get(name),
      }),
    deleteSprite(name) {
      calls.push(`delete ${name}`);
      known.delete(name);
      return Promise.resolve();
    },
    listAllSprites: (prefix) =>
      Promise.resolve(
        [...known]
          .filter((n) => n.startsWith(prefix))
          .map((name) => ({ name })),
      ),
  };
  return { api, calls, services, urlSettings, warm };
}

let dir = "";
let home = "";
let sdk = fakeSdk("");
const fleet = () => spritesFleet({ token: "org/tok", client: sdk.api, home });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sprites-"));
  home = join(dir, "home");
  await mkdir(home);
  sdk = fakeSdk(home);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("names", () => {
  test("refuses every operation on a Sprite outside the collaudo- prefix, without calling the SDK", async () => {
    const f = fleet();
    const attempts = [
      f.create("other-sprite"),
      f.exec("other-sprite", ["true"], { timeoutMs: 1000 }),
      f.push("other-sprite", dir, "x"),
      f.pull("other-sprite", "x", join(dir, "y")),
      f.destroy("other-sprite"),
      f.setUrlAuth("other-sprite", "public"),
      f.registerService("other-sprite", { name: "s", cmd: "true", args: [] }),
      f.removeService("other-sprite", "s"),
      f.liveness("other-sprite"),
      f.access("other-sprite"),
      f.exists("other-sprite"),
    ];
    for (const attempt of attempts) {
      expect(await failure(attempt)).toMatch(/collaudo-/u);
    }
    expect(sdk.calls).toEqual([]);
  });

  test("a Sprite is created without a labels field, which a restricted org token is refused even when empty", async () => {
    const f = fleet();
    await f.create("collaudo-main");
    await f.create("collaudo-g-t-w-1");
    expect(sdk.calls).toEqual([
      "create collaudo-main waitForCapacity",
      "create collaudo-g-t-w-1 waitForCapacity",
    ]);
  });
});

describe("exec", () => {
  test("runs the command under bash -c from the home directory and returns its output", async () => {
    const run = await fleet().exec(
      "collaudo-main",
      ["bash", "-c", "pwd; echo err >&2; echo 'a b'"],
      { timeoutMs: 10_000 },
    );
    expect(run).toEqual({
      code: 0,
      stdout: `${await realpath(home)}\na b\n`,
      stderr: "err\n",
      timedOut: false,
    });
    expect(sdk.calls.join("\n")).toMatch(/exec collaudo-main bash -c/u);
    expect(sdk.calls.join("\n")).not.toMatch(/bash -l|-lc/u);
  });

  test("puts ~/bin first on the PATH, so the shipped collaudo command is found", async () => {
    await mkdir(join(home, "bin"));
    await writeFile(
      join(home, "bin", "hello-collaudo"),
      "#!/bin/sh\necho hi\n",
      {
        mode: 0o755,
      },
    );
    const run = await fleet().exec("collaudo-main", ["hello-collaudo"], {
      timeoutMs: 10_000,
    });
    expect(run.stdout).toBe("hi\n");
  });

  test("a non-zero exit is a result, not an error", async () => {
    const run = await fleet().exec(
      "collaudo-main",
      ["bash", "-c", "echo oops >&2; exit 3"],
      { timeoutMs: 10_000 },
    );
    expect(run).toMatchObject({ code: 3, stderr: "oops\n", timedOut: false });
  });

  test("a call that outlives its timeout reports timedOut", async () => {
    const run = await fleet().exec("collaudo-main", ["sleep", "5"], {
      timeoutMs: 100,
    });
    expect(run.timedOut).toBe(true);
  });

  test("passes arguments through untouched", async () => {
    const run = await fleet().exec(
      "collaudo-main",
      ["printf", "%s|", "a,b", "$HOME", "it's"],
      { timeoutMs: 10_000 },
    );
    expect(run.stdout).toBe("a,b|$HOME|it's|");
  });
});

describe("files", () => {
  test("pushes a file with its mode and pulls it back", async () => {
    const f = fleet();
    const local = join(dir, "token");
    await writeFile(local, "secret\n");
    await f.push("collaudo-main", local, "secrets/token", { mode: 0o600 });
    expect(
      ((await stat(join(home, "secrets", "token"))).mode & 0o777).toString(8),
    ).toBe("600");
    const back = join(dir, "back", "token");
    await f.pull("collaudo-main", "secrets/token", back);
    expect(await readFile(back, "utf8")).toBe("secret\n");
  });

  test("pushes a directory into place and pulls one back, nested files included", async () => {
    const f = fleet();
    const local = join(dir, "tree");
    await mkdir(join(local, "a", "b"), { recursive: true });
    await writeFile(join(local, "top.txt"), "top");
    await writeFile(join(local, "a", "b", "deep.txt"), "deep");
    await f.push("collaudo-main", local, "work/tree");
    expect(
      await readFile(join(home, "work", "tree", "a", "b", "deep.txt"), "utf8"),
    ).toBe("deep");
    const back = join(dir, "pulled");
    await f.pull("collaudo-main", "work/tree", back);
    expect(await readFile(join(back, "top.txt"), "utf8")).toBe("top");
    expect(await readFile(join(back, "a", "b", "deep.txt"), "utf8")).toBe(
      "deep",
    );
  });

  test("leaves no transfer files behind on the Sprite", async () => {
    const f = fleet();
    const local = join(dir, "tree");
    await mkdir(local);
    await writeFile(join(local, "x"), "x");
    await f.push("collaudo-main", local, "t");
    await f.pull("collaudo-main", "t", join(dir, "out"));
    const left = await fleet().exec(
      "collaudo-main",
      ["bash", "-c", "ls -A .collaudo-transfer 2>/dev/null | wc -l"],
      { timeoutMs: 10_000 },
    );
    expect(left.stdout.trim()).toBe("0");
  });
});

describe("services", () => {
  test("registers a Service whose arguments hold no comma, since the services CLI splits on them", async () => {
    await fleet().registerService("collaudo-main", {
      name: "routine",
      cmd: "bash",
      args: ["-c", "echo a,b && exec sleep 1"],
      port: 8080,
    });
    const [service] = sdk.services;
    expect(service?.name).toBe("routine");
    expect(service?.config["httpPort"]).toBe(8080);
    const args = String(service?.config["args"]).split(",");
    expect(args).toHaveLength(1);
    const script = await readFile(args[0] ?? "", "utf8");
    expect(script).toContain("echo a,b && exec sleep 1");
  });

  test("registering a Service again replaces the running one, so it restarts with the new definition", async () => {
    const f = fleet();
    const service = { name: "routine", cmd: "bash", args: ["-c", "true"] };
    await f.registerService("collaudo-main", service);
    await f.registerService("collaudo-main", {
      ...service,
      args: ["-c", "false"],
    });
    expect(sdk.services.map((s) => s.name)).toEqual(["routine"]);
  });

  test("a Service is up while it runs or starts, and down once stopped or failed", async () => {
    const f = fleet();
    for (const name of ["a", "b", "c", "d", "e"]) {
      await f.registerService("collaudo-main", { name, cmd: "true", args: [] });
    }
    const statuses = ["running", "starting", "stopped", "failed"];
    for (const [i, status] of statuses.entries()) {
      const service = sdk.services[i];
      if (service !== undefined) service.state = { status };
    }
    expect(await f.services("collaudo-main")).toEqual([
      { name: "a", up: true },
      { name: "b", up: true },
      { name: "c", up: false },
      { name: "d", up: false },
      { name: "e", up: false },
    ]);
  });

  test("removing a Service deletes it and its script, and a missing one is no error", async () => {
    const f = fleet();
    await f.registerService("collaudo-main", {
      name: "routine-g",
      cmd: "true",
      args: [],
    });
    const script = join(home, ".collaudo-services", "routine-g.sh");
    expect(await Bun.file(script).exists()).toBe(true);
    await f.removeService("collaudo-main", "routine-g");
    expect(sdk.calls).toContain("delete service routine-g");
    expect(sdk.services).toEqual([]);
    expect(await Bun.file(script).exists()).toBe(false);
    await f.removeService("collaudo-main", "routine-g");
  });

  test("a Service without a port has no httpPort", async () => {
    await fleet().registerService("collaudo-main", {
      name: "routine",
      cmd: "bash",
      args: ["-c", "true"],
    });
    expect(sdk.services[0]?.config).not.toHaveProperty("httpPort");
  });
});

describe("the rest of the interface", () => {
  test("liveness is read from last_warming_at", async () => {
    const f = fleet();
    expect(await f.liveness("collaudo-w")).toEqual({
      lastWarmingAt: undefined,
    });
    const at = new Date("2026-11-27T10:00:00Z");
    sdk.warm.set("collaudo-w", at);
    expect(await f.liveness("collaudo-w")).toEqual({ lastWarmingAt: at });
  });

  test("access gives the Sprite's URL and the bearer token", async () => {
    expect(await fleet().access("collaudo-w")).toEqual({
      url: "https://collaudo-w.example.test",
      token: "org/tok",
    });
  });

  test("sets URL auth and destroys", async () => {
    const f = fleet();
    await f.setUrlAuth("collaudo-w", "public");
    expect(sdk.urlSettings).toEqual([{ auth: "public" }]);
    await f.destroy("collaudo-w");
    expect(sdk.calls).toContain("delete collaudo-w");
  });

  test("a URL opens without a token unless the Sprite's login stands in front of it", async () => {
    const replies: Record<string, () => Response> = {
      "/": () => new Response("app"),
    };
    let reply = replies["/"] ?? (() => new Response());
    const site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => reply(),
    });
    try {
      const f = spritesFleet({
        token: "org/tok",
        client: {
          ...sdk.api,
          getSprite: () => Promise.resolve({ url: site.url.href }),
        },
        home,
      });
      const opens = () =>
        f.opensWithoutToken("collaudo-w", { timeoutMs: 2000 });
      expect(await opens()).toBe(true);
      reply = () =>
        Response.redirect("https://sprites.dev/auth/sprite?return_url=x", 302);
      expect(await opens()).toBe(false);
      reply = () => new Response("no", { status: 401 });
      expect(await opens()).toBe(false);
      reply = () => Response.redirect(`${site.url.href}boards`, 302);
      expect(await opens()).toBe(true);
    } finally {
      await site.stop(true);
    }
  });

  test("a call that hangs fails at its timeout instead of waiting forever", async () => {
    const hanging: SpritesApi = {
      ...sdk.api,
      getSprite: () => new Promise(() => {}),
    };
    const f = spritesFleet({
      token: "org/tok",
      client: hanging,
      home,
      callMs: 50,
    });
    expect(await failure(f.liveness("collaudo-w"))).toMatch(/timed out/u);
  });

  test("errors never carry the token", async () => {
    const failing: SpritesApi = {
      ...sdk.api,
      getSprite: () => Promise.reject(new Error("401 for org/tok")),
    };
    const f = spritesFleet({ token: "org/tok", client: failing, home });
    const error = await f.liveness("collaudo-w").catch((e: unknown) => e);
    expect(String(error)).not.toContain("org/tok");
  });
});
