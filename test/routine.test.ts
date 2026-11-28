import { describe, expect, test } from "bun:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GaraError, MAIN_SPRITE } from "../src/gara.ts";
import { FakeMailer, rejection, waitUntilServing } from "./harness.ts";
import {
  SCAFFOLD,
  SPRITE,
  readJson,
  record,
  sh,
  useRig,
} from "./routine-rig.ts";

const rig = useRig();

describe("a local gara of one cantiere and one work order", () => {
  test("carries the cantiere through its phases into the archive", async () => {
    const { run, archiveDir, dir, fleet } = await rig.setup(SCAFFOLD);
    await run();

    const cantiere = join(archiveDir, "cantieri", "gara-1-tmpl-b-1");
    const records = (await readFile(join(cantiere, "phases.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(records).toMatchObject([
      {
        phase: "implement",
        outcome: "ok",
        work_order: "blueprint/work-orders/01-first.md",
      },
      { phase: "simplify", outcome: "ok" },
    ]);

    const clone = join(dir, "clone");
    await sh(dir, "git", "clone", "-q", join(cantiere, "repo.bundle"), clone);
    const log = (await sh(clone, "git", "log", "--format=%s")).split("\n");
    expect(log).toHaveLength(3);
    expect(log.at(-1)).toBe("collaudo: baseline");
    expect(await readFile(join(clone, "blueprint", "spec.md"), "utf8")).toBe(
      "the spec\n",
    );
    expect(await readFile(join(clone, "b.txt"), "utf8")).toBe("b.txt\n");
    expect(await readFile(join(clone, "README.md"), "utf8")).toBe("hi\n");

    expect(await sh(join(cantiere, "transcripts"), "ls")).toContain(
      "implement.jsonl",
    );

    const provisioning = await readJson(join(cantiere, "provisioning.json"));
    expect(provisioning).toMatchObject({ template_commit: "abc123" });
    expect(JSON.stringify(provisioning)).toContain("git version");
    expect(provisioning).toHaveProperty("toolchain.chromium");
    expect(fleet.browserInstalls).toEqual([SPRITE]);
    expect(
      await sh(join(fleet.home(SPRITE), "collaudo", "node_modules"), "ls"),
    ).toBe("playwright\nplaywright-core");

    expect(await readJson(join(archiveDir, "state.json"))).toEqual({
      dispatched: null,
      completed: [
        {
          cantiere: "gara-1-tmpl-b-1",
          work_order: "blueprint/work-orders/01-first.md",
        },
      ],
      wait: null,
      waits: [],
      stopped: {},
      recoveries: {},
      provisioned: ["gara-1-tmpl-b-1"],
      restoring: null,
      next: { "gara-1-tmpl-b-1": { work_order: 1, phase: 0 } },
      cursors: {},
      reading: {
        five_hour: { utilization: 0.1 },
        seven_day: { utilization: 0.1 },
      },
      probed: true,
      error: null,
    });
  });

  test("stamps the end of the gara into the archive launch started", async () => {
    const { run, archiveDir } = await rig.setup(SCAFFOLD);
    await mkdir(archiveDir, { recursive: true });
    await writeFile(
      join(archiveDir, "gara.json"),
      JSON.stringify({ torn_down: false, ended_at: null }),
    );
    await run();
    expect(await readJson(join(archiveDir, "gara.json"))).toEqual({
      torn_down: false,
      ended_at: expect.stringMatching(/^2\d{3}-/u) as unknown,
      stopped: {},
      recoveries: {},
    });
  });

  test("leaves the worker's repo a local one, holding the Claude token mode 600 until it is dropped before the URL opens", async () => {
    const { run, fleet } = await rig.setup(SCAFFOLD);
    const secrets = () => join(fleet.home(SPRITE), "secrets");
    let tokenMode: number | undefined;
    let secretsWhenPublic: string | undefined;
    const registerService = fleet.registerService.bind(fleet);
    fleet.registerService = async (name, service) => {
      tokenMode = (await stat(join(secrets(), "claude-token"))).mode & 0o777;
      await registerService(name, service);
    };
    const setUrlAuth = fleet.setUrlAuth.bind(fleet);
    fleet.setUrlAuth = async (name, auth) => {
      secretsWhenPublic = await sh(secrets(), "ls");
      await setUrlAuth(name, auth);
    };
    await run();
    const home = fleet.home(SPRITE);
    expect(await sh(join(home, "cantiere"), "git", "remote")).toBe("");
    expect(tokenMode).toBe(0o600);
    expect(secretsWhenPublic).toBe("");
    expect(await sh(home, "ls", "secrets")).toBe("");
    expect(fleet.names().toSorted()).toEqual([SPRITE, MAIN_SPRITE]);
  });

  test("makes a git repo of a bare template", async () => {
    const { run, archiveDir, fleet } = await rig.setup("");
    await run();
    expect(
      await readJson(
        join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "provisioning.json"),
      ),
    ).toMatchObject({ template_commit: null });
    const repo = join(fleet.home(SPRITE), "cantiere");
    expect(await sh(repo, "git", "rev-list", "--count", "HEAD")).toBe("3");
  });

  test("stops on a scaffold failure before any usage is spent, and records why", async () => {
    const { run, scriptPath, archiveDir } = await rig.setup("exit 3");
    const error = await rejection(run());
    expect(error).toBeInstanceOf(GaraError);
    expect(await Bun.file(`${scriptPath}.count`).exists()).toBe(false);
    expect(await readJson(join(archiveDir, "state.json"))).toMatchObject({
      error: error instanceof Error ? error.message : "",
    });
  });
});

