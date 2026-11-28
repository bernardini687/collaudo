import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { foldGrid } from "../src/suite/fold.ts";
import { CHECKS } from "../src/suite/tests.ts";

const WORK_ORDERS = [1, 2, 3].map(
  (n) => `blueprint/work-orders/0${n}-order-${n}.md`,
);

/** Stories a fully attempted cantiere of the fixture gara has accepted. */
export const PASSED = new Set(
  CHECKS.filter((t) => t.workOrder <= 3).map((t) => t.story),
).size;

export const CASES = [
  { id: "finished", scaffold: "bun create acme/tpl ." },
  { id: "dns", scaffold: "" },
  { id: "usage", scaffold: "" },
  { id: "infra", scaffold: "" },
  { id: "stopdns", scaffold: "" },
  { id: "cherr", scaffold: "" },
  { id: "silent", scaffold: "" },
];

const configFor = (name: string) => `
name: ${name}
blueprint: kanban@kanban-v1
templates:
${CASES.map((c) => `  - { name: ${c.id}, scaffold: "${c.scaffold}" }`).join("\n")}
workflows: [workflows/a.yaml]
repetitions: 1
work_orders: 3
foreword: A <quiet> night.
notes: Mind the variance.
`;

function phase(wo: number, outcome = "ok") {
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
      { score: 4, reason: `${d} <ok> in \`src/a<b>.ts\`, unpaired \` tick` },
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

/** What the finished case's phases called, by work order. */
const CALLS: Record<number, { skills_called: string[]; subagents: number }> = {
  1: { skills_called: ["tdd", "code-review"], subagents: 2 },
  2: { skills_called: ["code-review"], subagents: 0 },
  3: { skills_called: [], subagents: 0 },
};

interface Case {
  started: boolean;
  /** Its phase records keep the skills called; the others predate that. */
  calls?: boolean;
  orders: number[];
  checkerError?: boolean;
  incident?: boolean;
  /** A work order whose later phase never ran. */
  partial?: number;
  /** Its app's URL never opened to the public. */
  urlClosed?: boolean;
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
        {
          ...((c.incident ?? false) && wo === 2
            ? phase(wo, "timeout")
            : phase(wo)),
          ...((c.calls ?? false) ? CALLS[wo] : {}),
        },
        ...(c.partial === wo
          ? [{ ...phase(wo, "not_run"), phase: "review" }]
          : []),
      ])
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  const results = c.started
    ? CHECKS.filter((t) => t.workOrder <= 3).map((t) => ({
        story: t.story,
        passed: true,
      }))
    : [];
  const stories = foldGrid(CHECKS, results, {
    started: c.started,
    attemptedWorkOrders: new Set(c.orders),
  });
  await writeFile(
    join(record, "collaudo.json"),
    JSON.stringify({
      started: c.started,
      start_ms: c.started ? 21_000 : null,
      ...((c.urlClosed ?? false) ? { url_public: false } : {}),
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

export async function writeGara(
  root: string,
  name: string,
  startedAt: string,
  tornDown: boolean,
) {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "gara.yaml"), configFor(name));
  const cases: Record<string, Case> = {
    finished: { started: true, orders: [1, 2, 3], incident: true, calls: true },
    dns: { started: false, orders: [1, 2, 3] },
    usage: { started: true, orders: [1, 2] },
    infra: { started: true, orders: [1] },
    stopdns: { started: false, orders: [1] },
    cherr: {
      started: true,
      orders: [1, 2, 3],
      checkerError: true,
      urlClosed: true,
    },
    silent: { started: true, orders: [1, 2], partial: 2 },
  };
  for (const [id, c] of Object.entries(cases)) {
    await writeCantiere(dir, name, id, c);
  }
  await mkdir(join(dir, "bundles", "a"), { recursive: true });
  await writeFile(
    join(dir, "bundles", "a", "manifest.json"),
    JSON.stringify({
      skills: Object.fromEntries(
        ["implement", "tdd", "code-review", "codebase-design"].map((k) => [
          k,
          { kind: "built-in" },
        ]),
      ),
      phases: [
        {
          name: "implement",
          prompt: "/implement {work_order}",
          model: "m",
          effort: "medium",
          timeout: "45m",
        },
      ],
    }),
  );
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
