import { afterEach, describe, expect, test } from "bun:test";
import type { Mail } from "../src/email.ts";
import { gatewayMailer } from "../src/gateway-mailer.ts";
import { rejection } from "./harness.ts";

const MAIL: Mail = {
  to: "author@example.test",
  subject: "S",
  text: "T",
  html: "<p>H</p>",
  idempotencyKey: "collaudo-verdict-fixture",
  inline: [
    {
      contentId: "sig",
      filename: "signature.png",
      contentType: "image/png",
      content: "AAAA",
    },
  ],
};

describe("the gateway mailer", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;
  afterEach(async () => {
    await server?.stop(true);
  });

  /** A Sprites gateway list naming an AgentMail gateway at `/gw`, which answers with `onSend`. */
  function serveGateway(onSend: (request: Request) => Promise<Response>) {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new URL(request.url).pathname === "/v1/gateway/list"
          ? Response.json({
              connections: [
                {
                  provider: "other",
                  gateway_base_url: "http://nowhere.invalid",
                },
                {
                  provider: "agentmail",
                  gateway_base_url: `http://127.0.0.1:${server?.port}/gw`,
                },
              ],
            })
          : onSend(request),
    });
    return gatewayMailer({
      inbox: "mr.collaudo@agentmail.to",
      listUrl: `http://127.0.0.1:${server.port}/v1/gateway/list`,
    });
  }

  test("finds the gateway in the list, then posts to the inbox's send endpoint", async () => {
    const seen: { path: string; headers: Headers; body: unknown }[] = [];
    const mailer = serveGateway(async (request) => {
      seen.push({
        path: decodeURIComponent(new URL(request.url).pathname),
        headers: request.headers,
        body: await request.json(),
      });
      return Response.json({ message_id: "m1" });
    });
    await mailer.send(MAIL);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe(
      "/gw/v0/inboxes/mr.collaudo@agentmail.to/messages/send",
    );
    expect(seen[0]?.headers.get("idempotency-key")).toBe(
      "collaudo-verdict-fixture",
    );
    expect(seen[0]?.headers.get("authorization")).toBeNull();
    expect(seen[0]?.body).toEqual({
      to: ["author@example.test"],
      subject: "S",
      text: "T",
      html: "<p>H</p>",
      attachments: [
        {
          filename: "signature.png",
          content_type: "image/png",
          content_disposition: "inline",
          content_id: "sig",
          content: "AAAA",
        },
      ],
    });
  });

  test("fails loudly when the gateway refuses", async () => {
    const mailer = serveGateway(() =>
      Promise.resolve(new Response("nope", { status: 401 })),
    );
    const error = await rejection(mailer.send({ ...MAIL, inline: [] }));
    expect(String(error)).toContain("401");
  });
});
