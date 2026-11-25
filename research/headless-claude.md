# Can Claude Code and night-shift run headless on a Sprite under a Team plan?

Research for [#4](https://github.com/bernardini687/collaudo/issues/4). Researched 25 Nov 2026 against Claude Code 2.1.329 (local), night-shift @ `749ae7e`, and the docs linked inline. Anything marked **(unconfirmed)** needs the experiment at the end.

## Answer

- **Token on a Team seat: yes.** `claude setup-token` mints a one-year OAuth token for "a Pro, Max, Ultra, Team, or Enterprise plan", used via `CLAUDE_CODE_OAUTH_TOKEN` ([auth docs][auth-token]). It can only make model requests, which is all `claude -p` needs.
- **Limits are per member, not pooled.** All four cantieri draw on the same seat. A Standard seat gets 1.25x Pro's per-session allowance, a Premium seat 6.25x, and both also have a weekly limit ([Team plan][team]). The session window resets five hours after its first message ([limits][limits]). The weekly window resets at a fixed time per account.
- **Four back-to-back cantieri will almost certainly hit the 5-hour limit on this seat.** An earlier 6-ticket night-shift run (about 1h40m, on what is most likely the same Team seat, seat type unknown) used **about 94% of one 5-hour window and 11% of the weekly allowance** (from its `rate_limit_event`s, see [Usage](#usage-what-four-cantieri-cost)). In `-p` mode Claude Code does not wait for the reset. It ends the run with `You've hit your session limit · resets 3:45pm` ([errors][errors-limit]).
- **night-shift does not recognise that message.** Its limit regex (`usage limit|rate limit|limit reached|\b429\b|resets? at`, [`cli.py:288`][ns-cli]) matches none of the four documented messages (tested below). Unless the stream also says `429` or `rate limit` **(unconfirmed)**, a limit hit counts as a failed phase. The ticket is parked and its dependents are skipped, when it should wait 20 minutes and resume. **This changes the plan:** fix the regex in night-shift or confirm otherwise before the gara.
- **Preinstalled Claude Code version: not documented.** Fly says only that every Sprite comes with Claude Code preinstalled ([Fly][fly-cc], [env][fly-env]). The one outside report says it "is a bit old, but it updates itself" ([Copes][copes], secondary). **(unconfirmed: read it on a Sprite.)**
- **Pinning works the normal way.** Install an exact version with `curl -fsSL https://claude.ai/install.sh | bash -s 2.1.329` and block updates with `DISABLE_UPDATES=1` ([setup][setup-version]). night-shift already sets `DISABLE_AUTOUPDATER=1` for its sessions ([`cli.py:326`][ns-cli]). Check `which -a claude` so the preinstalled copy doesn't shadow the pinned one.
- **What night-shift needs on a worker:** Python ≥ 3.11 (stdlib only), uv to install it, git with a commit identity, `claude` on PATH, and the skills its phase prompts name. `osascript` and `caffeinate` are optional (macOS only, both guarded by `shutil.which`).
- **`/simplify` and `/code-review` are both bundled with Claude Code** ([commands][cmds]). **But night-shift's review prompt is written for Matt Pocock's `code-review` skill, not the bundled one.** It expects `## Standards` / `## Spec` sections, two sub-agents and a "smell baseline". A file skill named `code-review` replaces the bundled one ([skills][skills-collide]).
- **`/implement` is Matt Pocock's `implement` skill** ([mattpocock/skills][mp-implement]). It calls `/tdd`, which in turn reaches `codebase-design`. The last real night-shift run used a local edit that drops the skill's "call code-review" and "Commit your work" lines.
- **Cleanest identical setup:** commit the skills (`implement` (edited), `code-review`, `tdd`, `codebase-design`) into the kanban starter repo's `.claude/skills/`. Then every cantiere gets them from `git clone` at the same commit. Push one night-shift wheel to each Sprite. Run with an empty `CLAUDE_CONFIG_DIR`, so Fly's preinstalled `~/.claude` (Fly's agent instructions, its `sprite-api-gateway` skill) can't differ or shadow anything. Exact steps are [at the end](#setup-steps-for-the-sprite-experiment).

## Detail

### 1. Authentication on a Team seat

- `claude setup-token` "opens the same browser authorization flow as `/login`" and prints a token that is valid for one year. It doesn't save the token anywhere. You set it as `CLAUDE_CODE_OAUTH_TOKEN`. "This token authenticates with your Claude subscription and requires a Pro, Max, Ultra, Team, or Enterprise plan. It can only make model requests, so it can't establish Remote Control sessions or fetch claude.ai connectors." ([auth docs][auth-token]). Local `claude setup-token --help` on 2.1.329 says "Set up a long-lived authentication token (requires Claude subscription)".
- Precedence: `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `apiKeyHelper` all outrank `CLAUDE_CODE_OAUTH_TOKEN`. In `-p` mode an `ANTHROPIC_API_KEY` that is present "is always used" ([auth precedence][auth-prec]). Make sure the Sprite's environment has none of them **(unconfirmed what a Sprite sets)**.
- `--bare` mode does not read `CLAUDE_CODE_OAUTH_TOKEN` ([auth docs][auth-token]). night-shift doesn't pass `--bare` ([`cli.py:318`][ns-cli]), and must not start to: bare mode also skips skill auto-discovery and hooks ([headless][headless-bare]).
- Terms: OAuth/subscription auth "is designed to support ordinary use of Claude Code". Signing in to "the unmodified Claude Code binary with their own Claude subscription", including on a hosting platform, is allowed ([legal][legal]). night-shift drives the real `claude` binary with the user's own seat, which fits that.
- The token is minted for whichever org you approve in the browser. `forceLoginOrgUUID` doesn't apply to `setup-token` ([auth docs][auth-org]). On this machine `claude auth status` reports a "Claude Team account" login.

### 2. Usage limits, and what four cantieri cost

What the docs say:

- Team Standard: "1.25x the Pro plan's per-session usage allowance" plus "a weekly usage limit that applies across all models". Premium: 6.25x per session, also with a weekly limit. "Usage limits on Team plans are per-member, rather than applied to the team as a whole" and "can't be transferred or shared between team members" ([Team plan][team]).
- The session limit's "period starts when you send your first message, and your limit resets in full five hours later". Claude Code, claude.ai and Desktop "count towards the same usage limit" ([limits][limits]).
- Owners can turn on usage credits ("billed at standard API rates", with an optional org-wide monthly cap) so members keep working past the limit, Claude Code included ([credits][credits]). Whether credits kick in for a `setup-token` session is not stated **(unconfirmed)**.
- In `-p` mode the run just ends at the limit. The messages are `You've hit your session limit · resets 3:45pm`, `You've hit your weekly limit · resets Mon 12:00am`, `You've hit your Opus limit · …` and `You've hit your Sonnet limit · …`. Waiting and continuing after the reset is offered only "in an interactive session" ([errors][errors-limit]). The `system/api_retry` stream event has an `error` category that includes `rate_limit` ([headless][headless-retry]).

<a id="usage-what-four-cantieri-cost"></a>What an earlier night-shift run actually used (local state of a 6-ticket run on 22 Nov 2026, Claude Code 2.1.329, `apiKeySource: none`, so a claude.ai login. Most likely the same Team seat, Standard/Premium unknown). Its stream logs carry `rate_limit_event`s with `unifiedWindows` utilisation:

| | start | end |
|---|---|---|
| 5-hour window A (to 14:00) | 0.34 | 0.65 |
| 5-hour window B (from 14:00) | 0.00 | 0.63 |
| 7-day window | 0.61 | 0.72 |

So 6 tickets (implement + simplify + review each, about 1h40m of agent time, $20.5 API-equivalent by `total_cost_usd`) took about **0.94 of a 5-hour window** and **0.11 of the week**. Scaled to four cantieri of similar size, that is roughly 3–4 windows' worth in a night that only spans about 2 windows, and about 45% of the weekly allowance. This is an extrapolation, and the sample may include whatever else the user was doing at the time.

Consequences for the gara:

- With night-shift's current regex a limit hit is probably a failure, not a wait (next section). Even once it waits, a later cantiere would sit through limit pauses that an earlier one didn't get. That shouldn't change code quality, but it does make wall-clock comparisons meaningless and could push the night past morning.
- Options: a Premium seat (5x Standard per session), usage credits with a cap, fewer or smaller work orders, starting the night with a fresh weekly window, or one cantiere per night. Which one is a plan decision.

### 3. night-shift's limit handling

- `transient_kind()` classifies a failed run by searching the result text plus the stderr tail for `usage limit|rate limit|limit reached|\b429\b|resets? at` ([`cli.py:284-293`][ns-cli]). On a match it waits 20 minutes and resumes the same session, up to 18 times (6 h) ([`cli.py:47-51`, `349-385`][ns-cli]).
- The documented messages don't match. Tested with night-shift's own regex:

  ```
  False  You've hit your session limit · resets 3:45pm
  False  You've hit your weekly limit · resets Mon 12:00am
  False  You've hit your Opus limit · resets 3:45pm
  True   5-hour limit reached - resets 3pm      (the older wording in the help center)
  ```

- Whether the result or stderr of a limited `-p` run also contains `429` or `rate limit` is **(unconfirmed)**. The real run above never hit a limit. A robust fix would also match `hit your .* limit`, or read the `rate_limit_event` / `api_retry` events that are already in the stream log. That is a night-shift change, not made here.
- A weekly-limit hit can't be waited out within the 6-hour retry budget.

### 4. Claude Code version on a Sprite, and pinning

- Fly: "Every new Sprite on Fly.io comes with Claude Code preinstalled" ([Fly][fly-cc]). The environment lists "AI/CLI Tools: Claude CLI, Gemini CLI, OpenAI Codex, Cursor" ([env][fly-env]). No version and no update policy is documented. One blog says the preinstalled version "is a bit old, but it updates itself" ([Copes][copes], secondary source).
- The docs disagree on the OS: "Sprites run Ubuntu 25.10" ([env][fly-env]) versus "New Sprites run on a fresh install of Ubuntu 26.04" ([maintenance][fly-maint]). Either one meets Claude Code's Ubuntu 20.04+ requirement ([setup][setup]).
- Sprites run as the non-root `sprite` user with passwordless sudo, so `--dangerously-skip-permissions` works ([Fly][fly-cc]). Fly's design post says their preinstalled Claude is "taught" to checkpoint, register services and read logs, and "will checkpoint aggressively for you without asking" ([Fly blog][fly-design]). That is agent configuration living somewhere in the image **(unconfirmed where: probably `~/.claude`)**, and it should not take part in a benchmark run.
- Pinning ([setup][setup-version]):
  - `curl -fsSL https://claude.ai/install.sh | bash -s 2.1.329` installs exactly that version (to `~/.local/share/claude/versions/`, launcher `~/.local/bin/claude`). Locally `claude install [target]` does the same.
  - `DISABLE_AUTOUPDATER=1` stops background updates only. `DISABLE_UPDATES=1` also blocks `claude update` / `claude install`. The installer keeps the two newest versions and prunes the rest.
  - Linux binaries aren't code-signed. The signed `manifest.json` at `downloads.claude.ai/claude-code-releases/<version>/` carries each binary's SHA256, which can be used to check every cantiere runs the same bytes ([setup: integrity][setup-integrity]).
- night-shift sets `DISABLE_AUTOUPDATER=1` in each session's environment ([`cli.py:326`][ns-cli]). The pinned version must still be the first `claude` on PATH.
- Network: if a Sprite network policy is ever applied (egress is unrestricted by default, [networking][fly-net]), Claude Code needs at least `api.anthropic.com` and `platform.claude.com` (OAuth refresh), plus `downloads.claude.ai` for the installer ([network][net]).

### 5. What night-shift needs on a worker

From the source at `749ae7e`:

- **Python ≥ 3.11**, no dependencies ([`pyproject.toml`][ns-pyproject]: `requires-python = ">=3.11"`, `dependencies = []`). The guard hook runs as `sys.executable guard.py` ([`cli.py:254-262`][ns-cli]), so it uses the same interpreter as the tool.
- **uv** to install it (`uv tool install`, [README][ns-readme]). uv is not in Fly's preinstalled list ([env][fly-env]). Install it pinned with `curl -LsSf https://astral.sh/uv/<version>/install.sh | sh` ([uv][uv]).
- **The tool itself:** night-shift has no git remote, so it has to be shipped. A wheel built from `749ae7e` (`uv build --wheel`, checked locally) contains the prompts and `contracts.toml`. Push it with `sprite file push` ([CLI][fly-cli]) and `uv tool install` it.
- **git**, preinstalled ([env][fly-env]). Also a commit identity: the loop runs `git commit` itself ([`cli.py:441`][ns-cli]), while sessions can't write git config (guard).
- **`claude`** with the flags it passes: `-p --model --effort --dangerously-skip-permissions --settings --output-format stream-json --verbose --name --append-system-prompt --resume` ([`cli.py:318-325`][ns-cli]). All are present in 2.1.329.
- **The project:** tickets as `NN-slug.md` with a `**Blocked by:**` line and `**Status:** ready-for-agent` (written by `/to-tickets`), plus `.night-shift/config.toml` and `notes.md` ([README][ns-readme], [`tickets.py`][ns-tickets]). Default models are `claude-sonnet-5-5` (implement, simplify) and `claude-opus-5-5` (review) ([`config.py:48-55`][ns-config]).
- **Optional, macOS only:** `osascript` notifications and `caffeinate`. Both are skipped when missing ([`cli.py:147`, `651`][ns-cli]). On a Sprite, keeping the VM awake is the [Tasks API][fly-tasks]'s job, or an attached session's ("A Sprite stays awake while it has an active session", [Fly][fly-cc]). This matters during night-shift's silent 20-minute limit waits **(unconfirmed whether a quiet `sprite exec` counts as activity: [idle detection][fly-env] lists "Active exec/console commands")**.

### 6. The skills: what each phase expects

| phase | prompt | resolves to | evidence |
|---|---|---|---|
| implement | `/implement {issue_path}` | a file skill, required (not bundled) | [`config.py:49`][ns-config]. doctor reports "not on disk and not a known bundled skill: the phase can't start" ([`doctor.py:233`][ns-doctor]) |
| simplify | `/simplify the changes made for …` | **bundled** `/simplify` | `bundled = ["simplify", "code-review"]` ([`contracts.toml`][ns-contracts]). Bundled per [commands][cmds] ("Four review agents run in parallel …") |
| review | `/code-review the changes made for …` | **should be** Matt Pocock's `code-review` file skill | see below |

**`/implement`.** It isn't in `~/.claude/skills` on this machine. The night-shift project that last ran successfully had it as a project skill. That skill is Matt Pocock's [`skills/engineering/implement`][mp-implement] (pinned via `skills-lock.json` at `abeeaf9`, unchanged on `main` since), with two lines removed by hand:

```
Once done, call the Skill tool with "code-review" to review the work.

Commit your work to the current branch.
```

Upstream still has both. The first would run a second review inside the implement phase. The second is overridden by night-shift's prompt ("This replaces the 'Commit your work' step of `/implement`", [`prompts/implement.md`][ns-prompts]), and that project's `doctor-ack.toml` acknowledges the removal. The skill calls `/tdd` ("Call the Skill tool with "tdd" where possible"). `tdd` in turn reaches `codebase-design` and says to "confirm [seams] with the user", which night-shift's "never ask questions" rule covers.

**`/code-review`.** Claude Code bundles a `/code-review` that "checks the current diff for correctness bugs" with effort levels and `--fix`/`--comment` ([commands][cmds]). night-shift's [`prompts/review.md`][ns-prompts] and the review `[[expect]]` entries in [`contracts.toml`][ns-contracts] are written around a different skill. They expect `## Standards` and `## Spec` sections, "the skill's two sub-agents", "the skill's smell baseline", a `<base>...HEAD` diff and an `issue-tracker.md` check. That is exactly Matt Pocock's [`code-review`][mp-code-review]. A personal or project skill named `code-review` replaces the bundled one ("A project `code-review` skill replaces `/code-review`", [skills][skills-collide]). The last run had it as a project skill and acknowledged the doctor's `review:overrides-bundled` finding with "intentional, prompt matches the project skill". **So the worker must carry Matt Pocock's `code-review` as a file.** Without it, review silently runs the bundled bug-hunter against a prompt it doesn't fit. (`contracts.toml` listing `code-review` as bundled only means a file with that name gets flagged as an override.)

**`/simplify`** stays bundled, so its text is tied to the Claude Code version. Pinning the version pins the skill.

**Where to put them.** Skills load from personal `~/.claude/skills`, project `.claude/skills` and plugins, and personal wins over project ([skills][skills-collide]). night-shift's doctor resolves the same way and honours `CLAUDE_CONFIG_DIR` ([`doctor.py:75-76`, `96-113`][ns-doctor]). The README says "in `~/.claude/skills`", but project skills work too (that's how the last run did it). Fly preinstalls a `sprite-api-gateway` skill into `~/.claude/skills/` on every Sprite ([connectors][fly-connectors]). A cantiere could also pick up skills synced from the claude.ai account ([skills][skills]). An OAuth token "can only make model requests" ([auth docs][auth-token]), so syncing probably doesn't happen **(unconfirmed)**. The stream's `system/init` event lists the loaded skills, which is the check (the last run's showed `code-review, implement, tdd, simplify`).

Recommended: **commit the four skill folders into the kanban starter repo's `.claude/skills/`** (real files, not symlinks into `.agents/`), and run every cantiere with **`CLAUDE_CONFIG_DIR` pointing at a fresh, empty directory**. The skill text then comes from the commit each cantiere clones, nothing in Fly's `~/.claude` can shadow or add to it, and the bundled `/simplify` comes from the pinned binary. If the benchmark's variable is the "agent workflow", the skills folder is that variable, and keeping it in the repo makes it explicit. The `npx skills experimental_install` route from `skills-lock.json` ([skills CLI][skills-cli]) would refetch upstream `implement` and fail the hash on the edited copy, so vendoring is simpler.

## Setup steps for the Sprite experiment

Locally, once:

1. `claude setup-token` on the Team login. Keep the token out of git, in a local file with mode 600.
2. Build the tool from a clean clone, so nothing is written into the night-shift repo: `git clone ~/personal/projects/night-shift /tmp/ns && uv build --wheel --directory /tmp/ns --out-dir /tmp/ns-dist`.
3. In the kanban starter repo, add `.claude/skills/{implement,code-review,tdd,codebase-design}/` (`implement` with the two lines removed), `.night-shift/config.toml`, `.night-shift/notes.md` and one tiny ready-for-agent ticket for the smoke test.

Per Sprite (`$S` = sprite name):

4. Create it and record what ships:
   ```sh
   sprite create --skip-console $S
   sprite exec -s $S -- bash -lc 'head -2 /etc/os-release; which -a claude; claude --version; \
     ls -la ~/.claude ~/.claude/skills; cat ~/.claude/CLAUDE.md ~/.claude/settings.json 2>/dev/null; \
     env | grep -iE "anthropic|claude"; python3 --version; git --version; uv --version'
   ```
   This answers the open questions: preinstalled version, Fly's agent config, stray API keys, Python ≥ 3.11.
5. Pin Claude Code and uv, and install night-shift:
   ```sh
   sprite exec -s $S -- bash -lc 'curl -fsSL https://claude.ai/install.sh | bash -s 2.1.329 && \
     curl -LsSf https://astral.sh/uv/0.11.24/install.sh | sh'
   sprite file push -s $S /tmp/ns-dist/night_shift-0.1.0-py3-none-any.whl /home/sprite/
   sprite file push -s $S ./collaudo.env /home/sprite/.collaudo.env   # CLAUDE_CODE_OAUTH_TOKEN=…, DISABLE_UPDATES=1, CLAUDE_CONFIG_DIR=/home/sprite/.claude-collaudo
   sprite exec -s $S -- bash -lc 'chmod 600 ~/.collaudo.env && mkdir -p ~/.claude-collaudo && \
     ~/.local/bin/uv tool install ~/night_shift-0.1.0-py3-none-any.whl && \
     git config --global user.name "collaudo" && git config --global user.email "collaudo@localhost"'
   ```
6. Verify identity, auth and skills (each line should give the same output on every cantiere):
   ```sh
   sprite exec -s $S -- bash -lc 'set -a; . ~/.collaudo.env; set +a; export PATH=$HOME/.local/bin:$PATH
     which claude; claude --version; sha256sum ~/.local/share/claude/versions/2.1.329
     claude auth status --text | grep -i "login method"
     cd ~/kanban && claude -p --output-format stream-json --verbose "reply ok" | head -1 | jq "{apiKeySource, skills}"
     night-shift doctor --probe'
   ```
   Expect `implement`, `code-review`, `tdd` from the project, `simplify` bundled, and no `sprite-api-gateway` (empty config dir).
7. Smoke-run one ticket: `night-shift plan .scratch/<feature>` and then `night-shift run .scratch/<feature>`, inside a detachable session (`sprite exec --tty …`, then `Ctrl+\`) or with a Tasks API heartbeat ([Tasks][fly-tasks]). Check the ledger, the commit on the `night-shift` branch and `REPORT.md`.
8. Limit behaviour: don't burn a window to test it. Either decide to fix night-shift's regex, or check a real limited `-p` run's result and stderr for `429` / `rate limit`.

Two variants worth comparing in the experiment:

- **Fresh Sprite per cantiere** (steps 4–7 each time, scripted). The cantieri stay around for judging. They are identical by version pin + hash + repo commit.
- **One golden Sprite**: set it up once, `sprite checkpoint create`, then `sprite restore` between cantieri ([checkpoints][fly-checkpoints]). Identical by construction, but only one cantiere exists at a time. There is no documented way to create a Sprite from another Sprite's checkpoint (the create API takes only `name` and `url_settings`, [API][fly-create]).

## Sources

[auth-token]: https://code.claude.com/docs/en/authentication#generate-a-long-lived-token
[auth-prec]: https://code.claude.com/docs/en/authentication#authentication-precedence
[auth-org]: https://code.claude.com/docs/en/authentication#restrict-login-to-your-organization
[setup]: https://code.claude.com/docs/en/setup#system-requirements
[setup-version]: https://code.claude.com/docs/en/setup#install-a-specific-version
[setup-integrity]: https://code.claude.com/docs/en/setup#binary-integrity-and-code-signing
[skills]: https://code.claude.com/docs/en/skills
[skills-collide]: https://code.claude.com/docs/en/skills#resolve-skills-that-share-a-name
[cmds]: https://code.claude.com/docs/en/commands
[headless-bare]: https://code.claude.com/docs/en/headless#start-faster-with-bare-mode
[headless-retry]: https://code.claude.com/docs/en/headless#handle-api-retries
[errors-limit]: https://code.claude.com/docs/en/errors#youve-hit-your-session-limit
[net]: https://code.claude.com/docs/en/network-config#network-access-requirements
[legal]: https://code.claude.com/docs/en/legal-and-compliance
[team]: https://support.claude.com/en/articles/9266767-what-is-the-team-plan
[limits]: https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work
[credits]: https://support.claude.com/en/articles/12005970-manage-usage-credits-for-team-and-seat-based-enterprise-plans
[fly-cc]: https://fly.io/sprites/claude-code/
[fly-design]: https://fly.io/blog/design-and-implementation/
[fly-env]: https://docs.fly.io/sprites/working-with-sprites
[fly-maint]: https://docs.fly.io/sprites/sprite-maintenance
[fly-tasks]: https://docs.fly.io/sprites/keeping-sprites-running
[fly-checkpoints]: https://docs.fly.io/sprites/concepts/checkpoints
[fly-connectors]: https://docs.fly.io/sprites/concepts/connectors
[fly-net]: https://docs.fly.io/sprites/concepts/networking
[fly-cli]: https://docs.fly.io/sprites/cli/commands
[fly-create]: https://docs.fly.io/sprites/api/sprites/create-a-sprite
[copes]: https://flaviocopes.com/sprites/
[uv]: https://docs.astral.sh/uv/getting-started/installation/
[mp-implement]: https://github.com/mattpocock/skills/blob/abeeaf95660ba9e8b7c753eb38f441ca707a8823/skills/engineering/implement/SKILL.md
[mp-code-review]: https://github.com/mattpocock/skills/blob/abeeaf95660ba9e8b7c753eb38f441ca707a8823/skills/engineering/code-review/SKILL.md
[skills-cli]: https://github.com/vercel-labs/skills
[ns-readme]: ~/personal/projects/night-shift/README.md
[ns-cli]: ~/personal/projects/night-shift/src/night_shift/cli.py
[ns-config]: ~/personal/projects/night-shift/src/night_shift/config.py
[ns-doctor]: ~/personal/projects/night-shift/src/night_shift/doctor.py
[ns-tickets]: ~/personal/projects/night-shift/src/night_shift/tickets.py
[ns-contracts]: ~/personal/projects/night-shift/src/night_shift/contracts.toml
[ns-prompts]: ~/personal/projects/night-shift/src/night_shift/prompts/
[ns-pyproject]: ~/personal/projects/night-shift/pyproject.toml

- Claude Code docs: [authentication][auth-token], [setup][setup-version], [skills][skills-collide], [commands][cmds], [headless][headless-bare], [errors][errors-limit], [network][net], [legal][legal]
- Anthropic help center: [Team plan][team], [usage limits][limits], [usage credits][credits]
- Fly.io: [Claude Code on Sprites][fly-cc], [design post][fly-design], [working with Sprites][fly-env], [maintenance][fly-maint], [keeping Sprites running][fly-tasks], [checkpoints][fly-checkpoints], [connectors][fly-connectors], [networking][fly-net], [CLI][fly-cli], [create API][fly-create]
- Secondary: [Flavio Copes on Sprites][copes] (the only source on the preinstalled version)
- Source: night-shift @ `749ae7e` (local, no remote); [mattpocock/skills @ abeeaf9][mp-implement]; local `claude --help` / `claude setup-token --help` on 2.1.329; the state directory of an earlier night-shift run (ledger, `status.json`, stream logs)
