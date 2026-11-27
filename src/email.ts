import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, type ExecResult, type Fleet } from "./fleet.ts";
import { MAIN_SPRITE } from "./gara.ts";
import { esc } from "./pages.ts";
import { GATE } from "./runner.ts";
import { summarise } from "./stream.ts";
import {
  STORY_COUNT,
  type Certificate,
  type GaraVerdict,
  verdict,
} from "./verdict.ts";

/** What the mailer sends: the deterministic email, with his signature as an inline image. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  inline: {
    contentId: string;
    filename: string;
    contentType: string;
    content: string;
  }[];
}

/** The seam to the outside world: the fake mailer records what it is given. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export const MISSING_NOTE =
  "Mr. Collaudo had better things to do so his personal note is missing.";

const SIGNATURE_ID = "mr-collaudo-signature";
const SIGNATURE_FILE = new URL("../assets/signature.png", import.meta.url);

const plural = (n: number) => (n === 1 ? "certificate" : "certificates");

const outcome = (c: Certificate): string =>
  c.verdict.kind === "finished"
    ? "finished"
    : c.verdict.kind === "did_not_start"
      ? "did not start"
      : c.cause === null
        ? "stopped"
        : `stopped by ${c.cause}`;

/** The impresa, and its repetition when the gara has several cantieri of it. */
const label = (c: Certificate, all: Certificate[]): string => {
  const impresa = `${c.template.name} × ${c.workflow}`;
  const shared = all.some(
    (o) =>
      o !== c &&
      o.template.name === c.template.name &&
      o.workflow === c.workflow,
  );
  return shared ? `${impresa} #${c.repetition}` : impresa;
};

const stories = (c: Certificate): string =>
  `${c.storiesPassed}/${STORY_COUNT} stories`;

export function subjectOf(gara: GaraVerdict): string {
  const count = (kind: Certificate["verdict"]["kind"]) =>
    gara.certificates.filter((c) => c.verdict.kind === kind).length;
  const parts = [
    [count("finished"), "finished"],
    [count("did_not_start"), "did not start"],
    [count("stopped"), "stopped"],
  ]
    .filter(([n]) => n !== 0)
    .map(([n, what]) => `${n} ${what}`);
  return `Collaudo of ${gara.name}: ${parts.join(", ")}`;
}

const paragraphs = (note: string): string[] =>
  note
    .split(/\n\s*\n/u)
    .map((p) => p.trim())
    .filter((p) => p !== "");

const SERIF = "Georgia, 'Times New Roman', serif";

function htmlOf(gara: GaraVerdict, coverUrl: string, note: string | null) {
  const prose =
    note === null
      ? `<p style="margin:0 0 20px;color:#6b6b72;font-style:italic">${esc(MISSING_NOTE)}</p>`
      : paragraphs(note)
          .map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`)
          .join("");
  const rows = gara.certificates
    .map(
      (c) =>
        `<tr><td style="padding:4px 0"><b>${esc(label(c, gara.certificates))}</b> · ${esc(outcome(c))} · ${esc(stories(c))}</td></tr>`,
    )
    .join("");
  const n = gara.certificates.length;
  const footer =
    note === null
      ? '<span style="color:#6b6b72">(unsigned: generated without Mr. Collaudo)</span>'
      : `Signed,<br><img src="cid:${SIGNATURE_ID}" alt="Mr. Collaudo" height="40" style="height:40px;border:0">`;
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f6f6f8">
<div style="max-width:560px;margin:0 auto;padding:24px;background:#fffdf7;color:#1d1d1f;font-family:${SERIF};font-size:16px;line-height:24px">
${prose}
<table role="presentation" style="border-collapse:collapse;margin:0 0 24px;font-size:15px">${rows}</table>
<p style="margin:0 0 28px"><a href="${esc(coverUrl)}" style="display:inline-block;background:#4a4436;color:#fffdf7;padding:10px 18px;border-radius:6px;text-decoration:none">Inspect the ${n} ${plural(n)}</a></p>
<div>${footer}</div>
</div>
</body></html>
`;
}

