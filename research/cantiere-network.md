# How a cantiere's network can be fenced, and how its URL behaves

Research for issue #3. Read on 2026-11-25. Sources are listed at the end and cited inline as `[tag]`. Anything marked **(unconfirmed)** is inferred or undocumented and needs the experiment in the last section.

## Answer

**1. Is the app reachable on the Sprite's URL, and from a phone?**
Yes. Every Sprite has one always-on HTTPS URL, `https://<sprite-name>-<org-id>.sprites.app/`, which routes to **one** HTTP port: 8080 by default, or the port of the single service created with `--http-port` [S-net][S-svc]. Only one port is exposed. Other ports are reachable only through `sprite proxy` from a machine running the CLI [S-net]. The URL is **private by default**: org members can reach it after a Fly.io browser login, and anything else needs an org token as a Bearer header [CLI-url][S-net]. `sprite config update --url-auth public` makes it open to anyone with no credentials, so a phone can load it [CLI-config][S-net]. A request to a paused Sprite wakes it [S-quick][S-svc]. So the cantiere should serve the built app as a **service** with `--http-port`, so it comes back after a cold boot [S-svc]. The URL is guessable (Sprite name plus a short org ID), so "public" really means anyone on the internet [S-net].

**2. Can a cantiere's outbound network be fenced?**
Yes, per Sprite, from outside. A **network policy** is a DNS-based allowlist of domains (exact host, `*.sub` wildcard, or `*`), with `allow`/`deny` rules and an optional `{"include": "defaults"}` preset (GitHub, npm, PyPI, Docker Hub, the major AI APIs) [S-net]. A blocked domain gets DNS `REFUSED`. Raw-IP connections are blocked unless the IP came from an allowed lookup, private IPs are always blocked, and changes take effect live [S-net]. The Sprite can read its policy but cannot change it, even as root [S-net][Blog-untrusted]. The main Sprite can set it on each cantiere with `POST https://api.sprites.dev/v1/sprites/{name}/policy/network` and an org token [S-api-np][Blog-swarms].
**But a host allowlist cannot separate one GitHub repo from another.** Rules match domain names only [S-api-np], and every public repo is served from the same hosts (`github.com`, `codeload.github.com`, `raw.githubusercontent.com`, `api.github.com`). Over HTTPS the repo path is not even visible at the DNS layer. Mirrors make it worse: jsDelivr serves any public GitHub repo at `cdn.jsdelivr.net/gh/user/repo@version/file` and keeps copies permanently [jsd]. Claude Code's WebSearch runs on Anthropic's backend, not on the Sprite [CC-tools], so the fence does not see it either. **Conclusion: the fence alone cannot hide a suite that is public on GitHub.** Workable plans (detail below):
- **(A) Keep the suite unpublished during the gara.** Keep it private, or encrypted at rest, until the run is scored. This is the only real guarantee.
- **(B) Deny GitHub to the cantiere.** The main Sprite delivers the template files itself. The cantiere's allowlist is explicit (npm registry plus Anthropic hosts), with **no** `include: defaults`, because that preset brings GitHub back in.
- Use both A and B, and also deny `WebSearch`/`WebFetch` in the cantiere's Claude Code settings.

**3. How are connectors set up and called (AgentMail)?**
Collaudo writes **no `connector.json`**. That file is Fly's manifest format for adding a provider to the catalog through a PR to `superfly/sprites-connectors`, and a merged one only ships with the next Sprites release [SC-contrib]. AgentMail is already in the catalog: it was one of the repo's seed connectors and is now in `examples/agentmail/connector.json`, which reads `"auth": "bearer"` and `base_url: https://api.agentmail.to` and lists the allowed routes, including `POST /v0/inboxes/:inbox/messages/send` [SC-agentmail][Eco].
Setup: dashboard, Connectors, Add connection, AgentMail, paste the AgentMail API key. The key is stored **encrypted in the Sprites org** and never reaches a Sprite [S-conn][SC-agentmail]. Then set an access policy, because connectors deny every Sprite by default. Grant it by Sprite label or name prefix, for example only the main Sprite [S-conn].
Call: from **inside** the main Sprite, with **no Authorization header**. The gateway identifies the calling Sprite from Fly's request signature [S-conn]. Get the base URL from `curl -s https://api.sprites.dev/v1/gateway/list` (`gateway_base_url`), then `POST <gateway_base_url>/v0/inboxes/<inbox_id>/messages/send` with JSON `{to, subject, text, html}` [S-conn][Fly-skill][AM-send]. A call from a laptop or CI gets a 401 from the gateway [S-conn]. The AgentMail free tier is 3 inboxes and 100 emails/day [AM-quick].

