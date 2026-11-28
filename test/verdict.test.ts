import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gaugePercent } from "../src/pages.ts";
import { pagesHandler } from "../src/serve.ts";
import { CHECKS } from "../src/suite/tests.ts";
import { sealGeometry, STORY_COUNT, verdict } from "../src/verdict.ts";
import { isObj } from "../src/workflow.ts";
import { CASES, writeGara } from "./archive-fixture.ts";

let root = "";
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "collaudo-verdict-"));
  await writeGara(root, "fixture", "2026-11-27T21:00:00Z", false);
  await writeGara(root, "old", "2026-11-20T21:00:00Z", true);
  await writeFile(
    join(root, "old", "run-order.json"),
    JSON.stringify({
      base: ["silent", "cherr", "dns", "finished"].map((id) => `old-${id}-a-1`),
    }),
  );
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const handler = () => pagesHandler({ root, commit: "c0ffee1" });
const get = async (path: string) => {
  const response = await handler()(new Request(`http://x${path}`));
  return { status: response.status, text: await response.text() };
};

const ids = async (gara: string) =>
  (await verdict(join(root, gara))).certificates.map((c) => c.id);

describe("verdict", () => {
  test("verdict words and stories passed per state", async () => {
    const g = await verdict(join(root, "fixture"));
    const by = Object.fromEntries(
      g.certificates.map((c) => [c.template.name, c]),
    );
    const word = (id: string) => by[id]?.verdict.word;
    const passed = (id: string) => by[id]?.storiesPassed ?? -1;
    expect(word("finished")).toBe("COLLAUDATO");
    expect(word("dns")).toBe("DID NOT START");
    expect(word("usage")).toBe("STOPPED");
    expect(word("infra")).toBe("STOPPED");
    expect(word("stopdns")).toBe("STOPPED");
    expect(word("cherr")).toBe("COLLAUDATO");
    expect(word("silent")).toBe("STOPPED");
    expect(by["usage"]?.note).toContain("Stopped by usage limit");
    expect(by["infra"]?.note).toContain("Stopped by infrastructure failure");
    expect(by["silent"]?.note).toContain("cause not recorded");

    const all = new Set(
      CHECKS.filter((t) => t.workOrder <= 3).map((t) => t.story),
    ).size;
    expect(passed("finished")).toBe(all);
    expect(passed("cherr")).toBe(all);
    expect(passed("dns")).toBe(0);
    expect(passed("stopdns")).toBe(0);
    expect(passed("usage")).toBeGreaterThan(passed("infra"));
    expect(passed("infra")).toBeGreaterThan(0);
    expect(passed("usage")).toBeLessThan(all);
  });

  test("lists the certificates in the order the gara ran them, else in grid order", async () => {
    expect(await ids("old")).toEqual([
      "old-silent-a-1",
      "old-cherr-a-1",
      "old-dns-a-1",
      "old-finished-a-1",
      "old-usage-a-1",
      "old-infra-a-1",
      "old-stopdns-a-1",
    ]);
    expect((await ids("fixture")).slice(0, 2)).toEqual([
      "fixture-finished-a-1",
      "fixture-dns-a-1",
    ]);
  });

  test("a stopped cantiere that did not start keeps its failed start", async () => {
    const g = await verdict(join(root, "fixture"));
    const c = g.certificates.find((x) => x.template.name === "stopdns");
    expect(c?.start).toEqual({
      started: false,
      ms: null,
      lastLine: "sh: vite: not found",
    });
    const page = await get("/gare/fixture/fixture-stopdns-a-1");
    expect(page.text).toContain("STOPPED");
    expect(page.text).toContain("sh: vite: not found");
    expect(page.text).toContain("gauge dns");
    expect(page.text).toContain("app never answered</span>");
  });

  test("the start gauge puts a started app on a log scale up to the 60 s allowed", async () => {
    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text).toContain(
      `<i style="width:${gaugePercent(21_000).toFixed(2)}%"></i>`,
    );
    expect(page.text).toContain('21s <span class="muted">of 60s</span>');
    expect(gaugePercent(60_000)).toBe(100);
    expect(gaugePercent(90_000)).toBe(100);
    expect(gaugePercent(1000)).toBeCloseTo(35.99, 1);
    expect(gaugePercent(10_000)).toBeCloseTo(71.99, 1);
    expect(gaugePercent(240)).toBeGreaterThan(10);
    expect(gaugePercent(0)).toBe(2);
  });

  test("section IV shows which skills each phase called, and the workflow's skills never called", async () => {
    const g = await verdict(join(root, "fixture"));
    const by = (id: string) =>
      g.certificates.find((c) => c.template.name === id);
    expect(by("finished")?.skills).toEqual({
      phases: [
        {
          phase: "implement",
          workOrders: 3,
          calls: [
            { skill: "tdd", workOrders: 1 },
            { skill: "code-review", workOrders: 2 },
          ],
          subagents: 2,
        },
      ],
      neverCalled: ["codebase-design"],
    });
    expect(by("usage")?.skills).toBeNull();

    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text).toContain(
      "<b>implement</b> tdd in 1 of 3 work orders · code-review in 2 of 3 work orders · 2 sub-agents",
    );
    expect(page.text).toContain("never called: codebase-design");
    const older = await get("/gare/fixture/fixture-usage-a-1");
    expect(older.text).not.toContain("Skills called");
  });

  test("the works squares and incidents", async () => {
    const g = await verdict(join(root, "fixture"));
    const states = (id: string) =>
      g.certificates
        .find((c) => c.template.name === id)
        ?.works.map((w) => w.state);
    expect(states("finished")).toEqual(["clean", "incident", "clean"]);
    expect(states("infra")).toEqual(["incident", "not_run", "not_run"]);
    expect(states("usage")).toEqual(["clean", "clean", "not_run"]);
    expect(states("silent")).toEqual(["clean", "incident", "not_run"]);
  });

  test("stories passed counts accepted stories", async () => {
    const g = await verdict(join(root, "fixture"));
    const c = g.certificates.find((x) => x.template.name === "finished");
    const expected = new Set(
      CHECKS.filter((t) => t.workOrder <= 3).map((t) => t.story),
    ).size;
    expect(c?.storiesPassed).toBe(expected);
  });
});

