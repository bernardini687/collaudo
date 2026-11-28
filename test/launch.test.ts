import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashDir } from "../src/hash.ts";
import { launch, type LaunchOptions } from "../src/launch.ts";
import { MAIN_SPRITE } from "../src/gara.ts";
import { routineServiceOf } from "../src/routine-service.ts";
import type { ExecOptions, ExecResult } from "../src/fleet.ts";
import { FakeFleet } from "./fake-fleet.ts";
import { failure } from "./harness.ts";

const REPO_ROOT = join(import.meta.dir, "..");

const WORKFLOW = `
name: b
harness: claude-code
skills:
  implement: built-in
phases:
  - { name: implement, prompt: "/implement {work_order}", model: m, effort: medium, timeout: 1m, steering: "", guards: {} }
`;

const CONFIG = `
name: gara-1
blueprint: kanban@v1
templates:
  - { name: tmpl, scaffold: "echo hi > README.md" }
workflows: [workflows/b.yaml]
repetitions: 1
work_orders: 2
foreword: Hello
`;

/** A fleet that records what it is asked to register instead of running it. */
class RecordingFleet extends FakeFleet {
  readonly created: string[] = [];
  readonly registered: {
    sprite: string;
    service: { name: string; args: string[]; port?: number | undefined };
  }[] = [];

  /** The tool installs reach the internet: they are recorded, not run. */
  readonly installs: string[] = [];

  override exec(
    name: string,
    cmd: string[],
    options: ExecOptions,
  ): Promise<ExecResult> {
    const script = cmd.join(" ");
    if (script.includes("releases/download")) {
      this.installs.push(script);
      return Promise.resolve({
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
      });
    }
    return super.exec(name, cmd, options);
  }

  readonly urlAuth = new Map<string, "sprite" | "public">();

  override async setUrlAuth(
    name: string,
    auth: "sprite" | "public",
  ): Promise<void> {
    await super.setUrlAuth(name, auth);
    this.urlAuth.set(name, auth);
  }

  override async create(name: string): Promise<void> {
    await super.create(name);
    this.created.push(name);
  }

  /** Each Service registered is recorded, and stands up as a placeholder that runs until stopped. */
  override async registerService(
    sprite: string,
    service: { name: string; cmd: string; args: string[]; port?: number },
  ): Promise<void> {
    this.registered.push({ sprite, service });
    await super.registerService(sprite, {
      name: service.name,
      cmd: "sleep",
      args: ["60"],
    });
  }
}

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const proc = Bun.spawn(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
  return out.trim();
};

let dir = "";
let repo = "";
let fleet = new RecordingFleet("/nonexistent");
let options: LaunchOptions;

const write = async (root: string, path: string, text: string) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), text);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "launch-"));
  repo = join(dir, "repo");
  await mkdir(repo);
  await git(repo, "init", "-q", "-b", "main");
  await git(
    repo,
    "remote",
    "add",
    "origin",
    "git@github.com:someone/collaudo.git",
  );
  await cp(join(REPO_ROOT, "base"), join(repo, "base"), { recursive: true });
  await write(repo, "src/index.ts", "console.log('collaudo');\n");
  await write(repo, "assets/signature.png", "png");
  await write(repo, "test/never-shipped.test.ts", "// tests stay home\n");
  await write(repo, "package.json", '{"name":"t","private":true}\n');
  await write(repo, "workflows/b.yaml", WORKFLOW);
  await write(repo, "blueprints/kanban/spec.md", "the spec\n");
  await write(repo, "blueprints/kanban/work-orders/01-first.md", "wo one\n");
  await write(repo, "blueprints/kanban/work-orders/02-second.md", "wo two\n");
  await write(repo, "blueprints/kanban/work-orders/03-third.md", "wo three\n");
  Bun.spawnSync(["bun", "install"], {
    cwd: repo,
    stdout: "ignore",
    stderr: "ignore",
  });
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "init");
  await git(repo, "tag", "v1");

  await writeFile(join(dir, "gara.yaml"), CONFIG);
  await writeFile(join(dir, "claude-token"), "claude-secret\n");
  await writeFile(join(dir, "sprites-token"), "sprites-secret\n");
  await writeFile(join(dir, "recipient"), "author@example.test\n");
  fleet = new RecordingFleet(join(dir, "fleet"));
  options = {
    garaFile: join(dir, "gara.yaml"),
    repoDir: repo,
    fleet,
    secrets: {
      claudeTokenFile: join(dir, "claude-token"),
      spritesTokenFile: join(dir, "sprites-token"),
      recipientFile: join(dir, "recipient"),
    },
    source: { fetch: () => Promise.reject(new Error("offline")) },
    backupDir: join(dir, "backup"),
    now: () => new Date("2026-11-27T21:00:00Z"),
  };
});

afterEach(async () => {
  await fleet.destroyAll();
  await rm(dir, { recursive: true, force: true });
});