### What this changes in the plan

- "Hidden suite in the public repo" and "cantiere may reach GitHub" cannot both hold. Either the suite is published only after the gara (or is committed encrypted), or GitHub is denied to cantieri and the template is delivered by the main Sprite. Recommended: both.
- The cantiere's URL must be `public` for credential-free phone QA. The main Sprite's Playwright run can then hit the same URL without a token. With `sprite` auth it would need an org token as a Bearer header.
- The main Sprite needs an org API token (for creating Sprites, setting policies and URL auth). It must never be copied into a cantiere.

## Detail

### Inbound: the Sprite URL

- **Format.** `https://<sprite-name>-<org-id>.sprites.app/`, where the org ID is a short generated identifier, not the org name. `sprite info` prints the exact URL [S-net][S-work]. The CLI help shows `https://<sprite-name>-<org>.sprites.app/` [CLI-url].
- **Port.** "the Sprite's proxy routes incoming requests to port 8080 by default". A service created with `--http-port <p>` takes over the URL, and only one service may hold an HTTP port (a second gets `409`) [S-svc]. *Working with Sprites* says "Routes to port 8080 by default (or first HTTP port opened)" [S-work]. The "first port opened" fallback is **(unconfirmed)**, so use `--http-port` explicitly.
- **One port only.** The comparison table says the URL is "HTTP(S) only … Public Internet … One (the HTTP service)". `sprite proxy` gives "Any TCP … Your machine only" [S-net][CLI-proxy].
- **Newer "provider-backed" Sprites.** The Update-a-sprite API schema describes "Compute-provider sprites only" services, each with its own `public_url`, `exposure` (`public` / `authenticated` / `internal`), `internal_url` (`*.sprite.internal`) and "service grants" [S-api-upd]. Fly's own agent skill says "Legacy Sprites route the Sprite URL to port 8080 … Newer provider-backed Sprites support named service endpoints" [Fly-skill]. Whether our org's Sprites are that kind is **(unconfirmed)**. Check `exposure` in `sprite-env services get` output before relying on per-service URLs.
- **Auth modes.** `sprite` (default) "Allows access via browser to Sprite org members, and via org tokens". `public` means "No authentication - anyone with URL can access" [CLI-url]. Set with `sprite config update --url-auth public|sprite`. There is also `--private-access admins|org_users`, which narrows who may open private URLs [CLI-config]. REST form: `PUT /v1/sprites/{name}` with `{"url_settings": {"auth": "public"}}` [S-api-upd]. Token access: `curl -H "Authorization: Bearer $SPRITE_API_TOKEN" https://<sprite>.sprites.app/` [CLI-url].
- **Phone viewing.** With `sprite` auth a phone works only after a Fly.io login in its browser (org members only) [CLI-url]. With `public`, no credentials are needed [S-net]. Fly warns that a public URL is on the open internet, so don't serve secrets [S-net][S-svc].
- **Waking.** A Sprite pauses about 30 s after activity stops. The warm stage resumes processes (100-500 ms), and the cold stage restarts them (1-2 s) [S-life][S-svc]. An HTTP request wakes it, and if the `--http-port` service isn't running "the proxy starts it first" [S-svc]. A process started by hand in a shell is gone after a cold wake, so serve the app as a service [S-life][S-svc]. Fly's skill adds that a just-woken Sprite "can take a few seconds before its process is ready" [Fly-skill], so the Playwright runner should retry its first request.

### Outbound: the network policy