function textOf(gara: GaraVerdict, coverUrl: string, note: string | null) {
  const n = gara.certificates.length;
  return [
    note ?? MISSING_NOTE,
    gara.certificates
      .map(
        (c) => `${label(c, gara.certificates)} · ${outcome(c)} · ${stories(c)}`,
      )
      .join("\n"),
    `Inspect the ${n} ${plural(n)}: ${coverUrl}`,
    note === null ? "" : "Signed, Mr. Collaudo",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

const PERSONA = `You are Mr. Collaudo, an Italian inspector who gives every finished piece of work its formal acceptance test, and who never builds anything himself. A gara has just been judged and you are writing the short personal note at the top of your morning email to its author.

Write two short paragraphs of plain prose in your own dry, courteous voice, about 80 words in all. Say what the night's verdicts add up to and which cantieri deserve the author's eyes first. Use only the facts you are given: never invent a number, a cause or a name. No markdown, no headings, no lists, no greeting line beyond what reads naturally, and no signature: it is added for you. Do not use any tools.`;

function briefing(gara: GaraVerdict): string {
  return [
    `Gara: ${gara.name} (${gara.grid}, ${gara.scope}).`,
    `Subject of the email: ${subjectOf(gara)}.`,
    ...gara.certificates.map(
      (c) => `- ${label(c, gara.certificates)}: ${outcome(c)}, ${stories(c)}.`,
    ),
  ].join("\n");
}

const CLOSING_MODEL = "claude-sonnet-5-5";
const CLOSING_MS = 5 * 60_000;
const CLOSING_CLEAN_UP = "rm -rf closing-meta closing-config";

/**
 * The closing agent step, on the main Sprite and bound by the five-hour gate: it writes only the
 * prose. Returns null when the gate is closed, the seat is out of usage or the session fails.
 */
async function closingNote(
  fleet: Fleet,
  gara: GaraVerdict,
): Promise<string | null> {
  const end = gara.certificates.at(-1)?.cost.fiveHourEnd ?? null;
  if (end !== null && end >= GATE) return null;
  const local = await mkdtemp(join(tmpdir(), "closing-"));
  try {
    await Promise.all([
      writeFile(join(local, "prompt.md"), briefing(gara)),
      writeFile(join(local, "persona.md"), PERSONA),
    ]);
    await call(fleet, MAIN_SPRITE, CLOSING_CLEAN_UP);
    await fleet.push(MAIN_SPRITE, local, "closing-meta");
    let run: ExecResult;
    try {
      run = await fleet.exec(
        MAIN_SPRITE,
        [
          "bash",
          "-c",
          `mkdir -p closing-config && CLAUDE_CONFIG_DIR="$HOME/closing-config" CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/secrets/claude-token")" ` +
            `claude -p "$(cat "$HOME/closing-meta/prompt.md")" --output-format stream-json --verbose ` +
            `--model ${CLOSING_MODEL} --effort low --tools "" ` +
            `--append-system-prompt-file "$HOME/closing-meta/persona.md"`,
        ],
        { timeoutMs: CLOSING_MS },
      );
    } finally {
      await call(fleet, MAIN_SPRITE, CLOSING_CLEAN_UP);
    }
    if (run.timedOut) return null;
    const session = summarise(run.stdout);
    if (
      session.results === 0 ||
      session.resultFailed ||
      session.usageLimitHit ||
      session.summary.trim() === ""
    ) {
      return null;
    }
    return session.summary.trim();
  } catch {
    return null;
  } finally {
    await rm(local, { recursive: true, force: true });
  }
}

export interface EmailOptions {
  archiveDir: string;
  fleet: Fleet;
  mailer: Mailer;
  /** The mode-600 file pushed at launch that holds the recipient's address. */
  recipientFile: string;
}

/**
 * Sends the gara's morning email, once. A sent marker in the archive stops a restart from
 * sending again, and the idempotency key covers a restart that lost the marker.
 */
export async function sendVerdictEmail(options: EmailOptions): Promise<void> {
  const { archiveDir, fleet } = options;
  const marker = Bun.file(join(archiveDir, "email.json"));
  if (await marker.exists()) return;
  const gara = await verdict(archiveDir);
  const to = (await Bun.file(options.recipientFile).text()).trim();
  if (to === "") throw new Error("the recipient's address is empty");

  const note = await closingNote(fleet, gara);
  const { url } = await fleet.access(MAIN_SPRITE);
  const coverUrl = `${url.replace(/\/$/u, "")}/gare/${encodeURIComponent(gara.name)}`;
  const signature =
    note === null
      ? []
      : [
          {
            contentId: SIGNATURE_ID,
            filename: "signature.png",
            contentType: "image/png",
            content: Buffer.from(
              await Bun.file(SIGNATURE_FILE).arrayBuffer(),
            ).toString("base64"),
          },
        ];
  await options.mailer.send({
    to,
    subject: subjectOf(gara),
    text: textOf(gara, coverUrl, note),
    html: htmlOf(gara, coverUrl, note),
    idempotencyKey: `collaudo-verdict-${gara.name}`,
    inline: signature,
  });
  await Bun.write(
    marker,
    `${JSON.stringify({ sent_at: new Date().toISOString(), note: note !== null }, null, 2)}\n`,
  );
}
