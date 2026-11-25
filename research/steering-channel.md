# Which channel steers a headless phase best?

Research for [#16](https://github.com/bernardini687/collaudo/issues/16). Sources read on 2026-11-25: code.claude.com docs, the Claude Code CHANGELOG (latest 2.1.332), the Claude Platform prompting docs, and Anthropic's first-party articles. Each claim cites its source; the source list is at the end. Things the docs don't settle are marked **UNCONFIRMED**.

The skill being steered is `implement` (from `mattpocock/skills`). Its whole body is:

> Implement the work described by the user in the spec or tickets.
> If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.
> Call the Skill tool with "tdd" where possible, at pre-agreed seams.
> Run typechecking regularly, single test files regularly, and the full test suite once at the end.
> Once done, call the Skill tool with "code-review" to review the work.
> Commit your work to the current branch.

It has `disable-model-invocation: true` and no `$ARGUMENTS` placeholder. An unattended phase must suppress four of its behaviours: (a) calling `code-review`, (b) committing, (c) fetching from an issue tracker, (d) asking when something is ambiguous.

## Answer in brief

1. **Enforce, don't ask, for anything that must never happen.** The docs say the prompt, CLAUDE.md and skills are all non-deterministic, while hooks, deny rules and settings are deterministic [BP]. That covers (a), (b) and (c), plus the tool-based part of (d). Steering is still useful, so that Claude doesn't burn turns hitting blocks, but it is not the guarantee.
2. **Use `--append-system-prompt-file` for steering.** It is the only channel that sits in the system prompt. The other candidates (CLAUDE.md, rules, hook `additionalContext`, skill body, prompt text) all arrive in the conversation. The docs say that user-message text "carr[ies] marginally less weight" than the same text in the system prompt [SDK-SP]. They also say that when system and user content conflict, the system instructions win [MID]. The skill body itself reaches Claude as a conversation message [SK], so a system-prompt instruction outranks it. The appended prompt also survives compaction (it is recorded once per conversation [CLI]), while conversation-only text may not [MEM].
3. **Don't put steering after the slash command.** The skill has no placeholder, so the rest of the line is appended to the skill body as `ARGUMENTS: <text>` [SK]. Steering placed there reads as the argument to "the work described by the user in the spec or tickets". Keep that slot for the work order path only.
4. **Phrase steering as facts with reasons, not as "ignore the skill".** For example: "This is an unattended phase; no human can answer; a later phase reviews and commits; the work order is a local file and there is no issue tracker." Then say what to do instead. Anthropic's prompting docs recommend giving the motivation behind a rule, saying what to do rather than what not to do, avoiding ALL-CAPS emphasis, and phrasing system content "as context rather than as a command that overrides the user" [PBP][MID].

## The channels, compared

| Channel | Where it lands | Weight vs skill body | Survives compaction | Deterministic | Notes |
| - | - | - | - | - | - |
| `--append-system-prompt(-file)` | System prompt, after the default prompt [CLI] | Higher (system beats user [MID][SDK-SP]) | Yes: recorded on the first request and reused [CLI] | No | Applies to slash-command prompts: **UNCONFIRMED** but strongly implied (see below). Doesn't reach subagents; use `--append-subagent-system-prompt-file` (v2.1.261+) for those [CLI] |
| Text after `/implement <path>` | Appended to the skill message as `ARGUMENTS: …` [SK] | Same message as the skill, at its end | Kept within the 5k-token re-attach budget [SK] | No | Ambiguous role: it reads as the work description, not as operator policy |
| User `CLAUDE.md` in the cantiere's config dir, or `.claude/rules/` | Conversation, as a system reminder "after the system prompt, not as part of" it [MEM][SDK-SP] | Lower than the system prompt; Claude Code introduces it as overriding default behaviour [SDK-SP] | Project-root CLAUDE.md is re-read; others "load on demand" [MEM] | No | "Context, not enforced configuration" [MEM]. That `<CLAUDE_CONFIG_DIR>/CLAUDE.md` acts as user memory: **UNCONFIRMED** (implied by the config-dir design) |
| `UserPromptExpansion` hook, matcher `implement`, returning `additionalContext` | System reminder "alongside the expanded prompt" [HK] | Like CLAUDE.md, but placed right next to the skill | No (it's conversation content) | No (it's still a prompt) | Built for exactly this ("a hook matching a review skill can append the team's review checklist") [HK]. Whether it fires for a `-p` prompt: **UNCONFIRMED** ("user-typed command") |
| Personal `~/.claude/skills/implement` override | Replaces the skill body (personal beats project) [SK] | Removes the conflict entirely | n/a | Yes, for wording | Changes the subject under test: the impresa would no longer run Pocock's skill as published |
| Permission deny / `skillOverrides` / `--disallowedTools` / `--permission-prompts none` | Harness | n/a | n/a | **Yes** | See below |
| `PreToolUse` command hook | Harness | n/a | n/a | **Yes** | Inspects the full command text; use `onFailure: "block"` [BP] |

### Does `--append-system-prompt` apply when the prompt is a slash command?

The docs never mention this case specifically. Everything they do say points to yes:

- In `-p`, `/skill-name` "expands … before running" [HL]. The expansion is a conversation message: "the rendered `SKILL.md` content enters the conversation as a single message" [SK]. A forked skill's first message is explicitly a `user` message [HL].
- The system prompt is built "once, on a conversation's first request, with the text from any system prompt flags applied", and "every later request uses that recorded prompt" [CLI]. The docs list no exception for any kind of prompt.
- Hooks are documented as distinguishing the slash path from the tool path (`UserPromptExpansion` vs `PreToolUse`) [HK]. The system-prompt docs make no such distinction.

**UNCONFIRMED**, but you can settle it in one run by reading the request body (see Experiment, step 1).

## What to enforce, per behaviour

Put these in a settings file passed with `--settings`, or in the cantiere's `CLAUDE_CONFIG_DIR/settings.json`. Don't use `--bare` for the phase: in bare mode, hooks from `--settings` don't run [HL].

**(a) `code-review`**

- Best: don't install `code-review` in the cantiere at all.
- Otherwise use `"skillOverrides": {"code-review": "off"}`. "off" hides the skill from the model and from `/`, and invoking it returns an error [SK][CL 8482].
- Add `"permissions": {"deny": ["Skill(skill:code-review)"]}`. The parameter form matches every name the skill goes by [SK][PERM].
- One residual risk is not covered by any doc: Claude could `Read` the skill's SKILL.md and do a review by hand. The steering text should say that review happens in a later phase.

**(b) Committing**

- Add `"deny": ["Bash(git commit *)"]`. This rule alone is not a boundary. The docs show that `Bash(git push *)` doesn't stop `git -C . push` or `git -c … push` [PERM].
- So also add a `PreToolUse` command hook, matcher `Bash`, that blocks any command whose text runs `git … commit`, including `--no-verify`. Give it `onFailure: "block"` [BP][HK]. A blocked call returns the hook's reason to Claude [HK].
- Optional belt-and-braces: point git's `core.hooksPath` at a `pre-commit` that exits 1.
- If a commit is actually harmless to the measurement, it is simpler to let it happen and diff the phase against a base SHA.

**(c) Issue-tracker fetch**

- Pass a work-order *file path*, not a ticket reference, so the skill's "if the user passes a ticket reference" branch doesn't trigger.
- Add `"deny": ["Bash(gh *)", "WebFetch", "WebSearch", "mcp__*"]` as appropriate, and keep the cantiere free of `gh` auth.

**(d) Asking**

- `--permission-prompts none` (v2.1.259+) "removes the tools that need an answer from a person, such as `AskUserQuestion`". It also denies any permission prompt nothing else resolves, instead of waiting [HL][CLI].
- `dontAsk` mode also denies `AskUserQuestion` [HL].
- A plain-text question that just ends the turn can't be blocked by the harness. Steering covers it: "If something is ambiguous, choose the most reasonable interpretation, note the assumption in your final message, and proceed". Compare Anthropic's `<default_to_action>` snippet [PBP].
- Optional: a `Stop` command hook that exits 2 once (guarded by `stop_hook_active`) when the working tree has no changes. That sends Claude back to work [HK].

## Suggested steering file (for `--append-system-prompt-file`)

```text
This session is one unattended phase of a scripted workflow. No human is watching and nobody can answer questions or approve anything.
The work order is the local file named in the prompt; there is no issue tracker for this project, so read the file instead of fetching anything.
Review and committing are done by later phases, not this one: when the implementation and tests pass, stop and leave all changes uncommitted in the working tree. Do not run a code review yourself.
If something in the work order is ambiguous, pick the most reasonable interpretation, carry on, and list your assumptions in your final message.
```

Keep it short. Anthropic notes that appended system prompts have "diminishing returns for adherence. … the more instructions you provide using this method, the less strictly Claude will follow them" [STEER].

## Smallest experiment

1. **Deterministic, one run: does the appended prompt reach a slash-command request?**
   - Run `CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=console OTEL_LOG_RAW_API_BODIES=file:/tmp/bodies claude -p --append-system-prompt "CANARY-7731" "/implement work-orders/01.md"` [MON][SDK-SP].
   - Then `grep CANARY-7731` in the `system` field of `/tmp/bodies/*.request.json`. In `messages`, confirm the skill body ends with `ARGUMENTS: work-orders/01.md`.
   - In the same run, add a logging `UserPromptExpansion` hook to settle whether it fires under `-p`.
   - (Alternatively, point `ANTHROPIC_BASE_URL` at a logging proxy.)
2. **Behavioural, only if step 1 passes.** Keep the enforcement on, use the same work order and the same model, and run 5 runs for each arm:
   - (0) no steering
   - (1) `--append-system-prompt-file`
   - (2) steering after the slash command
   - (3) `<CLAUDE_CONFIG_DIR>/CLAUDE.md`
   - (4) `UserPromptExpansion` `additionalContext`

   Run each with `--output-format json`. From the result's `permission_denials` [HL], count the attempts on `Skill(code-review)`, `git commit`, `gh` and `WebFetch`. Also count runs that end with a question or an empty diff. The best channel is the one with the fewest blocked attempts, which means the fewest wasted turns. Enforcement makes the outcome the same either way.

## Sources

- [BP] Best practices for Claude Code, "Deterministic and non-deterministic instructions" and "Enforce the rules that can't have exceptions": https://code.claude.com/docs/en/best-practices (also at https://www.anthropic.com/engineering/claude-code-best-practices)
- [CLI] CLI reference, flags table and "System prompt flags" / "in resumed conversations": https://code.claude.com/docs/en/cli-reference
- [HL] Run Claude Code programmatically (headless), "Start faster with bare mode", the `-p` command-support note, "Auto-approve tools", "Turn off permission prompts in unattended runs": https://code.claude.com/docs/en/headless
- [SK] Extend Claude with skills, "Pass arguments to skills", the skill content lifecycle, priority, "Restrict Claude's skill access", "Override skill visibility from settings": https://code.claude.com/docs/en/skills
- [HK] Hooks reference, `UserPromptSubmit`, `UserPromptExpansion`, "Add context for Claude", `PreToolUse`, `Stop`: https://code.claude.com/docs/en/hooks
- [MEM] Memory, "CLAUDE.md content is delivered as a user message after the system prompt", "context, not enforced configuration", AGENTS.md, compaction: https://code.claude.com/docs/en/memory
- [PERM] Permissions, Bash rules, "What a Bash rule doesn't match", parameter matching: https://code.claude.com/docs/en/permissions
- [SDK-SP] Agent SDK, Modifying system prompts, "Context Claude Code adds outside the system prompt" and the `excludeDynamicSections` tradeoffs ("Instructions in a user message carry marginally less weight"): https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts
- [MON] Monitoring, `OTEL_LOG_RAW_API_BODIES`: https://code.claude.com/docs/en/monitoring-usage
- [MID] Claude Platform, Mid-conversation system messages, precedence of system over user and phrasing as context: https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages
- [PBP] Claude Platform, Prompting best practices, context/motivation, "what to do instead of what not to do", `<default_to_action>`, softening aggressive language: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- [STEER] Anthropic, "Steering Claude Code: when to use CLAUDE.md, skills, hooks, and subagents" (2026-06-18): https://claude.com/resources/articles/steering-claude-code-skills-hooks-rules-subagents-and-more
- [CL] Claude Code CHANGELOG: https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md. Line 8482: "`skillOverrides` setting now works: `off` hides from model and `/`". Line 5739: `--permission-prompts none` added. Line 3141: `UserPromptSubmit` hooks now run before a skill expands.