describe("the collaudo of a finished cantiere", () => {
  test("records a cantiere whose ./serve never answers as did not start, at 60 s, with the app run in production mode, whose Bun server accepts the Sprite's hostname", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD);
    await run();
    const collaudo = await record(archiveDir);
    expect(collaudo).toMatchObject({
      started: false,
      start_ms: null,
      last_line: "serve: cannot start (NODE_ENV=production)",
      results: [],
    });
    expect(collaudo.stories).toHaveLength(40);
    expect(new Set(collaudo.stories.map((s) => s.state))).toEqual(
      new Set(["app never answered"]),
    );
    expect(await sh(fleet.home(SPRITE), "ls", "secrets")).toBe("");
    expect((await fetch(fleet.urlOf(SPRITE))).status).toBe(502);
  });

  test("sets the URL public again when the first setting did not take, and records that it opened", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD);
    const setUrlAuth = fleet.setUrlAuth.bind(fleet);
    let sets = 0;
    fleet.setUrlAuth = async (name, auth) => {
      sets += 1;
      if (sets > 1) await setUrlAuth(name, auth);
    };
    await run();
    expect(sets).toBe(2);
    expect(
      await readJson(
        join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "collaudo.json"),
      ),
    ).toMatchObject({ url_public: true });
  });

  test("records a URL that never opened to the public, after setting it twice", async () => {
    const { run, archiveDir, fleet } = await rig.setup(SCAFFOLD);
    let sets = 0;
    fleet.setUrlAuth = () => {
      sets += 1;
      return Promise.resolve();
    };
    await run();
    expect(sets).toBe(2);
    expect(
      await readJson(
        join(archiveDir, "cantieri", "gara-1-tmpl-b-1", "collaudo.json"),
      ),
    ).toMatchObject({ url_public: false });
  });

  test("stops a server the phases left on the app's port, so it cannot answer for a fresh clone that does not start", async () => {
    const { run, archiveDir, appPort } = await rig.setup(SCAFFOLD);
    const stray = Bun.spawn(
      [
        "bun",
        "-e",
        `Bun.serve({ port: ${appPort}, fetch: () => new Response("stray") });`,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      await waitUntilServing(`http://127.0.0.1:${appPort}/`);
      await run();
      expect(await record(archiveDir)).toMatchObject({
        started: false,
        last_line: "serve: cannot start (NODE_ENV=production)",
      });
      expect(stray.exitCode !== null || stray.signalCode !== null).toBe(true);
    } finally {
      stray.kill("SIGKILL");
    }
  });
});

describe("the morning email", () => {
  test("goes out once every cantiere is judged, and not before the gara is run", async () => {
    const mailer = new FakeMailer();
    const { run } = await rig.setup(SCAFFOLD, { mailer });
    await run();
    expect(mailer.sent.map((m) => m.subject)).toEqual([
      "Collaudo of gara-1: 1 did not start",
    ]);
    expect(mailer.sent[0]?.to).toBe("author@example.test");
  });
});