const main = () => fleet.home(MAIN_SPRITE);

describe("refusals, before anything reaches a Sprite", () => {
  test("a dirty working tree", async () => {
    await write(repo, "src/stray.ts", "oops\n");
    expect(await failure(launch(options))).toMatch(/uncommitted|dirty/u);
    expect(fleet.names()).toEqual([]);
  });

  test("a workflow that does not validate", async () => {
    await write(repo, "workflows/b.yaml", "name: b\n");
    await git(repo, "commit", "-qam", "break");
    expect(await failure(launch(options))).not.toBe("");
    expect(fleet.names()).toEqual([]);
  });

  test("a blueprint tag that does not exist", async () => {
    await writeFile(options.garaFile, CONFIG.replace("kanban@v1", "kanban@v9"));
    expect(await failure(launch(options))).toMatch(/v9/u);
    expect(fleet.names()).toEqual([]);
  });

  test("a missing secret file", async () => {
    await rm(join(dir, "recipient"));
    expect(await failure(launch(options))).toMatch(/recipient/u);
    expect(fleet.names()).toEqual([]);
  });

  test("a gara whose archive is already on the main Sprite", async () => {
    await launch(options);
    await fleet.stopService(MAIN_SPRITE, routineServiceOf("gara-1"));
    expect(await failure(launch(options))).toMatch(/already/u);
  });
});

describe("a launch that fails part-way", () => {
  test("takes its archive off the main Sprite again, so it can be launched afresh", async () => {
    const push = fleet.push.bind(fleet);
    let broken = true;
    fleet.push = (sprite, local, remote, pushOptions) =>
      broken && remote.startsWith("secrets/")
        ? Promise.reject(new Error("the Sprite went away"))
        : push(sprite, local, remote, pushOptions);
    expect(await failure(launch(options))).toMatch(/went away/u);
    expect(
      await stat(join(main(), "gare", "gara-1")).catch(() => null),
    ).toBeNull();
    broken = false;
    await launch(options);
    expect(
      (await stat(join(main(), "gare", "gara-1", "gara.yaml"))).isFile(),
    ).toBe(true);
  });
});

describe("the archive shipped to the main Sprite", () => {
  test("holds the config, and the Collaudo commit it was judged by", async () => {
    await launch(options);
    const archive = join(main(), "gare", "gara-1");
    expect(await readFile(join(archive, "gara.yaml"), "utf8")).toBe(CONFIG);
    const meta: unknown = JSON.parse(
      await readFile(join(archive, "gara.json"), "utf8"),
    );
    expect(meta).toEqual({
      collaudo: {
        commit: await git(repo, "rev-parse", "HEAD"),
        repo: "https://github.com/someone/collaudo",
      },
      started_at: "2026-11-27T21:00:00.000Z",
      ended_at: null,
      weekly_usage: null,
      torn_down: false,
      work_orders: [
        "blueprint/work-orders/01-first.md",
        "blueprint/work-orders/02-second.md",
      ],
    });
  });

  test("holds each workflow's bundle, with its hash and the base hash beside it", async () => {
    await launch(options);
    const archive = join(main(), "gare", "gara-1");
    const recorded: unknown = JSON.parse(
      await readFile(join(archive, "bundles.json"), "utf8"),
    );
    expect(recorded).toEqual({
      b: {
        hash: await hashDir(join(archive, "bundles", "b")),
        base_hash: await hashDir(join(REPO_ROOT, "base")),
      },
    });
    expect(
      (await stat(join(archive, "bundles", "b", "manifest.json"))).isFile(),
    ).toBe(true);
  });

  test("holds the blueprint as it was at its tag", async () => {
    await write(repo, "blueprints/kanban/spec.md", "changed after the tag\n");
    await git(repo, "commit", "-qam", "later");
    await launch(options);
    const blueprint = join(main(), "gare", "gara-1", "blueprint");
    expect(await readFile(join(blueprint, "spec.md"), "utf8")).toBe(
      "the spec\n",
    );
    expect(
      await readFile(join(blueprint, "work-orders", "03-third.md"), "utf8"),
    ).toBe("wo three\n");
  });
});