- **Model.** "By default, a Sprite's outbound is unrestricted." A network policy is "a DNS-based allowlist that decides which domains a Sprite is allowed to reach. Applying one is opt-in and done from outside the Sprite." [S-net]
- **Rules.** `{"include": "defaults"}` pulls in "the common development domains, GitHub, npm, PyPI, Docker Hub, and the major AI APIs among them". Domain rules match an exact host, `*.example.com`, or `*`. More specific rules win. `{"rules": []}` means no enforcement [S-net]. The full contents of `defaults` are **not published** (searched docs.fly.io and the superfly GitHub org) **(unconfirmed)**.
- **Enforcement.** Denied lookups return `REFUSED`. "Raw IP connections are blocked unless the IP was resolved from an allowed domain." "Private IPs are always blocked." "Changes reload live", and existing connections to newly blocked domains are dropped [S-net].
- **Tamper-proof from inside.** The policy is read-only at `/.sprite/policy/network.json` [S-net]. "Even if the code has root access, it cannot modify its own network policy." [Blog-untrusted] Inside, it can be read via `curl -s --unix-socket /.sprite/api.sock http://sprite/policy/network` [Fly-skill].
- **API.** `GET`/`POST https://api.sprites.dev/v1/sprites/{name}/policy/network` with a bearer token and body `{"rules":[{"domain":…,"action":"allow"|"deny"}|{"include":"defaults"}]}` [S-api-np]. A POST **replaces the whole rule set** [Fly-skill]. With the CLI: `sprite api -s <name> /policy/network -- -X POST …` (with `-s`, paths are relative to `/v1/sprites/<name>/`) [CLI-api].
- **Per-Sprite, set by an orchestrator.** "Every Sprite has its own network policy. The orchestrator can lock down each worker to only the domains it actually needs." [Blog-swarms] So the main Sprite can fence each cantiere with its org token. That the main Sprite should do it *before* starting Claude Code is our inference, since changes apply live [S-net].
- **Fly's deny-by-default example** [Blog-untrusted]: `{"rules":[{"domain":"api.openai.com","action":"allow"},{"domain":"api.anthropic.com","action":"allow"},{"domain":"*","action":"deny"}]}`.
- **Separate from connectors.** "the policy decides what a Sprite may reach, Connectors decide what it may reach *as*." [S-net] Whether gateway calls to `api.sprites.dev` must themselves be allowed by the policy is **(unconfirmed)**. It only matters if a cantiere uses connectors.

### Why a host allowlist can't protect one GitHub repo

1. Policy rules are domain patterns. There is no path or repo field [S-api-np][S-net].
2. Public repo contents are served from shared GitHub hosts. A template fetch and a suite fetch hit the same names. Over HTTPS, a DNS-level filter never sees the URL path.
3. Other allowed hosts can mirror GitHub. jsDelivr serves `/gh/user/repo@version/file` for public repos and stores files permanently once fetched [jsd]. Whether `cdn.jsdelivr.net` is in `defaults` is **(unconfirmed)**.
4. Some agent tools run off the Sprite. Claude Code's WebSearch "runs a query against Anthropic's web search backend and returns result titles and URLs" [CC-tools]. It is allowed by any policy that lets Claude Code talk to `api.anthropic.com`. Claude Code also routes claude.ai MCP connectors through `mcp-proxy.anthropic.com` [CC-net]. Neither path is seen by the Sprite's DNS fence. Titles and URLs alone are a small leak, but they can point a WebFetch somewhere.
5. A GitHub **connector** granted to a cantiere would read the repo through `api.sprites.dev` [S-conn]. Simply don't grant one to cantieri (connectors deny all Sprites by default).

**Alternatives, strongest first:**

- **Don't publish the suite until the gara is scored.** Keep it in a private repo or a local-only branch on the main Sprite, and push it to the public repo after the morning verdict. Nothing to leak means nothing to fence. Cost: the repo is less "public" during the run, so check the Hacksgiving rules on when code must be public **(unconfirmed)**.
- **Commit the suite encrypted** (for example `age` or `sops`), with the key only on the main Sprite. The repo stays public and complete, and only ciphertext is visible. Decrypt only on the main Sprite.
- **No GitHub for cantieri.** The main Sprite clones the template and pushes the files into the cantiere through the Sprites file API or `sprite exec --file src:dest` [CLI-exec]. The cantiere policy is an explicit allowlist with a final `*` deny and **without** `include: defaults` (which includes GitHub [S-net]). The template's own `npm install` must not pull `github:` dependencies.
- **Turn off the agent's web tools** in the cantiere's Claude Code settings: `"permissions": {"deny": ["WebSearch", "WebFetch"]}` [CC-tools], and `ENABLE_CLAUDEAI_MCP_SERVERS=false` [CC-net]. A Claude Code deny rule doesn't stop `curl` in Bash [CC-tools], so this complements the Sprite policy rather than replacing it.

