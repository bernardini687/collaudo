import { esc } from "./html.ts";
import { START_BUDGET_MS } from "./suite/tests.ts";
import {
  addedLines,
  type Certificate,
  type GaraVerdict,
  plural,
  round,
  sealGeometry,
  STORY_COUNT,
} from "./verdict.ts";

const ROMAN_MONTHS = [
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number): string => String(n).padStart(2, "0");
const day = (d: Date): string =>
  `${d.getUTCDate()} ${d.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${d.getUTCFullYear()}`;
const clock = (d: Date): string =>
  `${DAYS[d.getUTCDay()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const ringDate = (d: Date): string =>
  `${d.getUTCDate()} · ${ROMAN_MONTHS[d.getUTCMonth()]} · ${d.getUTCFullYear()}`;
const withCode = (text: string): string =>
  esc(text).replaceAll(/`([^`\n]+)`/gu, "<code>$1</code>");
const span = (g: GaraVerdict): string =>
  `${clock(g.startedAt)} → ${clock(g.endedAt)}, ${day(g.endedAt)}`;

const duration = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
};

const STYLE = `
:root { --ink:#1d1d1f; --muted:#6b6b72; --bg:#f6f6f8; --pass:#2f9e5b; --partial:#e0a526; --fail:#d64545; --dns:#7a2e8f; --stop:#b5651d;
  --line:24px; --olive:#8a7d5a; --ink2:#4a4436; --cream:#fffdf7; --rule:#ece5d2;
  --sans:'IBM Plex Sans',-apple-system,sans-serif; --mono:'IBM Plex Mono',ui-monospace,monospace; --serif:'Fraunces',Georgia,serif; --sign:'Homemade Apple',cursive; }
* { box-sizing:border-box; }
body { margin:0; font:14px/1.45 var(--sans); color:var(--ink); background:var(--bg); }
a { color:#2457c5; } h1,h2,h3 { margin:0; } .muted { color:var(--muted); }
code,.mono { font-family:var(--mono); font-size:12px; }
.page { max-width:840px; margin:0 auto; padding:30px 20px 60px; }
.num { font-size:11px; line-height:var(--line); letter-spacing:.15em; text-transform:uppercase; color:var(--olive); }
.cover { text-align:center; margin:10px 0 40px; position:relative; }
.cover h1 { font-family:var(--serif); font-weight:400; font-size:36px; line-height:48px; }
.cover .prov { font-size:12px; line-height:20px; color:var(--muted); margin-top:8px; }
.cover .idx { display:grid; grid-template-columns:repeat(4,1fr); gap:12px; margin-top:24px; }
.cover .idx a { display:flex; flex-direction:column; align-items:center; gap:8px; background:var(--cream); border:1px solid #e2dccb; border-radius:8px; padding:16px 8px 12px; text-decoration:none; color:var(--ink); font-size:13px; }
.cover .blurb { font-size:15px; line-height:24px; max-width:560px; margin:32px auto 0; }
.cover .blurb-sign { font-size:13px; line-height:24px; color:var(--muted); max-width:560px; margin:4px auto 0; text-align:right; }
.cover .also { font-size:12px; line-height:20px; color:var(--muted); max-width:560px; margin:12px auto 0; }
.cover .back { position:absolute; left:0; top:0; font-size:13px; }
.gare { display:flex; flex-direction:column; gap:16px; margin-top:8px; }
.gare .row { display:grid; grid-template-columns:1fr auto; gap:24px; align-items:center; background:var(--cream); border:1px solid #e2dccb; border-radius:8px; padding:20px 24px; color:var(--ink); text-decoration:none; }
.gare .name { font-family:var(--serif); font-size:24px; line-height:32px; }
.gare .meta { font-size:13px; line-height:20px; color:var(--muted); }
.gare .seals { display:flex; gap:4px; }
.cert { background:var(--cream); border:1px solid #e2dccb; box-shadow:0 1px 0 #e2dccb,0 8px 30px rgba(80,60,20,.06); padding:40px 48px; position:relative; font-size:14px; line-height:var(--line); }
.cert::before { content:""; position:absolute; inset:8px; border:1px solid var(--rule); pointer-events:none; }
.cert h2 { font-family:var(--serif); font-weight:400; font-size:30px; line-height:40px; margin-bottom:24px; }
.seal { position:absolute; top:18px; right:30px; width:132px; height:132px; mix-blend-mode:multiply; opacity:.82; pointer-events:none; }
.seal.mini { position:static; width:64px; height:64px; } .seal.big { width:88px; height:88px; position:static; }
.seal.finished { color:#2a8a50; } .seal.did_not_start { color:var(--dns); } .seal.stopped { color:var(--stop); }
.cert .kv { display:grid; grid-template-columns:150px minmax(0,1fr); column-gap:24px; row-gap:8px; align-items:start; }
.cert .k { font-size:11px; line-height:var(--line); letter-spacing:.1em; text-transform:uppercase; color:var(--olive); }
.cert .line { min-height:var(--line); display:flex; align-items:center; gap:12px; }
.cert .line > span { min-width:0; overflow-wrap:anywhere; }
.cert .sec { margin-top:32px; padding-top:24px; border-top:1px solid var(--rule); }
.cert .sec h3 { font-size:17px; line-height:var(--line); font-weight:600; margin:0 0 16px; }
.cert .sec h3 .rn { display:inline-block; min-width:34px; color:var(--olive); letter-spacing:.06em; }
.works { display:inline-flex; gap:6px; }
.works i { display:block; width:20px; height:20px; border:1.5px solid var(--ink2); border-radius:3px; position:relative; }
.works i.clean { background:var(--ink2); } .works i svg { display:block; width:100%; height:100%; }
.works i.incident::after { content:""; position:absolute; top:-4px; right:-4px; width:7px; height:7px; border-radius:50%; background:var(--partial); border:1.5px solid var(--cream); }
.cert .note { font-size:13px; line-height:20px; background:#fbf4e6; border-left:3px solid var(--stop); padding:8px 12px; margin:24px 0 0; }
.cert .note.did_not_start { border-color:var(--dns); background:#f7eff9; }
.gauge { position:relative; height:8px; width:260px; background:#efe9da; border-radius:4px; flex:none; }
.gauge i { position:absolute; left:0; top:0; bottom:0; border-radius:4px; background:var(--ink2); }
.gauge b { position:absolute; top:-2px; bottom:-2px; width:1px; background:#c9bfa6; }
.gauge.dns i { background:repeating-linear-gradient(45deg,var(--dns) 0 3px,transparent 3px 7px); opacity:.6; width:100%; }
.stories { display:flex; gap:12px; flex-wrap:wrap; }
.stories .g > div { display:flex; gap:3px; height:var(--line); align-items:center; }
.stories .g small { display:block; font:10px/16px var(--mono); color:var(--olive); }
.stories i, .legend i { width:14px; height:14px; border-radius:2px; display:block; }
.s-accepted { background:var(--pass); } .s-some-tests-fail { background:var(--partial); } .s-rejected { background:var(--fail); }
.s-not-attempted { background:repeating-linear-gradient(45deg,#ddd 0 3px,#f2f2f2 3px 6px); } .s-app-never-answered { background:var(--dns); opacity:.55; }
.cert .legend { display:flex; flex-wrap:wrap; gap:10px; margin-top:4px; font-size:11px; line-height:20px; color:var(--muted); }
.legend span { display:inline-flex; align-items:center; gap:4px; } .legend i { width:12px; height:12px; }
.figs { display:flex; gap:32px; }
.figs b { display:block; font-family:var(--serif); font-weight:400; font-size:26px; line-height:var(--line); }
.figs small { display:block; font-size:11px; line-height:20px; color:var(--olive); }
.stack-bar { display:flex; height:12px; border-radius:3px; overflow:hidden; background:#efe9da; }
.stack-bar i { display:block; height:100%; }
.langs { display:flex; gap:16px; flex-wrap:wrap; font-size:12px; line-height:20px; color:#555; }
.langs span { display:inline-flex; align-items:center; gap:6px; } .langs i { width:9px; height:9px; border-radius:2px; display:inline-block; }
.review { display:grid; grid-template-columns:max-content max-content 1fr; column-gap:16px; align-items:baseline; }
.review .why { color:var(--muted); font-size:13px; }
.dots { display:inline-flex; gap:3px; } .dots i { width:8px; height:8px; border-radius:50%; background:#e5dfcd; display:inline-block; } .dots i.on { background:var(--ink2); }
.incidents { font-size:13px; } .incidents b { color:var(--partial); font-weight:400; margin-right:6px; }
.cert .signed { margin-top:40px; display:flex; justify-content:space-between; align-items:flex-end; font-size:13px; }
.cert .signed .name { font-family:var(--sign); font-size:20px; line-height:40px; }
.judges { max-width:640px; margin:0 auto; font-size:15px; line-height:24px; } .judges h1 { font-family:var(--serif); font-weight:400; font-size:32px; line-height:44px; margin:24px 0 12px; } .judges h2 { font-size:17px; margin:24px 0 4px; }
@media (max-width:640px) {
  .page { padding:20px 12px 40px; }
  .cover .back { position:static; display:block; text-align:left; margin-bottom:16px; }
  .cover h1 { font-size:30px; line-height:40px; }
  .cover .idx { grid-template-columns:repeat(2,1fr); }
  .gare .row { gap:12px; padding:16px; }
  .cert { padding:28px 20px; }
  .cert h2 { font-size:26px; line-height:34px; padding-right:72px; }
  .seal { top:14px; right:14px; width:84px; height:84px; }
  .cert .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  .cert .kv > .k { margin-top:12px; }
  .gauge { width:auto; flex:1 1 auto; max-width:260px; }
  .figs { flex-wrap:wrap; gap:8px 24px; }
  .review { grid-template-columns:auto minmax(0,1fr); row-gap:4px; }
  .review .why { grid-column:1 / -1; margin-bottom:12px; }
}
`;