describe("pages", () => {
  test("a note box appears only for a cantiere that didn't finish", async () => {
    const done = await get("/gare/fixture/fixture-finished-a-1");
    expect(done.text).not.toContain('class="note');
    const usage = await get("/gare/fixture/fixture-usage-a-1");
    expect(usage.text).toContain("Stopped by usage limit");
    const infra = await get("/gare/fixture/fixture-infra-a-1");
    expect(infra.text).toContain("Stopped by infrastructure failure");
    const dns = await get("/gare/fixture/fixture-dns-a-1");
    expect(dns.text).toContain('class="note did_not_start"');
    expect(dns.text).toContain("did not answer within 60 s");
  });

  test("Try it yourself shows while the apps are up and not after teardown", async () => {
    const up = await get("/gare/fixture/fixture-finished-a-1");
    expect(up.text).toContain("Try it yourself");
    expect(up.text).toContain("finished.example.app");
    const down = await get("/gare/old/old-finished-a-1");
    expect(down.status).toBe(200);
    expect(down.text).not.toContain("Try it yourself");
  });

  test("a checker error still shows the size and says the review is missing", async () => {
    const page = await get("/gare/fixture/fixture-cherr-a-1");
    expect(page.text).toContain("lines of code");
    expect(page.text).toContain("review: boom");
  });

  test("an app whose URL never opened to the public is an incident of the collaudo", async () => {
    const g = await verdict(join(root, "fixture"));
    const by = (id: string) =>
      g.certificates.find((c) => c.template.name === id);
    expect(by("cherr")?.cost.incidents).toContain(
      "Collaudo: the app's URL did not open to the public",
    );
    expect(by("finished")?.cost.incidents).not.toContain(
      "Collaudo: the app's URL did not open to the public",
    );
  });

  test("section II lists only the states present, with story names on hover", async () => {
    const page = await get("/gare/fixture/fixture-usage-a-1");
    expect(page.text).toContain("not attempted");
    expect(page.text).not.toContain("app never answered</span>");
    const first = CHECKS[0];
    expect(page.text).toContain(`#${first?.story} ${first?.name}`);
  });

  test("seal geometry is stable across renders and differs by name", async () => {
    const id = "fixture-finished-a-1";
    const a = await get(`/gare/fixture/${id}`);
    const b = await get(`/gare/fixture/${id}`);
    expect(a.text).toBe(b.text);
    const geo = sealGeometry(id);
    expect(a.text).toContain(
      `data-rotation="${geo.rotation}" data-dx="${geo.dx}" data-dy="${geo.dy}"`,
    );
    const other = await get("/gare/fixture/fixture-dns-a-1");
    expect(other.text).not.toContain(
      `data-rotation="${geo.rotation}" data-dx="${geo.dx}"`,
    );
    expect(sealGeometry(id)).toEqual(geo);
    expect(sealGeometry("x")).not.toEqual(sealGeometry("y"));
    expect(a.text).toContain("MR. COLLAUDO ★ FIXTURE ★ 28 · XI · 2026 ★");
  });

  test("section II has one square per story, grouped by work order", async () => {
    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text.match(/<i class="s-[a-z-]+" data-state=/gu)).toHaveLength(
      STORY_COUNT,
    );
    expect(page.text).toContain("<small>WO1</small>");
    expect(page.text).toContain("<small>WO3</small>");
  });

  test("section III scales the stacked bars to the largest cantiere", async () => {
    const big = await get("/gare/fixture/fixture-finished-a-1");
    expect(big.text).toContain('class="stack-bar" style="width:100.00%"');
    const small = await get("/gare/fixture/fixture-cherr-a-1");
    expect(small.text).toContain('class="stack-bar" style="width:10.00%"');
  });

  test("review reasons render backtick spans as code and escape the rest", async () => {
    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text).toContain(
      "structure &lt;ok&gt; in <code>src/a&lt;b&gt;.ts</code>, unpaired ` tick",
    );
  });

  test("section IV shows the cost and lists the incidents", async () => {
    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text).toContain("of a five-hour window");
    expect(page.text).toContain("WO2 implement: timeout");
  });

  test("the template commit links to GitHub", async () => {
    const page = await get("/gare/fixture/fixture-finished-a-1");
    expect(page.text).toContain(
      "https://github.com/acme/tpl/commit/abcdef1234567",
    );
  });

  test("the cover shows the seals in run order, the foreword and the provenance", async () => {
    const { text } = await get("/gare/fixture");
    const order = CASES.map((c) => text.indexOf(`fixture-${c.id}-a-1`));
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text).toContain("A &lt;quiet&gt; night.");
    expect(text).toContain("— Author of Collaudo");
    expect(text).toContain("weekly usage 12% → 41%");
    expect(text).toContain("https://github.com/acme/collaudo/tree/c0ffee1");
    expect(text).toContain("How Mr. Collaudo judges");
  });

  test("the index lists gare newest first and marks torn-down ones", async () => {
    const { text } = await get("/");
    expect(text.indexOf("/gare/fixture")).toBeLessThan(
      text.indexOf("/gare/old"),
    );
    expect(text).toContain("apps torn down");
    expect(text).toContain("WO1–3");
    expect(text).toContain("kanban@kanban-v1");
  });

  test("the judges page carries the caveats and the commit", async () => {
    const { text } = await get("/how-mr-collaudo-judges");
    expect(text).toContain("c0ffee1");
    expect(text).toContain("not a ranking");
    expect(text).toContain("round-robin");
    expect(text).toContain("reviewer varies");
  });

  test("a gara whose archive is broken is skipped, not fatal", async () => {
    const dir = join(root, "broken");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "gara.json"), "{");
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await get("/")).status).toBe(200);
      expect((await get("/gare/fixture")).status).toBe(200);
      expect(quiet).toHaveBeenCalled();
    } finally {
      quiet.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a gara still running has no pages yet, and is not an error", async () => {
    await writeGara(root, "running", "2026-11-28T21:00:00Z", false);
    const dir = join(root, "running");
    const meta: unknown = await Bun.file(join(dir, "gara.json")).json();
    await writeFile(
      join(dir, "gara.json"),
      JSON.stringify({ ...(isObj(meta) ? meta : {}), ended_at: null }),
    );
    const loud = spyOn(console, "error");
    try {
      expect((await get("/")).text).not.toContain("/gare/running");
      expect((await get("/gare/running")).status).toBe(404);
      expect(loud).not.toHaveBeenCalled();
    } finally {
      loud.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a malformed path is not found", async () => {
    expect((await get("/gare/%E0%A4%A")).status).toBe(404);
  });

  test("unknown paths are not found", async () => {
    expect((await get("/gare/nope")).status).toBe(404);
    expect((await get("/elsewhere")).status).toBe(404);
  });
});
