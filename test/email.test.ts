import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Mail,
  MISSING_NOTE,
  sendVerdictEmail,
  subjectOf,
} from "../src/email.ts";
import { MAIN_SPRITE } from "../src/gara.ts";
import { verdict } from "../src/verdict.ts";
import { PASSED, writeGara } from "./archive-fixture.ts";
import { FakeFleet } from "./fake-fleet.ts";
import {
  FakeMailer,
  type FakeSession,
  init,
  installFakeClaude,
  rateLimit,
  rejected,
  result,
} from "./harness.ts";

const NOTE = "Good morning.\n\nTwo cantieri <finished> and the rest did not.";

const text = (html: string): string =>
  html
    .replaceAll(/<[^>]*>/gu, "\n")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll(/\s*\n\s*/gu, " ")
    .trim();

let dir = "";
let archive = "";
let fleet = new FakeFleet("/nonexistent");

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "collaudo-email-"));
  archive = join(dir, "archive");
  await writeGara(archive, "fixture", "2026-11-27T21:00:00Z", false);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
  await fleet.destroyAll();
});

/** A main Sprite whose `claude` plays the closing session. */
async function setup(session: FakeSession) {
  const home = await mkdtemp(join(dir, "case-"));
  const { binDir, scriptPath } = await installFakeClaude(home, {
    version: "9.9.9",
    sessions: [session],
  });
  fleet = new FakeFleet(join(home, "fleet"), {
    PATH: binDir,
    FAKE_CLAUDE_SCRIPT: scriptPath,
  });
  await fleet.create(MAIN_SPRITE, [MAIN_SPRITE]);
  const tokenFile = join(home, "claude-token");
  await writeFile(tokenFile, "closing-token\n");
  await fleet.push(MAIN_SPRITE, tokenFile, "secrets/claude-token", {
    mode: 0o600,
  });
  const recipientFile = join(home, "recipient");
  await writeFile(recipientFile, "author@example.test\n");
  const mailer = new FakeMailer();
  const archiveDir = join(home, "fixture");
  await cp(join(archive, "fixture"), archiveDir, { recursive: true });
  return {
    mailer,
    archiveDir,
    scriptPath,
    send: () => sendVerdictEmail({ archiveDir, fleet, mailer, recipientFile }),
  };
}

const wrote = (note: string): FakeSession => ({
  events: [init([]), rateLimit(0.2, 0.3), result(note)],
});

const only = (mailer: FakeMailer): Mail => {
  expect(mailer.sent).toHaveLength(1);
  const [mail] = mailer.sent;
  if (mail === undefined) throw new Error("nothing was sent");
  return mail;
};