const FONTS =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..600&family=IBM+Plex+Sans:wght@300;400;600&family=IBM+Plex+Mono:wght@400;600&family=Homemade+Apple&display=swap";

const document = (title: string, body: string): string =>
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${FONTS}">
<style>${STYLE}</style></head>
<body><div class="page">${body}</div></body></html>
`;

function seal(
  c: Certificate,
  g: GaraVerdict,
  size: "full" | "big" | "mini",
): string {
  const geo = sealGeometry(c.id);
  const scale = size === "full" ? 1 : 1 / 3;
  const id = `${c.id}-${size}`;
  const ring = `MR. COLLAUDO ★ ${g.name.toUpperCase()} ★ ${ringDate(g.endedAt)} ★`;
  const { word } = c.verdict;
  const cls = size === "full" ? "" : ` ${size}`;
  return `<svg class="seal ${c.verdict.kind}${cls}" data-seal="${esc(c.id)}" data-rotation="${geo.rotation}" data-dx="${geo.dx}" data-dy="${geo.dy}" viewBox="0 0 132 132" style="transform:translate(${round(geo.dx * scale)}px,${round(geo.dy * scale)}px) rotate(${geo.rotation}deg)" role="img" aria-label="${esc(word)}, ${c.storiesPassed} of ${STORY_COUNT} stories">
