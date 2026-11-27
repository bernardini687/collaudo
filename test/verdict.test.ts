import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pagesHandler } from "../src/serve.ts";
import { foldGrid } from "../src/suite/fold.ts";
import { TESTS } from "../src/suite/tests.ts";
import { sealGeometry, STORY_COUNT, verdict } from "../src/verdict.ts";

const WORK_ORDERS = [1, 2, 3].map(
  (n) => `blueprint/work-orders/0${n}-order-${n}.md`,
);

const CASES = [
  { id: "finished", scaffold: "bun create acme/tpl ." },
  { id: "dns", scaffold: "" },
  { id: "usage", scaffold: "" },
  { id: "infra", scaffold: "" },
  { id: "stopdns", scaffold: "" },
  { id: "cherr", scaffold: "" },
  { id: "silent", scaffold: "" },
];

const configFor = (name: string, workOrders: number | "all") => `
name: ${name}
blueprint: kanban@kanban-v1
templates:
${CASES.map((c) => `  - { name: ${c.id}, scaffold: "${c.scaffold}" }`).join("\n")}
workflows: [workflows/a.yaml]
repetitions: 1
work_orders: ${workOrders}
foreword: A <quiet> night.
notes: Mind the variance.
`;

function phase(wo: number, outcome = "ok", flags: object = {}) {
  return {
    work_order: WORK_ORDERS[wo - 1],
    phase: "implement",
    outcome,
    flags: {
      empty_diff: false,
      asked: false,
      head_moved: false,
      unexpected_skills: [],
      permission_denials: [],
      ...flags,
    },
    wall_ms: 600_000,
    turns: 10,
    tokens: { "claude-x": { inputTokens: 1000, outputTokens: 500 } },
    five_hour: { first: 0.1, last: 0.15 },
    harness_version: "2.1.0",
  };
}

const review = {
  scores: Object.fromEntries(
    ["structure", "readability", "test_quality", "robustness"].map((d) => [
      d,
      { score: 4, reason: `${d} <ok>` },
    ]),
  ),
  tests: {
    command: "bun test",
    count: 5,
    passed: 5,
    failed: 0,
    outcome: "passing",
  },
};

interface Case {
  started: boolean;
  orders: number[];
  checkerError?: boolean;
  incident?: boolean;
  /** A work order whose later phase never ran. */
  partial?: number;
}

async function writeCantiere(dir: string, gara: string, id: string, c: Case) {
  const record = join(dir, "cantieri", `${gara}-${id}-a-1`);
  await mkdir(record, { recursive: true });
  await writeFile(
    join(record, "provisioning.json"),
    JSON.stringify({
      template_commit: "abcdef1234567",
      toolchain: { bun: "1.3.4", claude: "2.1.0", git: "2.0" },
    }),
  );
  await writeFile(
    join(record, "phases.jsonl"),
    c.orders
      .flatMap((wo) => [
        (c.incident ?? false) && wo === 2 ? phase(wo, "timeout") : phase(wo),
        ...(c.partial === wo
          ? [{ ...phase(wo, "not_run"), phase: "review" }]
          : []),
      ])
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  const results = c.started
    ? TESTS.filter((t) => t.workOrder <= 3).map((t) => ({
        story: t.story,
        passed: true,
      }))
    : [];
  const stories = foldGrid(TESTS, results, {
    started: c.started,
    attemptedWorkOrders: new Set(c.orders),
  });
  await writeFile(
    join(record, "collaudo.json"),
    JSON.stringify({
      started: c.started,
      start_ms: c.started ? 21_000 : null,
      last_line: c.started ? null : "sh: vite: not found",
      stories,
      checker:
        (c.checkerError ?? false)
          ? {
              outcome: "error",
              size: {
                lines_by_language: { TypeScript: 100 },
                files_added: 3,
                dependencies_added: [],
              },
              review: null,
              errors: ["review: boom"],
            }
          : {
              outcome: "ok",
              size: {
                lines_by_language: { TypeScript: 800, CSS: 200 },
                files_added: 9,
                dependencies_added: ["a", "b"],
              },
              review,
              errors: [],
            },
    }),
  );
}

async function writeGara(
  root: string,
  name: string,
  startedAt: string,
  tornDown: boolean,
) {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "gara.yaml"), configFor(name, 3));
  const cases: Record<string, Case> = {
    finished: { started: true, orders: [1, 2, 3], incident: true },
    dns: { started: false, orders: [1, 2, 3] },
    usage: { started: true, orders: [1, 2] },
    infra: { started: true, orders: [1] },
    stopdns: { started: false, orders: [1] },
    cherr: { started: true, orders: [1, 2, 3], checkerError: true },
    silent: { started: true, orders: [1, 2], partial: 2 },
  };
  for (const [id, c] of Object.entries(cases)) {
    await writeCantiere(dir, name, id, c);
  }
  await writeFile(
    join(dir, "gara.json"),
    JSON.stringify({
      collaudo: { commit: "c0ffee1", repo: "https://github.com/acme/collaudo" },
      started_at: startedAt,
      ended_at: "2026-11-28T07:12:00Z",
      weekly_usage: { before: 12, after: 41 },
      torn_down: tornDown,
      work_orders: WORK_ORDERS,
      stopped: {
        [`${name}-usage-a-1`]: "usage_limit",
        [`${name}-infra-a-1`]: "infrastructure_failure",
        [`${name}-stopdns-a-1`]: "infrastructure_failure",
      },
      recoveries: {
        [`${name}-infra-a-1`]: [{ work_order: 1, note: "wedged, restored" }],
      },
      urls: Object.fromEntries(
        CASES.map((c) => [
          `${name}-${c.id}-a-1`,
          `https://${c.id}.example.app`,
        ]),
      ),
    }),
  );
}

let root = "";
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "collaudo-verdict-"));
  await writeGara(root, "fixture", "2026-11-27T21:00:00Z", false);
  await writeGara(root, "old", "2026-11-20T21:00:00Z", true);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const handler = () => pagesHandler({ root, commit: "c0ffee1" });
const get = async (path: string) => {
  const response = await handler()(new Request(`http://x${path}`));
  return { status: response.status, text: await response.text() };
};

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
      TESTS.filter((t) => t.workOrder <= 3).map((t) => t.story),
    ).size;
    expect(passed("finished")).toBe(all);
    expect(passed("cherr")).toBe(all);
    expect(passed("dns")).toBe(0);
    expect(passed("stopdns")).toBe(0);
    expect(passed("usage")).toBeGreaterThan(passed("infra"));
    expect(passed("infra")).toBeGreaterThan(0);
    expect(passed("usage")).toBeLessThan(all);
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
      TESTS.filter((t) => t.workOrder <= 3).map((t) => t.story),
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

  test("section II lists only the states present, with story names on hover", async () => {
    const page = await get("/gare/fixture/fixture-usage-a-1");
    expect(page.text).toContain("not attempted");
    expect(page.text).not.toContain("app never answered</span>");
    const first = TESTS[0];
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

  test("a malformed path is not found", async () => {
    expect((await get("/gare/%E0%A4%A")).status).toBe(404);
  });

  test("unknown paths are not found", async () => {
    expect((await get("/gare/nope")).status).toBe(404);
    expect((await get("/elsewhere")).status).toBe(404);
  });
});
