# Can a Sprite orchestrate other Sprites through the night?

Research for [#2](https://github.com/bernardini687/collaudo/issues/2). Read on 2026-11-25. No Sprite was created, started or destroyed while writing this. Every claim below comes from a primary source listed in [Sources](#sources), and the reading notes in brackets (for example **[S3]**) point at them. Anything I could not confirm is marked **Unconfirmed**.

## Answer

**1. Does a long-running process keep a Sprite awake?** No, not by itself. A Sprite stays *running* only while it sees activity: an in-flight HTTP/API request, output going to an attached session or exec stdout, an open TCP connection, or a live **Task** **[S1, S3, S11]**. Output redirected to a file, or a detached tmux, does not count **[S11]**. After about 30 s without activity the Sprite goes *warm*, with the VM suspended and processes frozen. Later it may go *cold*, which stops the VM and kills every process **[S1]**. So an unattended night-shift run on a worker would freeze about 30 s after its last output. Its connection to the model API would also drop, because open TCP connections do not survive a pause **[S1, S3]**. The fix is the documented one for background coding agents. Run the agent as a **Service** so it restarts after a cold boot, and have it hold a **Task** on `/.sprite/api.sock`. Each Task lasts at most 1 h, so the agent refreshes it with a heartbeat: 5 min expiry, refreshed every 60 s **[S3, S4, S9]**. Anything that reaches the Sprite wakes it: a request to its URL, or an API/CLI call such as `exec` **[S2, S6]**. Its in-flight requests then keep it awake **[S11]**. The main Sprite needs the same Task heartbeat to stay up overnight. Without one it would pause too.

**2. Can a Sprite create, run commands in and destroy other Sprites?** Yes. It does this with an org API token, the same way any client does. There is no ambient credential inside a Sprite for other Sprites. The in-Sprite socket `/.sprite/api.sock` only controls the Sprite it runs in **[S3, S5]**. The way in:
- Create a token at `sprites.dev/account` **[S7]**, then put it in the main Sprite as a secret. Use it in one of three ways:
  - With `@fly/sprites` (Node ≥ 24): `new SpritesClient(token)`, then `createSprite`, `sprite.exec`/`spawn`/`createSession`, `createService`, `createCheckpoint`/`restoreCheckpoint` and `deleteSprite` **[S12]**.
  - With the REST API: `https://api.sprites.dev/v1/sprites…` with `Authorization: Bearer` **[S8]**.
  - With the `sprite` CLI after `sprite auth setup --token …` **[S7, S10]**.

  Fly's own "agent swarm" post does exactly this: an orchestrator Sprite with a token creates worker Sprites and drives Claude Code in them **[S13]**. The Claude Managed Agents guide shows the full worker pattern: create, upload, Service plus Task heartbeat, then reap with `DELETE /v1/sprites/{name}` **[S9]**.

**3. Does drive forking or checkpointing exist?** Checkpointing does. Forking into a new Sprite does not, in any public interface. Checkpoints snapshot one Sprite's writable overlay (the filesystem, not memory) and can only be restored onto **that same** Sprite **[S5, S10]**. Destroying a Sprite deletes its checkpoints **[S10]**. Fly has built "fork a Sprite's storage into a new Sprite", but it is listed as an **admin** feature on the "admin sprite page", and takes about 90 s **[S14]**. Fly also advertised "a weird beta Sprite that can clone itself" behind a sign-up **[S15]**. Neither appears in the API spec (v0.1.12) **[S8]**, the `sprite` CLI (2026-11-03) **[S10]** or `sprites-js` 0.2.3 **[S12]**. Fly's documented way to move a Sprite's state into a new one is to copy files (`rsync` over `sprite exec`) and recreate the Services by hand **[S6]**. **Plan impact:** "prepare once, copy per cantiere" has to be one of these instead:
- (a) A provisioning script run on each fresh Sprite. Fresh Sprites share the same base image, Ubuntu 26.04 with Claude CLI, Node and more preinstalled **[S6, S2]**.
- (b) A tarball or rsync streamed from a prepared base Sprite.

Checkpoints still help *inside* a cantiere, for example "checkpoint after setup, restore to rerun".

**4. Pricing and a budget estimate.** Billing is on **actual use**, metered hourly: CPU at $0.0385 per CPU-hour (cumulative `cpu.stat` time, not 8 vCPUs × wall clock), memory at $0.021875 per GB-hour, and hot storage at $0.000683 per GB-hour while awake. Cold storage costs $0.000027 per GB-hour (about $0.02 per GB-month) for as long as the data is kept. There is no per-Sprite fee, and warm or cold Sprites pay no compute **[S11, S16]**. Four cantieri of 2 h each plus a main Sprite held awake for 12 h come to **about $1.5–2 for a typical night, and about $8 at a pessimistic ceiling** (see [Budget](#budget-estimate)). That is well inside $30, even with a few rehearsal nights. The real budget risks are elsewhere:
- A Sprite kept awake by mistake costs up to about $0.70 per hour at the ceiling.
- **Concurrency limits for a trial or Pay As You Go org are not documented.** The Free plan says "Up to 3 Machines and 3 Sprites" **[S16]**, which is fewer than the 5 Sprites (main plus 4) this plan needs at once.
- The $30 credit itself is **unconfirmed** in primary sources. The Sprites FAQ only mentions a $1, 7-day trial for new accounts **[S11]**.
- Model tokens for Claude Code are billed by Anthropic, not Fly, and are not counted here.

## Detail

### Lifecycle: active, warm, cold

- **States.** A Sprite is *running* (billed), *warm* (not billed) or *cold* (not billed) **[S1, S11]**. The API reports `status: cold | warm | running` **[S8]**.
- **Going to sleep.** When activity stops, a short idle window of "about 30 seconds today" passes and the Sprite goes warm. The VM is suspended with memory frozen, and the next request resumes it in 100–500 ms with processes "pick[ing] up mid-thought" **[S1]**. If it stays idle "long enough" it goes cold. The VM stops, memory is dropped, and the next wake takes 1–2 s and starts processes fresh **[S1]**. You can't choose or observe the warm-to-cold switch, and the docs give no timing for it **[S1, S11]**. **Unconfirmed:** how long warm lasts.
- **What resets the idle timer** (from the Sprites FAQ): "an in-flight HTTP/API request, output to a session or exec'd process's stdout (redirecting to a file or detaching tmux doesn't count), an open TCP connection, or an active task" **[S11]**. The lifecycle page puts it as "a command running, a session producing output, an open TCP connection to its URL, a service handling traffic" **[S1]**.
  - **Unconfirmed:** whether an *outbound* TCP connection from inside the Sprite (Claude Code's stream to the model API) counts. The Tasks page lists "anything holding outbound connections" as a reason to *use* a Task, which suggests it does not **[S3]**.
- **What survives a pause.** Disk survives: files, packages, git repos, SQLite. Memory and running processes do not survive a cold wake, and open TCP connections drop on any pause, warm included **[S1, S3]**.
- **What wakes a Sprite.** A request to its URL wakes it, and a Service with `--http-port` is started by the proxy if it isn't running **[S2, S4]**. API and CLI calls wake it too: "Each check [`sprite exec …`] starts the Sprite if it isn't already running" **[S6]**.
- **Resources.** Each Sprite has 8 vCPUs, platform-managed memory that can autoscale under pressure, and 100 GB of storage. The 100 GB does not autoscale. You "don't set or resize these yourself" **[S1]**. The SDK's `createSprite` nonetheless accepts `config: { ramMB, cpus, region, storageGB }` **[S12]**, while the public API's `CreateSpriteRequest` only documents `name` and `url_settings` **[S8]**. **Unconfirmed:** whether `config` is honoured.

**Doc inconsistency.** The older "Working with Sprites" page says RAM and running processes don't persist, and that processes started with `sprite exec`/`console` "stop when the Sprite sleeps" **[S2]**. The newer lifecycle and services pages say a *warm* wake resumes them **[S1, S4]**. For planning, assume processes do not survive, and design for that.

### Keeping a Sprite awake: Services, sessions, Tasks

| | Service | Session (`sprite exec`) | Task |
| - | - | - | - |
| Survives a cold boot | Yes, restarts automatically | No | No: it's a hold, not a process |
| Keeps the Sprite active | Only while handling traffic | Yes, while producing output | Yes, until it expires |

The table is quoted from **[S4]**.

- **Services** are processes the runtime owns. They start at boot, restart on crash, and come back after a cold wake. `stop` is sticky. Logs go to `/.sprite/logs/services/<name>.log`, and there is no systemd **[S4]**. They are created inside the Sprite with `sprite-env services create …`, or from outside with `PUT /v1/sprites/{name}/services/{svc}` with body `{cmd, args, needs, env?, dir?, http_port?}` **[S4, S8]**. A quiet Service does **not** keep the Sprite awake **[S4]**.
- **Tasks API.** These are plain HTTP calls on `/.sprite/api.sock`, virtual host `sprite`, or through the `sprite-env curl` shorthand. The endpoints are `POST /v1/tasks {name, expire}`, `PUT /v1/tasks/:name {expire}`, `DELETE /v1/tasks/:name` and `GET /v1/tasks`. One Task lasts at most 1 h. The recommended heartbeat is a 5 min expiry refreshed every 60 s, deleted on exit with a `trap` **[S3]**. The documented use case is "AI coding agents running in the background (Claude Code, Codex)". Services and Tasks compose: "a Service launches the agent, the agent registers a task while it's working" **[S3, S4]**.
- **Detachable sessions.** TTY sessions keep running after detach. Non-TTY sessions "suspend on detach to preserve output" and resume on reattach. The CLI says active sessions keep the Sprite alive "while a TTY session is generating output" **[S10]**.
  - The WebSocket exec API says commands "continue running after disconnect; use `max_run_after_disconnect` to control timeout" **[S17]**. The SDK exposes this as `maxRunAfterDisconnect: "30s"`-style strings and has `detachable` (a tmux session) **[S12]**.
  - **Unconfirmed:** the default `max_run_after_disconnect`, and how it squares with the CLI's "non-TTY sessions suspend on detach".
  - Sessions don't survive a cold boot **[S4]**, so they are the wrong tool for an overnight cantiere.
- **The worked reference** is Fly's Claude Managed Agents integration, which is almost exactly a cantiere **[S9]**. A worker does the following:
  1. Calls `POST /v1/sprites` with `wait_for_capacity: true`.
  2. Installs dependencies with exec.
  3. Writes secrets to a file that the service sources and then deletes, so secrets never appear in process args.
  4. Creates a Service whose command does `sprite-env curl -X POST /v1/tasks -d '{"name":"agent-runner","expire":"5m"}'`, starts a 60 s heartbeat loop, runs the agent, then deletes the Task and stops itself.

  The guide warns that a long session "stalls mid-turn" if the Task is missing **[S9]**. Its cleanup advice is to reap each Sprite with `DELETE /v1/sprites/{name}` after copying out anything needed, because idle Sprites still accrue storage and "deleting a Sprite deletes its checkpoints too" **[S9]**.

### Orchestration from a Sprite

- **Surfaces.** The same operations are exposed three ways:
  - REST API at `https://api.sprites.dev/v1/…` (OpenAPI v0.1.12), with bearer auth: create, list, get, update and delete Sprites; checkpoints; exec (`POST /v1/sprites/{name}/exec`, non-TTY); exec sessions (list, kill); filesystem (read, write, list, copy…); services; network, privileges and resource policies; usage **[S8]**. WebSocket exec and attach live at `wss://api.sprites.dev/v1/sprites/{name}/exec` **[S17]**.
  - `sprite` CLI: `create --skip-console --label`, `exec --env --dir --file --no-stdin`, `sessions`, `checkpoint`, `restore`, `destroy --force`, `file push/pull`, and `api <path> -- <curl args>` for anything else **[S10]**. Use `--skip-console` from a script, because `create` otherwise opens a console **[S10]**.
  - `@fly/sprites` 0.2.3 (Node ≥ 24, no dependencies) **[S12]**. On `SpritesClient`: `createSprite(name, {config, environment, urlSettings, labels, waitForCapacity, runtime})`, `getSprite`, `listAllSprites(prefix)`, `deleteSprite`. On a `Sprite`: `exec`/`execFile`/`spawn` (WebSocket), `createSession`/`attachSession`/`listSessions`/`killSession`, `createService`/`startService`/`getServiceLogs`, `createCheckpoint`/`listCheckpoints`/`restoreCheckpoint` (streamed NDJSON), filesystem methods, and `delete()` **[S12]**. Its README warns that `execFileHTTP` cannot reliably reassemble large output, so use the WebSocket `exec`/`execFile` methods instead **[S12]**.
- **Authentication from inside a Sprite.** Nothing in the docs gives a Sprite credentials for its org. The only in-Sprite control plane is `/.sprite/api.sock`, and it only covers the Sprite itself: Tasks, its own checkpoints, its own services **[S3, S4, S5]**. So the main Sprite needs an org token in the format `org-slug/org-id/token-id/token-value`, created at `sprites.dev/account` **[S7, S9]**.
  - The SDK takes the token as a constructor argument, and Fly's examples read it from `SPRITE_TOKEN` or `SPRITES_TOKEN` **[S12, S18]**.
  - The CLI takes `sprite auth setup --token …` **[S7, S10]**. `SPRITE_TOKEN` is a legacy fallback "if no stored token" **[S18]**.
  - The swarm blog post says: "All you need is a Sprites API token … and Claude Code on the orchestrator" **[S13]**.
  - **Unconfirmed:** whether the `sprite` CLI is preinstalled inside a Sprite. The default image repo doesn't install it **[S19]**, but the install script `curl -fsSL https://sprites.dev/install.sh | bash` is documented **[S7]**.
  - **Unconfirmed:** whether API tokens can be scoped, for example to a name prefix. Only the hosted MCP's OAuth token is documented as "restricted" to an `mcp-` prefix **[S20]**.
- **Limits.** Creation is rate-limited to "10 sprites/minute on pay-as-you-go" **[S11]**. Concurrency limits are "per-org and scale with the plan". Only Hero's are stated (100 running, 100 warm, unlimited cold), and going over fails provisioning with `max sprites per org exceeded` **[S11]**. The Free plan lists "Up to 3 Machines and 3 Sprites" **[S16]**. **Unconfirmed:** the cap that applies to our org or its trial credit. This matters, because the plan needs 5 Sprites at once.
- **Reaching a cantiere's app from the main Sprite** (for the Playwright suite). Each Sprite URL is private by default and accepts an org token as `Authorization: Bearer` **[S10, S21]**. The API also mentions an `internal_url` like `http://<svc>--<sprite>--default.sprite.internal`, "subject to a service grant" **[S8]**. **Unconfirmed:** how to set up service grants; I found no docs page for them.

### Checkpoints and forking

- **Checkpoints.** A checkpoint is a copy-on-write snapshot of the writable overlay: files, packages, dotfiles, on-disk databases. It does not capture processes or memory **[S5]**. IDs are sequential (`v0`, `v1`, …), and there are also hidden `auto-` checkpoints **[S5]**.
  - Restore is asynchronous: it restarts the environment and kills sessions. Services come back from their definitions **[S5, S10]**. On the newer storage (SBD, the default for new Sprites), a restore takes "about as long as restarting your Sprite" **[S6, S22]**.
  - The last 5 checkpoints are mounted read-only at `/.sprite/checkpoints/` **[S5]**. You are billed for the changed blocks you keep **[S5]**.
  - Checkpoints can be driven from inside the Sprite (`sprite-env checkpoints create|list|restore`) **[S5]**, or from outside with `POST /v1/sprites/{name}/checkpoint` and `POST …/checkpoints/{id}/restore`, the SDK's `createCheckpoint`/`restoreCheckpoint`, or the CLI's `sprite checkpoint create`/`sprite restore` **[S8, S10, S12]**.
- **A restore only targets the same Sprite.** The API's restore path is `/v1/sprites/{name}/checkpoints/{id}/restore` and takes no target Sprite **[S8]**. `CreateSpriteRequest` has no source or checkpoint field **[S8]**, and neither does the SDK's `CreateSpriteOptions` **[S12]**.
- **Forking.** SBD "enables drive forking: you can create a template Sprite, and then efficiently clone millions of times" (Kurt Mackey, 24 Jul 2026) **[S15]**. The Sprites release notes record "New: Fork a Sprite to Create a New One. Admins can now fork an existing sprite's storage at any point in time and spin up a brand-new sprite from it". A later fix mentions the "Fork button" on the "admin sprite page" and a "~90-second process" (April 2026) **[S14]**.
  - **Unconfirmed:** whether "admins" means org admins in the dashboard or Fly staff. The wording ("admin sprite page", "admin console") suggests a Fly-internal console.
  - Either way it isn't scriptable through any public API, CLI or SDK surface **[S8, S10, S12]**.
  - The same post invites sign-ups for a "Fancy Sprite Beta … a weird beta Sprite that can clone itself" **[S15]**. Asking Fly for that beta during Hacksgiving is an option. **Unconfirmed:** that it is available.
- **What Fly documents instead.** To move state into a new Sprite, `rsync -a -e 'sprite exec -s <src> --stdin --' env:/path .` out and back in, then recreate Services, env vars and labels by hand **[S6]**.

### Pricing

From the Sprites page and FAQ **[S11]** and the Fly pricing page **[S16]**:

| Resource | Rate | Billed when |
| - | - | - |
| CPU time (cumulative `cpu.stat`) | $0.0385 / CPU-hour | Running only |
| Memory time | $0.021875 / GB-hour | Running only |
| Hot storage | $0.000683 / GB-hour (about $0.50 / GB-month) | While awake |
| Cold storage | $0.000027 / GB-hour (about $0.02 / GB-month) | Until the data is deleted |

- "Nothing is charged per sprite. A sprite that exists but does nothing costs nothing beyond its storage" **[S11]**. Sprites bandwidth is not metered **[S11]**. "All resources are billed hourly, based on actual usage" **[S11]**. Storage is TRIM-friendly, so you pay for the bytes written, not for 100 GB **[S1]**.
- **Memory caveat.** The pricing page says "actual memory usage" **[S16]**. The usage API counts `reserved_memory_byte_sec`: "max_ram_gb while running, or for a Sprite running with dynamic memory the memory its host measures it holding" **[S23]**. Fly notes that "RAM is almost always the line that dominates" **[S11]**. So budget memory generously.
- **Fly's own example.** A "Claude Code Session" of 4 h, with bursts to 8 CPU / 8 GB averaging 30% of 2 CPUs and 1.5 GB, costs $0.23: CPU $0.09, memory $0.13, hot storage $0.01 **[S11]**.
- **Credits.** "Credits apply to Sprites usage only", not to plan fees **[S11]**. The only trial in the FAQ is "$1 trial credit … lasts 7 days" **[S11]**. **Unconfirmed:** the $30 Hacksgiving credit, its expiry, and which plan the org sits on.

### Budget estimate

My arithmetic on the rates above. The CPU and memory averages are assumptions, not measurements.

Per cantiere of 2 h, running throughout with a Task held:

| Scenario | CPU | Memory | Hot storage | Cost |
| - | - | - | - | - |
| Typical: agent mostly waits on the model, with builds and tests in bursts | 1 CPU avg → 2 CPU-h = $0.08 | 3 GB → 6 GB-h = $0.13 | 10 GB × 2 h = $0.01 | **≈ $0.22** |
| Heavy | 4 CPU avg → 8 CPU-h = $0.31 | 8 GB → 16 GB-h = $0.35 | 20 GB × 2 h = $0.03 | **≈ $0.69** |
| Ceiling: 8 vCPUs pegged | 16 CPU-h = $0.62 | 16 GB → 32 GB-h = $0.70 | 20 GB × 2 h = $0.03 | **≈ $1.35** |

Main Sprite held awake for 12 h overnight. The scoring is assumed to be 4 Playwright runs of about 15 min at 2 CPU and 2 GB:
- Orchestration: 0.1 CPU avg = 1.2 CPU-h → $0.05. Memory 1 GB × 12 h → $0.26. Hot storage 5 GB × 12 h → $0.04.
- Scoring: 2 CPU-h → $0.08, 2 GB-h → $0.04.
- Total about $0.47, with a pessimistic ceiling of about $2.

Cold storage for 5 Sprites × 10 GB kept for a week: 50 × 168 × $0.000027 ≈ $0.23.

| Night | 4 cantieri | Main | Storage | Total |
| - | - | - | - | - |
| Typical | $0.88 | $0.47 | $0.23 | **≈ $1.6** |
| Ceiling | $5.40 | $2.00 | $0.23 | **≈ $7.6** |

So $30 covers the real night plus about 3 full rehearsals, even at the ceiling. The failure mode that eats the budget is a Sprite that never pauses. A leaked heartbeat loop or a forgotten session costs up to about $0.67 per hour at the ceiling, which is about $16 per day. Two guards: let Tasks expire (5 min heartbeat, never a raw 1 h hold), and destroy each worker once its results are copied out.

## Experiments for the follow-up task

Everything here creates real Sprites, so run it from the task ticket, not from research. Use a name prefix like `collaudo-` and labels so cleanup is a single sweep.

**0. Account and limits** (run locally):
```sh
sprite org list                       # which org; is this the one with the $30 credit?
sprite list                           # existing Sprites count toward any cap
sprite api /v1/usage -- -sS           # baseline usage before the experiment
```
Then create 5 Sprites in a row (`sprite create --skip-console collaudo-probe-N`) and see whether the 4th or 5th fails with `max sprites per org exceeded` **[S11]**. If it does, the gara must run cantieri in batches of ≤ 2 workers next to the main Sprite.

**1. Auth from inside the main Sprite:**
```sh
sprite create --skip-console --label collaudo collaudo-main
sprite exec -s collaudo-main -- sh -c 'command -v sprite || echo "no sprite CLI"'
# if missing: curl -fsSL https://sprites.dev/install.sh | bash    [S7]
sprite file push -s collaudo-main ./sprites-token /home/sprite/.sprites-token      # keep the token off the command line
sprite exec -s collaudo-main -- sh -c 'sprite auth setup --token "$(cat ~/.sprites-token)" && sprite list'
``` SDK equivalent, on the main Sprite (Node ≥ 24):
```ts
import { SpritesClient } from '@fly/sprites';
const client = new SpritesClient(process.env.SPRITES_TOKEN!);
const w = await client.createSprite('collaudo-w1', { labels: ['collaudo'], waitForCapacity: true });
console.log((await w.exec('uname -a && claude --version')).stdout);
```

**2. Sleep behaviour without a Task.** This confirms the "freezes after ~30 s" finding:
```sh
sprite exec -s collaudo-w1 --no-stdin -- sh -c 'nohup sh -c "while :; do date >> /tmp/tick; sleep 5; done" >/dev/null 2>&1 &'
# then poll status from outside, without exec (which would wake it):
sprite api /v1/sprites/collaudo-w1 -- -sS | jq -r .status   # expect running → warm within ~30–60 s
# later: gaps in /tmp/tick show when it was frozen; a restarted loop or missing file means a cold boot
```
Also test whether an *outbound* long-lived connection (for example `curl -N` to a streaming endpoint) keeps it running. That settles whether Claude Code's model stream alone would hold it.

**3. Service plus Task heartbeat**, the shape of a cantiere **[S3, S4, S9]**:
```sh
sprite exec -s collaudo-w1 -- sprite-env services create cantiere --cmd bash --args "-lc,/home/sprite/run-cantiere.sh" --dir /home/sprite --no-stream
```
`run-cantiere.sh` does `sprite-env curl -X POST /v1/tasks -d '{"name":"cantiere","expire":"5m"}'`, starts a background `PUT /v1/tasks/cantiere {"expire":"5m"}` loop every 60 s, runs night-shift, then deletes the Task, kills the loop and calls `sprite-env services stop cantiere`. Verify it with `sprite exec -s collaudo-w1 -- sprite-env curl /v1/tasks` and by watching `status` stay `running` for longer than an hour. SDK: `w.createService('cantiere', { cmd: 'bash', args: ['-lc', '/home/sprite/run-cantiere.sh'], needs: [] })`.

**4. Base preparation without forking.** Time both options:
- (a) Run the provisioning script on a fresh Sprite: `sprite exec -s collaudo-w1 --file ./provision.sh:/tmp/provision.sh -- bash /tmp/provision.sh`.
- (b) Stream a prepared base: `sprite exec -s collaudo-base -- tar -C /home/sprite -czf - base | sprite exec -s collaudo-w1 --stdin -- tar -C /home/sprite -xzf -`, or Fly's `rsync -a -e 'sprite exec -s collaudo-base --stdin --' env:/home/sprite/base .` and back **[S6]**.

Record `version` and `environment_version` from `GET /v1/sprites/{name}` for each worker to confirm identical images **[S8]**.

**5. Checkpoint and restore inside one cantiere:**
```sh
sprite checkpoint create -s collaudo-w1 --comment "provisioned"
sprite checkpoint list -s collaudo-w1
sprite restore -s collaudo-w1 v1        # time it; confirm Services come back [S5]
```

**6. Reaching the worker's app from the main Sprite for Playwright:**
```sh
curl -H "Authorization: Bearer $SPRITES_TOKEN" "$(sprite api /v1/sprites/collaudo-w1 -- -sS | jq -r .url)"   # [S8, S10]
```
Also test whether a request to a *warm or cold* worker URL wakes it and reaches a Service started with `--http-port` **[S4]**.

**7. Cost check and teardown:**
```sh
sprite api "/v1/usage?group_by=sprite&start=<ISO start>" -- -sS     # CPU-sec and memory byte-sec per Sprite [S23]
for s in $(sprite list --prefix collaudo-); do sprite destroy --force "$s"; done   # check `sprite list` prints bare names first
```

**8. Optional:** ask Fly about the self-cloning Sprite beta for Hacksgiving **[S15]**.

## Sources

- **[S1]** Lifecycle and Persistence: https://docs.fly.io/sprites/concepts/lifecycle
- **[S2]** Working with Sprites: https://docs.fly.io/sprites/working-with-sprites
- **[S3]** Keeping a Sprite Running (Tasks API): https://docs.fly.io/sprites/keeping-sprites-running
- **[S4]** Services: https://docs.fly.io/sprites/concepts/services
- **[S5]** Checkpoints: https://docs.fly.io/sprites/concepts/checkpoints
- **[S6]** Sprite Maintenance: https://docs.fly.io/sprites/sprite-maintenance
- **[S7]** CLI Authentication: https://docs.fly.io/sprites/cli/authentication
- **[S8]** Sprites API OpenAPI spec v0.1.12: https://docs.fly.io/sprites/api/openapi.json, rendered at https://docs.fly.io/sprites/api/sprites/create-a-sprite and sibling pages
- **[S9]** Claude Managed Agents integration: https://docs.fly.io/sprites/integrations/claude-managed-agents
- **[S10]** `sprite` CLI `--help` output (`create`, `exec`, `sessions`, `attach`, `checkpoint`, `restore`, `destroy`, `api`, `auth setup`, `url`, `config update`), `sprite version 2026-11-03 (4eb1509)`
- **[S11]** Sprites product page, pricing and FAQ: https://fly.io/sprites/
- **[S12]** `superfly/sprites-js` @ `c2fa952` (2026-11-19), package `@fly/sprites` 0.2.3: `README.md`, `src/types.ts`, `src/client.ts`, `src/sprite.ts`, `src/exec.ts`. https://github.com/superfly/sprites-js
- **[S13]** "Agent Swarms on Sprites", Fly blog, 9 Feb 2026: https://fly.io/blog/agent-swarms-on-sprites/
- **[S14]** Sprites release notes (April 2026 entries "New: Fork a Sprite to Create a New One" and "Fixed: Sprite snapshots, forking, and fork progress"): https://fly.io/sprites/release-notes/
- **[S15]** "Turn And Face The Strange", Fly blog, 24 Jul 2026: https://fly.io/blog/kurt-scott-money-sprites/
- **[S16]** Fly.io pricing (plans and Sprites pricing): https://fly.io/pricing/
- **[S17]** Execute Command (WebSocket): https://docs.fly.io/sprites/api/websockets/execute-command
- **[S18]** CLI Commands Reference (Environment Variables): https://docs.fly.io/sprites/cli/commands, and Quickstart: https://docs.fly.io/sprites/quickstart
- **[S19]** `superfly/sprites-images` (default image Dockerfiles): https://github.com/superfly/sprites-images
- **[S20]** Remote MCP Server: https://docs.fly.io/sprites/integrations/remote-mcp
- **[S21]** Sprite networking: https://docs.fly.io/sprites/concepts/networking
- **[S22]** "SBD: We Have a Filesystem at Home", Fly blog, 22 Oct 2026: https://fly.io/blog/sprites-block-device/
- **[S23]** Read sprite usage (API): https://docs.fly.io/sprites/api/usage/read-sprite-usage