Hosts Claude Code itself needs [CC-net]: `api.anthropic.com` (API, WebFetch safety check, feature flags, telemetry), plus `platform.claude.com` / `claude.ai` / `claude.com` only for account sign-in. An `ANTHROPIC_API_KEY` run should need only `api.anthropic.com` **(unconfirmed)**. Add `registry.npmjs.org` if Claude Code or the template installs from npm [CC-net]. `downloads.claude.ai` is used by the native installer/auto-updater [CC-net].

### Connectors and AgentMail

- **What a connector is.** It has three parts: a credential stored encrypted in the org and never returned by the API, an access policy (**deny-by-default**: "a connector with no policy refuses every Sprite"), and a gateway endpoint `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>` [S-conn].
- **Access policy fields.** `allow_all`, `name_prefix`, `sprite_labels` (all must match), `allowed_endpoints`, `blocked_endpoints` (block wins) [S-conn][S-api-key]. Labels are set on the Sprite with `sprite create --label` or `sprite config update --label` [CLI-create][CLI-config].
- **`connector.json`.** This is the manifest for *adding a provider to the catalog*: `name`, `base_url`, `auth` (`"bearer"`, `{"header":…}`, `{"query":…}`), `allowed_paths` (method plus pattern), `probe`, presentation fields. "A connector is data only", and a merged one "ships with the next Sprites release" [SC-readme][SC-contrib]. The repo split is `connectors/` = community connectors and `examples/` = complete working connectors to copy from. The seed connectors, AgentMail included, were moved to `examples/` on 2026-10-13 [SC-log]. AgentMail is live in the ecosystem catalog as "API key · BYOK" [Eco]. A user never writes this file. For an API with no catalog entry, use the **Custom API** connector (base URL plus token, `auth_method` header/query/path) through the dashboard or `POST /v1/oauth/connections/custom_api` [S-conn].
- **AgentMail manifest facts** [SC-agentmail]: `base_url` `https://api.agentmail.to` ("Only the US API endpoint is supported"). It uses bearer auth. The probe is `GET /v0/auth/me` ("no email is sent"). Allowed routes include `GET|POST /v0/inboxes`, `POST /v0/inboxes/:inbox/messages/send`, reply/forward and drafts. The forwarded request header is `idempotency-key`. `path_param` allows `@`, so an inbox ID like `name@agentmail.to` fits. "Use polling for incoming mail", and webhooks and WebSockets are not supported. The notice reads: "The gateway stores the key; do not copy it into your Sprite."
- **Where the key lives.** In the Sprites org's database, encrypted, entered once in the dashboard (or `POST /v1/oauth/connections/api_key` with `{"provider": …, "api_key": …, "access_policy": …}`) [S-conn][S-api-key]. That the `provider` value for this endpoint is `agentmail` is **(unconfirmed)**. It matches the manifest `name`, but the docs only show `openrouter`. The dashboard path is the documented one.
- **Calling.** From inside a permitted Sprite, with no `Authorization` header: "the gateway identifies the calling Sprite from Fly.io's request signature" [S-conn]. Discover with `curl -s https://api.sprites.dev/v1/gateway/list`, which lists connected providers with `gateway_base_url` and `usage_snippet` [S-conn]. Fly's skill says to build calls from `gateway_base_url` rather than by hand, and warns that adding your own `Authorization` header "is the common failure and yields a confusing 401" [Fly-skill]. Every Sprite ships a `sprite-api-gateway` skill for Claude Code at `~/.claude/skills/sprite-api-gateway/` [S-conn]. Note that this skill also exists in cantieri, which is one more reason never to grant them connectors.
- **AgentMail API** [AM-send][AM-inbox]: `POST /v0/inboxes` (optional `username`, `domain` defaulting to `agentmail.to`, `display_name`, `client_id` for idempotent retries) returns `inbox_id` and `email`. `POST /v0/inboxes/{inbox_id}/messages/send` takes `to` (a string or a list), `cc`, `bcc`, `subject`, `text`, `html`, `attachments` (6 MB request cap), `labels`, `headers`, and returns `{message_id, thread_id}`. The free tier is 3 inboxes and 100 emails/day [AM-quick].
- **Errors** [S-conn]: `403 connection denies all sprites by default` means no matching access policy. `403 endpoint not allowed` means the path is not allowed. `401` means the call did not come from inside a running Sprite.

## Experiment: commands and config to try

