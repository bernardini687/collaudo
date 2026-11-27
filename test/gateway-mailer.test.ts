import { afterEach, describe, expect, test } from "bun:test";
import { gatewayMailer } from "../src/gateway-mailer.ts";
import { rejection } from "./harness.ts";

describe("the gateway mailer", () => {
  let server: ReturnType<typeof Bun.serve> | undefined;
  afterEach(async () => {
    await server?.stop(true);
  });

  test("finds the gateway in the list, then posts to the inbox's send endpoint", async () => {
    const seen: { path: string; headers: Headers; body: unknown }[] = [];
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/v1/gateway/list") {
          return Response.json({
            connections: [
              { provider: "other", gateway_base_url: "http://nowhere.invalid" },
              {
                provider: "agentmail",
                gateway_base_url: `http://127.0.0.1:${server?.port}/gw`,
              },
            ],
          });
        }
        seen.push({
          path: decodeURIComponent(pathname),
          headers: request.headers,
          body: await request.json(),
        });
        return Response.json({ message_id: "m1" });
      },
    });
    const mailer = gatewayMailer({
      inbox: "mr.collaudo@agentmail.to",
      listUrl: `http://127.0.0.1:${server.port}/v1/gateway/list`,
    });
    await mailer.send({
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
    });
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
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new URL(request.url).pathname === "/v1/gateway/list"
          ? Response.json({
              connections: [
                {
                  provider: "agentmail",
                  gateway_base_url: `http://127.0.0.1:${server?.port}`,
                },
              ],
            })
          : new Response("nope", { status: 401 }),
    });
    const mailer = gatewayMailer({
      inbox: "mr.collaudo@agentmail.to",
      listUrl: `http://127.0.0.1:${server.port}/v1/gateway/list`,
    });
    const error = await rejection(
      mailer.send({
        to: "a@b.test",
        subject: "S",
        text: "T",
        html: "H",
        idempotencyKey: "k",
        inline: [],
      }),
    );
    expect(String(error)).toContain("401");
  });
});