describe("the snapshot and the secrets", () => {
  test("ships the committed code, the base layer and the runner, but no tests", async () => {
    await launch(options);
    const commit = await git(repo, "rev-parse", "HEAD");
    const snapshot = join(main(), "snapshots", commit);
    expect(await readFile(join(snapshot, "src", "index.ts"), "utf8")).toContain(
      "collaudo",
    );
    expect((await stat(join(snapshot, "base", "steering.md"))).isFile()).toBe(
      true,
    );
    expect((await stat(join(snapshot, "runner.js"))).isFile()).toBe(true);
    expect(await stat(join(snapshot, "test")).catch(() => null)).toBeNull();
    const bin = join(main(), "bin", "collaudo");
    expect((await stat(bin)).mode & 0o111).not.toBe(0);
    expect(await readFile(bin, "utf8")).toContain(
      `snapshots/${commit}/src/index.ts`,
    );
  });

  test("pushes the three secrets as mode-600 files and never into a Service", async () => {
    await launch(options);
    for (const [file, text] of [
      ["claude-token", "claude-secret\n"],
      ["sprites-token", "sprites-secret\n"],
      ["recipient", "author@example.test\n"],
    ] as const) {
      const path = join(main(), "secrets", file);
      expect(await readFile(path, "utf8")).toBe(text);
      expect(((await stat(path)).mode & 0o777).toString(8)).toBe("600");
    }
    const seen = JSON.stringify(fleet.registered);
    for (const secret of [
      "claude-secret",
      "sprites-secret",
      "author@example.test",
    ]) {
      expect(seen).not.toContain(secret);
    }
  });

  test("creates the main Sprite, and no worker", async () => {
    await launch(options);
    expect(fleet.created).toEqual([MAIN_SPRITE]);
  });

  test("provisions scc on the main Sprite, once the snapshot is installed", async () => {
    await launch(options);
    const [install] = fleet.installs;
    expect(fleet.installs).toHaveLength(1);
    expect(install).toContain("scc");
  });

  test("starts the routine as a Service on this gara's archive, and serves the pages", async () => {
    await launch(options);
    const commit = await git(repo, "rev-parse", "HEAD");
    const routine = fleet.registered.find(
      (s) => s.service.name === routineServiceOf("gara-1"),
    );
    expect(routine?.sprite).toBe(MAIN_SPRITE);
    expect(routine?.service.args.join(" ")).toContain(
      `snapshots/${commit}/src/index.ts routine gara-1`,
    );
    const pages = fleet.registered.find((s) => s.service.name === "pages");
    expect(pages?.service.port).toBe(8080);
    expect(pages?.service.args.join(" ")).toContain(`serve gare ${commit}`);
  });

  test("makes the main Sprite's URL public, since the gare pages are for visitors", async () => {
    await launch(options);
    expect(fleet.urlAuth.get(MAIN_SPRITE)).toBe("public");
  });

  test("refuses while another gara's routine is up on the main Sprite, and goes once it stops", async () => {
    await launch(options);
    await writeFile(options.garaFile, CONFIG.replace("gara-1", "gara-2"));
    expect(await failure(launch(options))).toMatch(/gara-1 is still running/u);
    expect(
      await Bun.file(join(main(), "gare", "gara-2", "gara.yaml")).exists(),
    ).toBe(false);
    await fleet.stopService(MAIN_SPRITE, routineServiceOf("gara-1"));
    await launch(options);
    expect(
      await Bun.file(join(main(), "gare", "gara-2", "gara.yaml")).exists(),
    ).toBe(true);
  });

  test("clears a finished gara's routine Service, so only one routine is ever on the main Sprite", async () => {
    await launch(options);
    await fleet.stopService(MAIN_SPRITE, routineServiceOf("gara-1"));
    await writeFile(options.garaFile, CONFIG.replace("gara-1", "gara-2"));
    await launch(options);
    const services = await fleet.services(MAIN_SPRITE);
    expect(services.map((s) => s.name).toSorted()).toEqual([
      "pages",
      routineServiceOf("gara-2"),
    ]);
  });

  test("reuses a main Sprite that already exists", async () => {
    await fleet.create(MAIN_SPRITE);
    await launch(options);
    expect(fleet.created).toHaveLength(1);
  });
});

const backUp = (gara: string, config: string) =>
  write(join(dir, "backup"), `${gara}/gara.yaml`, config);
const onMain = (gara: string) =>
  readFile(join(main(), "gare", gara, "gara.yaml"), "utf8");

describe("the backup of earlier gare", () => {
  test("puts every backed-up gara the main Sprite lacks back on it", async () => {
    await backUp("gara-0", "earlier\n");
    await launch(options);
    expect(await onMain("gara-0")).toBe("earlier\n");
    expect(await onMain("gara-1")).toBe(CONFIG);
  });

  test("leaves a gara already on the main Sprite as it is", async () => {
    await fleet.create(MAIN_SPRITE);
    await write(join(main(), "gare"), "gara-0/gara.yaml", "live\n");
    await backUp("gara-0", "stale\n");
    await launch(options);
    expect(await onMain("gara-0")).toBe("live\n");
  });
});

describe("progress", () => {
  test("reports the steps it waits on, from the blueprint to the routine", async () => {
    const steps: string[] = [];
    await launch({
      ...options,
      progress: (label, run) => {
        steps.push(label);
        return run();
      },
    });
    expect(steps.at(0)).toBe("checking out blueprint kanban@v1");
    expect(steps).toContain("installing dependencies");
    expect(steps.at(-1)).toBe("starting the pages and the routine");
  });
});