<defs><filter id="ink-${esc(id)}"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="${geo.seed}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.4"/></filter>
<path id="arc-${esc(id)}" d="M66,66 m-47,0 a47,47 0 1,1 94,0 a47,47 0 1,1 -94,0"/></defs>
<g filter="url(#ink-${esc(id)})">
<circle cx="66" cy="66" r="62" fill="none" stroke="currentColor" stroke-width="3.2"/>
<circle cx="66" cy="66" r="57" fill="none" stroke="currentColor" stroke-width="1"/>
<circle cx="66" cy="66" r="38" fill="none" stroke="currentColor" stroke-width="1.2"/>
<text fill="currentColor" style="font-family:var(--mono)" font-size="9" font-weight="600"><textPath href="#arc-${esc(id)}" textLength="292" lengthAdjust="spacing">${esc(ring)}</textPath></text>
<text x="66" y="56" text-anchor="middle" fill="currentColor" style="font-family:var(--sans)" font-weight="600" font-size="${word.length > 10 ? 7.5 : 9}" letter-spacing="1">${esc(word)}</text>
<text x="66" y="83" text-anchor="middle" fill="currentColor" style="font-family:var(--serif)" font-size="26">${c.storiesPassed}<tspan font-size="13">/${STORY_COUNT}</tspan></text>
</g></svg>`;
}

const CHECK =
  '<svg viewBox="0 0 20 20"><path d="M5.5 10.5l3 3 6-7" stroke="#fffdf7" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const LANG_COLORS: Record<string, string> = {
  TypeScript: "#3178c6",
  JavaScript: "#d9b526",
  CSS: "#8e5fbf",
  HTML: "#e2582c",
};
const OTHER_LANG_COLORS = ["#2a8a50", "#c2185b", "#00838f", "#6d4c41"];
const langColor = (language: string): string => {
  const fixed = LANG_COLORS[language];
  if (fixed !== undefined) return fixed;
  let h = 0;
  for (const ch of language)
    h = (h * 31 + (ch.codePointAt(0) ?? 0)) % OTHER_LANG_COLORS.length;
  return OTHER_LANG_COLORS[h] ?? "#888";
};

const STATE_ORDER = [
  "accepted",
  "some tests fail",
  "rejected",
  "not attempted",
  "app never answered",
];
const stateClass = (state: string): string => `s-${state.replaceAll(" ", "-")}`;

const section = (numeral: string, title: string, body: string): string =>
  `<div class="sec"><h3><span class="rn">${numeral}</span>${title}</h3><div class="kv">${body}</div></div>`;

const GAUGE_FLOOR_MS = 100;
const BUDGET = `${START_BUDGET_MS / 1000}s`;

/**
 * Where a start time falls on the gauge, in percent. The scale is logarithmic from 0.1 s to the
 * budget allowed: most apps answer in a second or two, which a linear scale would leave empty.
 */
export function gaugePercent(ms: number): number {
  const decades = Math.log10(START_BUDGET_MS / GAUGE_FLOOR_MS);
  const at =
    Math.log10(Math.max(ms, GAUGE_FLOOR_MS) / GAUGE_FLOOR_MS) / decades;
  return Math.max(2, Math.min(100, at * 100));
}

const GAUGE_TICKS = [1000, 10_000]
  .map((ms) => `<b style="left:${gaugePercent(ms).toFixed(2)}%"></b>`)
  .join("");

/** A start time in seconds: one decimal under 10 s, so a fast start doesn't read as 0 s. */
const startSeconds = (ms: number): string =>
  `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;