All of this is for the later task ticket. Nothing below has been run. Placeholders: `$CANTIERE` (a cantiere Sprite name), `$MAIN` (the main Sprite), `$SPRITES_TOKEN` (org token on the main Sprite).

**1. URL, port, auth, phone**

```zsh
sprite create --skip-console --label collaudo-cantiere "$CANTIERE"
sprite exec -s "$CANTIERE" -- mkdir -p /home/sprite/app
sprite exec -s "$CANTIERE" -- sh -c 'echo "<h1>kanban</h1>" > /home/sprite/app/index.html'
sprite exec -s "$CANTIERE" -- sprite-env services create web \
  --cmd python3 --args "-m,http.server,8080,--directory,/home/sprite/app" --http-port 8080
sprite info "$CANTIERE"                                   # URL + auth mode
curl -sS -o /dev/null -w '%{http_code}\n' "$URL"           # expect 401/redirect while auth=sprite
sprite config update -s "$CANTIERE" --url-auth public
curl -sS -o /dev/null -w '%{http_code}\n' "$URL"           # expect 200
# open $URL on a phone (mobile data, logged out); wait > 1 min idle, reload: cold-wake latency
sprite exec -s "$CANTIERE" -- sprite-env services get web  # look for exposure/public_url (provider-backed?)
```

Also try: a second listener on 3000 without `--http-port` (expect it not on the URL), and a second `--http-port` service (expect `409`).

**2. Egress fence (set from outside, then probe from inside)**

Candidate cantiere policy (GitHub denied, explicit list, last rule denies all):

```json
{
  "rules": [
    { "domain": "api.anthropic.com", "action": "allow" },
    { "domain": "registry.npmjs.org", "action": "allow" },
    { "domain": "*", "action": "deny" }
  ]
}
```

```zsh
sprite api -s "$CANTIERE" /policy/network -- -X POST -H 'Content-Type: application/json' \
  --data @cantiere-policy.json
sprite api -s "$CANTIERE" /policy/network                  # read back
sprite exec -s "$CANTIERE" -- cat /.sprite/policy/network.json
hosts=(api.anthropic.com registry.npmjs.org github.com codeload.github.com \
       raw.githubusercontent.com api.github.com cdn.jsdelivr.net api.sprites.dev \
       statsig.anthropic.com claude.ai downloads.claude.ai)
for h in "${hosts[@]}"; do
  sprite exec -s "$CANTIERE" -- sh -c "printf '%s ' $h; curl -sS -o /dev/null -m 5 -w '%{http_code}\n' https://$h/ 2>&1 | tail -1"
done
sprite exec -s "$CANTIERE" -- sh -c 'echo "{}" > /.sprite/policy/network.json'   # expect failure (read-only)
sprite exec -s "$CANTIERE" -- curl -sS -m 5 https://1.1.1.1/                      # expect blocked (raw IP)
```

Then try the same from the main Sprite with plain `curl` (proves the main Sprite can fence cantieri):

```zsh
curl -sS -X POST "https://api.sprites.dev/v1/sprites/$CANTIERE/policy/network" \
  -H "Authorization: Bearer $SPRITES_TOKEN" -H 'Content-Type: application/json' \
  --data @cantiere-policy.json
```

Further checks:
- Run `{"rules":[{"include":"defaults"}]}` and probe the same host list, to learn what `defaults` contains, `cdn.jsdelivr.net` in particular.
- Under the fenced policy, run Claude Code with only `ANTHROPIC_API_KEY` and a trivial prompt. Note every `REFUSED` host it hits (feature flags, telemetry, auto-update), and add only what is needed.
- Confirm the URL still serves to a phone while egress is fenced (inbound should be unaffected) **(unconfirmed)**.
- Cantiere Claude Code settings to test: `~/.claude/settings.json` → `{"permissions":{"deny":["WebSearch","WebFetch"]}}`, env `ENABLE_CLAUDEAI_MCP_SERVERS=false`.

**3. Template delivery without GitHub**

```zsh
# on the main Sprite: fetch the template, then push files into the cantiere
sprite exec -s "$CANTIERE" --file ./template.tar.gz:/home/sprite/template.tar.gz -- \
  tar -xzf /home/sprite/template.tar.gz -C /home/sprite/app
```

Whether `sprite` is installed and authenticated inside the main Sprite is **(unconfirmed)**. If not, use the Filesystem API (`docs.fly.io/sprites/api/filesystem/write-file`).

