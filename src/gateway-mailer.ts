import type { Mailer } from "./email.ts";
import { isObj } from "./workflow.ts";

const GATEWAY_LIST = "https://api.sprites.dev/v1/gateway/list";
const SEND_MS = 30_000;

/**
 * The production mailer, run from the main Sprite: the gateway's URL comes from the Sprites
 * gateway list, and the gateway adds the AgentMail key, so no Authorization header is sent.
 */
export function gatewayMailer(options: {
  inbox: string;
  listUrl?: string;
}): Mailer {
  return {
    async send(mail) {
      const listed = await fetch(options.listUrl ?? GATEWAY_LIST, {
        signal: AbortSignal.timeout(SEND_MS),
      });
      if (!listed.ok) {
        throw new Error(`the Sprites gateway list answered ${listed.status}`);
      }
      const list: unknown = await listed.json();
      const connections: unknown[] =
        isObj(list) && Array.isArray(list["connections"])
          ? list["connections"]
          : [];
      const gateway = connections.find(
        (c) => isObj(c) && c["provider"] === "agentmail",
      );
      const base = isObj(gateway) ? gateway["gateway_base_url"] : undefined;
      if (typeof base !== "string") {
        throw new TypeError("the Sprites gateway has no AgentMail connection");
      }
      const response = await fetch(
        `${base.replace(/\/$/u, "")}/v0/inboxes/${options.inbox}/messages/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": mail.idempotencyKey,
          },
          body: JSON.stringify({
            to: [mail.to],
            subject: mail.subject,
            text: mail.text,
            html: mail.html,
            attachments: mail.inline.map((image) => ({
              filename: image.filename,
              content_type: image.contentType,
              content_disposition: "inline",
              content_id: image.contentId,
              content: image.content,
            })),
          }),
          signal: AbortSignal.timeout(SEND_MS),
        },
      );
      if (!response.ok) {
        throw new Error(
          `AgentMail answered ${response.status}: ${(await response.text()).slice(0, 200)}`,
        );
      }
    },
  };
}