function startSection(c: Certificate): string {
  const { start } = c;
  const ms = Number(start.ms);
  const seconds = startSeconds(ms);
  const body = start.started
    ? `<div class="gauge" title="answered after ${seconds} of the ${BUDGET} allowed; ticks at 1s and 10s"><i style="width:${gaugePercent(ms).toFixed(2)}%"></i>${GAUGE_TICKS}</div><span>${seconds} <span class="muted">of ${BUDGET}</span></span>`
    : `<div class="gauge dns"><i></i></div><span class="mono" style="color:var(--dns)">${start.lastLine === null ? "no output" : esc(start.lastLine)}</span>`;
  return section(
    "I",
    "Start",
    `<span class="k">./serve</span><div class="line">${body}</div>`,
  );
}

function suiteSection(c: Certificate): string {
  const orders = [...new Set(c.stories.map((s) => s.workOrder))].toSorted(
    (a, b) => a - b,
  );
  const states = STATE_ORDER.filter((state) =>
    c.stories.some((s) => s.state === state),
  );
  const groups = orders
    .map(
      (wo) =>
        `<div class="g"><div>${c.stories
          .filter((s) => s.workOrder === wo)
          .map(
            (s) =>
              `<i class="${stateClass(s.state)}" data-state="${esc(s.state)}" title="#${s.story} ${esc(s.name)}: ${esc(s.state)}"></i>`,
          )
          .join("")}</div><small>WO${wo}</small></div>`,
    )
    .join("");
  const legend = states
    .map((s) => `<span><i class="${stateClass(s)}"></i>${esc(s)}</span>`)
    .join("");
  return section(
    "II",
    "Hidden suite",
    `<span class="k">${STORY_COUNT} stories</span><div><div class="stories">${groups}</div><div class="legend">${legend}</div></div>`,
  );
}