**4. AgentMail through the gateway (main Sprite only)**

1. Dashboard, Connectors, Add connection, AgentMail, paste key. Access Configuration: **Sprite Labels** = `collaudo-main` (not allow-all). Label the main Sprite: `sprite config update -s "$MAIN" --label collaudo-main`.
2. From inside the main Sprite:

```zsh
curl -s https://api.sprites.dev/v1/gateway/list | jq '.'          # find agentmail gateway_base_url
GW=<gateway_base_url from above>
curl -s "$GW/v0/auth/me"                                           # key identity, no side effects
curl -s -X POST "$GW/v0/inboxes" -H 'Content-Type: application/json' \
  -d '{"username":"collaudo","display_name":"Collaudo","client_id":"collaudo-verdict-v1"}'
curl -s -X POST "$GW/v0/inboxes/collaudo@agentmail.to/messages/send" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: gara-2026-11-28' \
  -d '{"to":"<owner address>","subject":"Collaudo: verdetto","text":"…","html":"<p>…</p>"}'
```

3. Negative checks: the same `curl` from a cantiere should get `403` (no access), and from the laptop should get `401`.

## Sources

- [S-net] Sprite networking: https://docs.fly.io/sprites/concepts/networking
- [S-svc] Services: https://docs.fly.io/sprites/concepts/services
- [S-work] Working with Sprites: https://docs.fly.io/sprites/working-with-sprites
- [S-quick] Quickstart: https://docs.fly.io/sprites/quickstart
- [S-life] Lifecycle and Persistence: https://docs.fly.io/sprites/concepts/lifecycle
- [S-conn] Connectors: https://docs.fly.io/sprites/concepts/connectors
- [S-api-np] Set/Get Network Policy API: https://docs.fly.io/sprites/api/network-policy/set-network-policy, https://docs.fly.io/sprites/api/network-policy/get-network-policy
- [S-api-upd] Update a sprite API: https://docs.fly.io/sprites/api/sprites/update-a-sprite
- [S-api-key] Create an API-key connector API: https://docs.fly.io/sprites/api/connectors/create-an-api-key-connector
- [CLI-url], [CLI-config], [CLI-proxy], [CLI-api], [CLI-exec], [CLI-create]: `sprite <cmd> --help`, sprite CLI version 2026-11-03 (4eb1509), `/opt/homebrew/bin/sprite`
- [SC-readme] https://github.com/superfly/sprites-connectors/blob/7b4d860a726d0f4ac2afd8f0b2e257c62e04201e/README.md
- [SC-contrib] https://github.com/superfly/sprites-connectors/blob/7b4d860a726d0f4ac2afd8f0b2e257c62e04201e/CONTRIBUTING.md
- [SC-agentmail] https://github.com/superfly/sprites-connectors/blob/7b4d860a726d0f4ac2afd8f0b2e257c62e04201e/examples/agentmail/connector.json
- [SC-log] sprites-connectors commit history, 2026-10-13 "Move the seed connectors to examples/; connectors/ is community-only": https://github.com/superfly/sprites-connectors/commits/main
- [Eco] Sprites ecosystem catalog: https://fly.io/sprites/ecosystem/
- [Blog-untrusted] "How to Run Untrusted Code Safely": https://fly.io/blog/running-untrusted-code/
- [Blog-swarms] "Agent Swarms on Sprites": https://fly.io/blog/agent-swarms-on-sprites/
- [Fly-skill] Fly's own agent skill, Sprites reference: https://github.com/superfly/skills/blob/ba182c9ba6ffa5b107d5f7c77e0a2c37eeef89d3/plugins/fly/skills/fly/references/sprites.md
- [AM-quick] AgentMail Quickstart: https://docs.agentmail.to/quickstart
- [AM-send] AgentMail Send Message: https://docs.agentmail.to/api-reference/inboxes/messages/send
- [AM-inbox] AgentMail Create Inbox: https://docs.agentmail.to/api-reference/inboxes/create
- [CC-tools] Claude Code tools reference (WebSearch/WebFetch behavior): https://code.claude.com/docs/en/tools-reference
- [CC-net] Claude Code network configuration (required hosts): https://code.claude.com/docs/en/network-config
- [jsd] jsDelivr README, GitHub endpoint: https://github.com/jsdelivr/jsdelivr/blob/master/README.md