describe("the morning email", () => {
  test("its subject lists the outcomes that apply", async () => {
    const g = await verdict(join(archive, "fixture"));
    expect(subjectOf(g)).toBe(
      "Collaudo of fixture: 2 finished, 1 did not start, 4 stopped",
    );
    const where = (keep: (kind: string) => boolean) =>
      subjectOf({
        ...g,
        certificates: g.certificates.filter((c) => keep(c.verdict.kind)),
      });
    expect(where((k) => k === "finished")).toBe(
      "Collaudo of fixture: 2 finished",
    );
    expect(where((k) => k === "did_not_start")).toBe(
      "Collaudo of fixture: 1 did not start",
    );
    expect(where((k) => k !== "did_not_start")).toBe(
      "Collaudo of fixture: 2 finished, 4 stopped",
    );
  });

  test("tells repetitions of one impresa apart", async () => {
    const { mailer, send, archiveDir: twin } = await setup(wrote(NOTE));
    const config = join(twin, "gara.yaml");
    await writeFile(
      config,
      (await readFile(config, "utf8")).replace(
        "repetitions: 1",
        "repetitions: 2",
      ),
    );
    for (const id of await readdir(join(twin, "cantieri"))) {
      await cp(
        join(twin, "cantieri", id),
        join(twin, "cantieri", id.replace(/-1$/u, "-2")),
        { recursive: true },
      );
    }
    await send();
    const body = text(only(mailer).html);
    expect(body).toContain("finished × a #1 · finished ·");
    expect(body).toContain("finished × a #2 · finished ·");
    expect(body).toContain("Inspect the 14 certificates");
  });

  test("carries his note, a line per cantiere, the button and his signature", async () => {
    const { mailer, send, scriptPath } = await setup(wrote(NOTE));
    await send();
    const mail = only(mailer);

    expect(mail.to).toBe("author@example.test");
    expect(mail.subject).toBe(
      "Collaudo of fixture: 2 finished, 1 did not start, 4 stopped",
    );
    expect(mail.html).not.toContain("<svg");
    expect(mail.html).toContain("<p");
    expect(text(mail.html)).toContain(
      "Good morning. Two cantieri <finished> and the rest did not.",
    );
    expect(mail.html).not.toContain("<finished>");

    const body = text(mail.html);
    expect(body).toContain(`finished × a · finished · ${PASSED}/40 stories`);
    expect(body).toContain("dns × a · did not start · 0/40 stories");
    expect(body).toContain("usage × a · stopped by usage limit ·");
    expect(body).toContain("infra × a · stopped by infrastructure failure ·");
    expect(body).toContain("cherr × a · finished ·");
    expect(body.match(/ · \d+\/40 stories/gu)).toHaveLength(7);

    expect(body).toContain("Inspect the 7 certificates");
    const href = /<a [^>]*href="([^"]+)"[^>]*>\s*Inspect the 7/u.exec(
      mail.html,
    )?.[1];
    expect(href).toMatch(/^https?:\/\/.+\/gare\/fixture$/u);

    expect(mail.inline).toHaveLength(1);
    const [signature] = mail.inline;
    expect(signature?.contentType).toBe("image/png");
    expect(mail.html).toContain(`src="cid:${signature?.contentId}"`);
    expect(mail.html).not.toContain(MISSING_NOTE);

    const calls = (await readFile(`${scriptPath}.calls`, "utf8"))
      .trim()
      .split("\n")
      .map((l): unknown => JSON.parse(l));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ token: "closing-token" });
  });

  test("a failed closing step leaves the line saying his note is missing, and no signature", async () => {
    const { mailer, send } = await setup({
      events: [init([]), result("it broke", { is_error: true })],
      exit: 1,
    });
    await send();
    const mail = only(mailer);
    expect(text(mail.html)).toContain(MISSING_NOTE);
    expect(mail.inline).toEqual([]);
    expect(mail.html).not.toContain("cid:");
    expect(text(mail.html)).toContain(
      `finished × a · finished · ${PASSED}/40 stories`,
    );
    expect(mail.subject).toContain("2 finished");
  });

  test("a seat that is out of usage sends the email without the note", async () => {
    const { mailer, send } = await setup({
      events: [init([]), rejected(4_102_444_800)],
      exit: 1,
    });
    await send();
    expect(text(only(mailer).html)).toContain(MISSING_NOTE);
  });

  test("a closed five-hour gate never starts the closing step", async () => {
    const { mailer, send, scriptPath, archiveDir } = await setup(wrote(NOTE));
    const phases = join(
      archiveDir,
      "cantieri",
      "fixture-silent-a-1",
      "phases.jsonl",
    );
    await writeFile(
      phases,
      (await readFile(phases, "utf8")).replaceAll('"last":0.15', '"last":0.93'),
    );
    await send();
    expect(text(only(mailer).html)).toContain(MISSING_NOTE);
    expect(await Bun.file(`${scriptPath}.calls`).exists()).toBe(false);
  });

  test("goes out exactly once across a restart", async () => {
    const { mailer, send, archiveDir } = await setup(wrote(NOTE));
    await send();
    await send();
    const mail = only(mailer);
    expect(mail.idempotencyKey).toContain("fixture");
    expect(
      await readFile(join(archiveDir, "email.json"), "utf8"),
    ).not.toContain("author@example.test");
  });

  test("a restart after a send that was never recorded reuses the idempotency key", async () => {
    const { mailer, send, archiveDir } = await setup(wrote(NOTE));
    await send();
    await rm(join(archiveDir, "email.json"));
    await send();
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[1]?.idempotencyKey).toBe(mailer.sent[0]?.idempotencyKey);
  });
});