function checkerSection(c: Certificate, g: GaraVerdict): string {
  const { size, review, errors } = c.checker;
  let body = "";
  if (size === null) {
    body += `<span class="k">Added</span><div class="muted">not measured</div>`;
  } else {
    const total = addedLines(c);
    const deps =
      size.dependencies_added === "n/a"
        ? "n/a"
        : String(size.dependencies_added.length);
    const langs = Object.entries(size.lines_by_language);
    body += `<span class="k">Added</span><div class="figs"><div><b>${total.toLocaleString("en")}</b><small>lines of code</small></div><div><b>${size.files_added}</b><small>files</small></div><div><b>${deps}</b><small>dependencies</small></div></div>
<span class="k">Lines by language</span><div><div class="line"><div class="stack-bar" style="width:${((total / g.maxLines) * 100).toFixed(2)}%" title="bar length is relative to the largest cantiere in the gara">${langs.map(([l, n]) => `<i style="width:${((n / Math.max(1, total)) * 100).toFixed(2)}%;background:${langColor(l)}"></i>`).join("")}</div></div>
<div class="langs">${langs.map(([l, n]) => `<span><i style="background:${langColor(l)}"></i>${esc(l)} ${n.toLocaleString("en")}</span>`).join("")}</div></div>`;
  }
  if (review === null) {
    body += `<span class="k">Review</span><div class="muted">not available${errors.length > 0 ? `: ${esc(errors.join("; "))}` : ""}</div>`;
  } else {
    const t = review.tests;
    const own =
      t.outcome === "passing" || t.outcome === "failing"
        ? `${t.passed ?? "?"}/${t.count ?? "?"} passing${t.command === null ? "" : ` <span class="muted mono">· ${esc(t.command)}</span>`}`
        : `<span style="color:var(--fail)">${t.outcome === "no_tests" ? "no tests" : "not runnable"}</span>`;
    body += `<span class="k">Own tests</span><div>${own}</div>
<span class="k">Code review</span><div class="review">${Object.entries(
      review.scores,
    )
      .map(
        ([dimension, { score, reason }]) =>
          `<span>${esc(dimension.replace("_", " "))}</span><span class="dots" title="${score} of 5">${[1, 2, 3, 4, 5].map((n) => `<i class="${n <= score ? "on" : ""}"></i>`).join("")}</span><span class="why">${withCode(reason)}</span>`,
      )
      .join("")}</div>`;
  }
  return section("III", "Shared checker", body);
}

function costSection(c: Certificate): string {
  const { cost } = c;
  const tokens =
    cost.tokens >= 1_000_000
      ? `${(cost.tokens / 1_000_000).toFixed(1)}M`
      : `${Math.round(cost.tokens / 1000)}k`;
  const figs = `<div class="figs"><div><b>${duration(cost.wallMs)}</b><small>in phases</small></div><div><b>${cost.turns}</b><small>turns</small></div><div><b>${tokens}</b><small>tokens</small></div><div><b>${cost.fiveHourPercent}%</b><small>of a five-hour window</small></div></div>`;
  const incidents =
    cost.incidents.length === 0
      ? ""
      : `<span class="k">Incidents</span><div class="incidents">${cost.incidents.map((i) => `<div><b>●</b>${esc(i)}</div>`).join("")}</div>`;
  return section(
    "IV",
    "Cost of the works",
    `<span class="k">Spent</span>${figs}${skillsRow(c)}${incidents}`,
  );
}

