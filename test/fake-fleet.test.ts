import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeFleet } from "./fake-fleet.ts";
import { rejection } from "./harness.ts";

let dir = "";
let fleet = new FakeFleet("/nonexistent");

afterEach(async () => {
  await fleet.destroyAll();
  await rm(dir, { recursive: true, force: true });
});

async function rig(): Promise<FakeFleet> {
  dir = await mkdtemp(join(tmpdir(), "fleet-"));
  fleet = new FakeFleet(join(dir, "fleet"));
  return fleet;
}

describe("the fake fleet", () => {
  test("refuses names outside collaudo- and workers carrying the main label", async () => {
    const f = await rig();
    expect(String(await rejection(f.create("other-x", [])))).toMatch(
      /collaudo-/u,
    );
    expect(
      String(await rejection(f.create("collaudo-w", ["collaudo-main"]))),
    ).toMatch(/label/u);
    await f.create("collaudo-main", ["collaudo-main"]);
  });

  test("runs a command with a timeout in the Sprite's own home", async () => {
    const f = await rig();
    await f.create("collaudo-w", []);
    const ok = await f.exec("collaudo-w", ["bash", "-c", "pwd; echo $HOME"], {
      timeoutMs: 5000,
    });
    expect(ok.stdout.split("\n")[0]).toBe(await realpath(f.home("collaudo-w")));
    const slow = await f.exec("collaudo-w", ["sleep", "5"], { timeoutMs: 50 });
    expect(slow.timedOut).toBe(true);
    expect((await f.liveness("collaudo-w")).lastWarmingAt).toBeInstanceOf(Date);
  });

  test("serves a Service behind a bearer token that can be made public", async () => {
    const f = await rig();
    await f.create("collaudo-w", []);
    await f.exec(
      "collaudo-w",
      [
        "bash",
        "-c",
        `echo 'Bun.serve({port: 18931, fetch: () => new Response("hello")})' > s.ts`,
      ],
      { timeoutMs: 5000 },
    );
    await f.registerService("collaudo-w", {
      name: "app",
      cmd: "bun",
      args: ["s.ts"],
      port: 18931,
    });
    let reply = { status: 0, body: "" };
    for (let i = 0; i < 50 && reply.status !== 200; i++) {
      await Bun.sleep(50);
      reply = await f.fetchUrl("collaudo-w", "/", { timeoutMs: 2000 });
    }
    expect(reply).toEqual({ status: 200, body: "hello" });

    expect((await fetch(f.urlOf("collaudo-w"))).status).toBe(401);
    await f.setUrlAuth("collaudo-w", "public");
    expect((await fetch(f.urlOf("collaudo-w"))).status).toBe(200);
  });
});
