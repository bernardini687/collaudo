# Cantiere network proof (throwaway)

Scripts behind the resolution of [Prove a cantiere's app is reachable, fenced, and that AgentMail sends](https://github.com/bernardini687/collaudo/issues/7). Results live in that ticket's resolution comment. This branch is never merged.

| File | What it is |
|---|---|
| `probe.sh` | Run inside a Sprite: DNS and HTTPS reachability for a list of hosts, plus a raw-IP check. |
| `cantiere-policy.json` | The cantiere fence: allow `api.anthropic.com` and `registry.npmjs.org`, deny `*`. |

Apply from outside: `sprite api -s <cantiere> /policy/network -- -X POST -H 'Content-Type: application/json' --data @cantiere-policy.json`.
Read from inside: `curl -s --unix-socket /.sprite/api.sock http://sprite/policy/network` (the documented `/.sprite/policy/network.json` file does not exist).

AgentMail from the main Sprite (label `collaudo-main`, no Authorization header):

```sh
GW=$(curl -s https://api.sprites.dev/v1/gateway/list | jq -r '.connections[] | select(.provider=="agentmail") | .gateway_base_url')
curl -X POST "$GW/v0/inboxes/mr.collaudo@agentmail.to/messages/send" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: <gara-id>' -d '{"to":["<owner>"],"subject":"…","text":"…","html":"…"}'
```