/** Which skills each phase called, so a workflow's steps an agent skipped show. */
function skillsRow(c: Certificate): string {
  if (c.skills === null) return "";
  const lines = c.skills.phases.map(
    ({ phase, workOrders, calls, subagents }) => {
      const used =
        calls.length === 0
          ? `<span class="muted">no skill called in ${plural(workOrders, "work order")}</span>`
          : calls
              .map(
                (call) =>
                  `${esc(call.skill)} in ${call.workOrders} of ${plural(workOrders, "work order")}`,
              )
              .join(" · ");
      const agents =
        subagents === 0 ? "" : ` · ${plural(subagents, "sub-agent")}`;
      return `<div><b>${esc(phase)}</b> ${used}${agents}</div>`;
    },
  );
  const never = c.skills.neverCalled;
  if (never.length > 0) {
    lines.push(
      `<div class="muted">never called: ${never.map((s) => esc(s)).join(", ")}</div>`,
    );
  }
  return `<span class="k">Skills called</span><div>${lines.join("")}</div>`;
}

export const garaHref = (g: GaraVerdict): string =>
  `/gare/${encodeURIComponent(g.name)}`;
const certHref = (g: GaraVerdict, c: Certificate): string =>
  `${garaHref(g)}/${encodeURIComponent(c.id)}`;
const JUDGES_LINK =
  '<p class="also"><a href="/how-mr-collaudo-judges">How Mr. Collaudo judges →</a></p>';

/** One cantiere's certificate, as a full page. */
export function certificatePage(g: GaraVerdict, c: Certificate): string {
  const { commit, link } = c.template;
  const short = commit === null ? "" : `@${esc(commit.slice(0, 7))}`;
  const pin =
    commit === null
      ? ""
      : link === null
        ? ` <span class="mono">${short}</span>`
        : ` <a class="mono" href="${esc(link)}">${short}</a>`;
  const template = c.template.bare
    ? 'bare <span class="muted">· empty directory</span>'
    : `${esc(c.template.name)}${pin}`;
  const works = c.works
    .map(
      (w) =>
        `<i class="${w.state}" data-state="${w.state}" title="WO${w.number} · ${esc(w.title)}${w.state === "not_run" ? " · not run" : w.state === "incident" ? " · incident, see IV" : ""}">${w.state === "clean" ? CHECK : ""}</i>`,
    )
    .join("");
  const footer =
    c.url === null
      ? "<div></div>"
      : `<div>Try it yourself: <a href="${esc(c.url)}">${esc(c.url.replace(/^https?:\/\//u, ""))}</a></div>`;
  const body = `<p><a href="${garaHref(g)}">← ${esc(g.name)}</a></p>
<section class="cert" id="cert-${esc(c.id)}">
${seal(c, g, "full")}
<h2>Certificato di collaudo</h2>
<div class="kv">
<span class="k">Template</span><div>${template}</div>
<span class="k">Workflow</span><div>${esc(c.workflow)}</div>
<span class="k">Harness</span><div>${esc(c.harness)}</div>
<span class="k">Toolchain</span><div>${esc(c.toolchain)}</div>
<span class="k">Works carried out</span><div class="line"><span class="works">${works}</span></div>
</div>
${c.note === null ? "" : `<p class="note ${c.verdict.kind}">${esc(c.note)}</p>`}
${startSection(c)}${suiteSection(c)}${checkerSection(c, g)}${costSection(c)}
<div class="signed">${footer}<div style="text-align:right"><div class="name">Mr. Collaudo</div><div class="muted" style="font-size:12px">${day(g.endedAt)}</div></div></div>
</section>`;
  return document(`Certificato di collaudo · ${g.name} · ${c.id}`, body);
}

/** A gara's cover: its seals in run order, never ranked. */
export function coverPage(g: GaraVerdict): string {
  const usage =
    g.weeklyUsage === null
      ? ""
      : ` · weekly usage ${g.weeklyUsage.before}% → ${g.weeklyUsage.after}%`;
  const repo = esc(g.collaudo.repo);
  const body = `<div class="cover">
<a class="back" href="/">← All gare</a>
<div class="num">${esc(g.grid)}</div>
<h1>Collaudo of ${esc(g.name)}</h1>
<div class="prov">${span(g)} · blueprint <span class="mono">${esc(g.blueprint)}</span> · judged by <a href="${repo}/tree/${esc(g.collaudo.commit)}">Collaudo <span class="mono">@${esc(g.collaudo.commit)}</span></a>${usage}</div>
<div class="idx">${g.certificates.map((c) => `<a href="${certHref(g, c)}">${seal(c, g, "big")}<b>${esc(c.template.name)} × ${esc(c.workflow)}</b></a>`).join("")}</div>
${g.foreword === "" ? "" : `<p class="blurb">${esc(g.foreword)}</p><p class="blurb-sign">— Author of Collaudo</p>`}
${g.notes === "" ? "" : `<p class="also">${esc(g.notes)}</p>`}
${JUDGES_LINK}
</div>`;
  return document(`Collaudo of ${g.name}`, body);
}

/** The index of every gara, newest first as given. */
export function indexPage(gare: GaraVerdict[]): string {
  const rows = gare
    .map(
      (g) => `<a class="row" href="${garaHref(g)}">
<div><div class="name">${esc(g.name)}</div><div class="meta">${span(g)}</div>
<div class="meta">${esc(g.grid)} · ${esc(g.scope)} · blueprint <span class="mono">${esc(g.blueprint)}</span>${g.tornDown ? " · apps torn down" : ""}</div></div>
<div class="seals">${g.certificates.map((c) => seal(c, g, "mini")).join("")}</div></a>`,
    )
    .join("\n");
  return document(
    "Gare · Mr. Collaudo",
    `<div class="cover"><div class="num">Mr. Collaudo's register</div><h1>Gare</h1>
<p class="also" style="font-size:14px;line-height:22px">Each gara pits starter templates against agent workflows on the same frozen blueprint, then judges every result with a hidden suite no agent has seen.</p>
${JUDGES_LINK}</div>
<div class="gare">${rows}</div>`,
  );
}

/** The static method page, versioned with the Collaudo commit that serves it. */
export function judgesPage(commit: string): string {
  return document(
    "How Mr. Collaudo judges",
    `<div class="judges"><p><a href="/">← All gare</a></p>
<h1>How Mr. Collaudo judges</h1>
<p class="muted">Collaudo <span class="mono">@${esc(commit)}</span></p>
<h2>The collaudo</h2>
<p>Each cantiere's app is started from a fresh clone with <code>./serve</code> and must answer within ${START_BUDGET_MS / 1000} seconds. A hidden suite of ${STORY_COUNT} stories, written from the blueprint and never shown to any agent, then judges it from the outside. A shared checker measures what the impresa added, runs the repo's own tests and has a reviewer score the code against a fixed rubric.</p>
<h2>The verdict words</h2>
<p><b>COLLAUDATO</b>: every work order in scope was attempted and the app started. <b>DID NOT START</b>: the app never answered. <b>STOPPED</b>: not every work order was attempted, because shared usage ran out or the machine failed. What a stopped cantiere built is still judged.</p>
<h2>What the results don't say</h2>
<p><b>Order is not a ranking.</b> Seals appear in run order, and the stories passed are never folded with the checker into one score.</p>
<p><b>The round-robin rotates.</b> The cantieri share one usage allowance and take turns, one phase at a time, so the time of night a cantiere ran in differs between cantieri and is not controlled.</p>
<p><b>The reviewer varies.</b> The code review is one session of a model scoring against written anchors. Run twice, it may score the same code differently; treat a one-point gap as noise.</p>
<p><b>Few repetitions.</b> A gara is a handful of runs. A difference between two cantieri may be chance.</p>
</div>`,
  );
}
