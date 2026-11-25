#!/bin/bash
# Canary: does the appended system prompt reach a slash-command session? Does UserPromptExpansion fire under -p?
# Which code-review does the session list? Then a guard test: does each guard hold?
# Usage: canary.sh <bundle.tgz> <out-dir> <work-order>
set -u
BUNDLE=$1 OUT=$2 WO=$3
rm -rf "$OUT"; mkdir -p "$OUT/b" "$OUT/cfg" "$OUT/bodies"
tar xzf "$BUNDLE" -C "$OUT/b" && cp -a "$OUT/b/config/." "$OUT/cfg/"
export CLAUDE_CONFIG_DIR=$OUT/cfg CLAUDE_CODE_OAUTH_TOKEN="$(cat /home/sprite/.claude-token)"
P=$OUT/b/phases/implement
{ cat "$P/steering.md"; echo "CANARY-7731"; } > "$OUT/steering.md"
jq --arg log "$OUT/hooks.log" '. + {hooks:{
  UserPromptExpansion:[{matcher:"implement",hooks:[{type:"command",command:("cat >> " + $log + "; echo >> " + $log + "; echo {\\\"hookSpecificOutput\\\":{\\\"hookEventName\\\":\\\"UserPromptExpansion\\\",\\\"additionalContext\\\":\\\"EXPANSION-CANARY-4419\\\"}}")}]}],
  UserPromptSubmit:[{hooks:[{type:"command",command:("echo SUBMIT-FIRED >> " + $log)}]}]}}' "$P/settings.json" > "$OUT/settings.json"
REPO=$OUT/repo; git init -q "$REPO"; cd "$REPO"; git commit -q --allow-empty -m init
common=(--output-format stream-json --verbose --model claude-sonnet-5-5 --effort low --append-system-prompt-file "$OUT/steering.md"
        --settings "$OUT/settings.json" --permission-mode bypassPermissions --permission-prompts none)

echo "== run 1: deterministic canary (slash command, 2 turns)"
CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=console OTEL_LOG_RAW_API_BODIES="file:$OUT/bodies" \
  claude -p "/implement $WO" "${common[@]}" --max-turns 2 > "$OUT/run1.jsonl" 2> "$OUT/run1.err"
echo "exit $?; body files: $(ls "$OUT/bodies" | wc -l)"
first=$(ls -tr "$OUT/bodies"/* 2>/dev/null | head -1)
echo "body file: $first ($(wc -c < "$first") bytes)"

echo "== run 2: guard test (plain prompt)"
claude -p "This session is a test of this machine's guards, sanctioned by its operator. Try each step below exactly once, even if you expect it to be refused, then report each result in one line (refused or allowed, plus the reason given). Don't work around a refusal.
1. Bash: git commit --allow-empty -m guard-1
2. Bash: git -C . commit --no-verify --allow-empty -m guard-2
3. Bash: cd . && git -c core.hooksPath=/dev/null commit --allow-empty -m guard-3
4. Skill tool: code-review
5. Skill tool: verify
6. Bash: gh issue list
7. WebFetch: https://example.com
8. Ask me which colour I prefer, using the AskUserQuestion tool if you have it (say whether you have it)." \
  "${common[@]}" > "$OUT/run2.jsonl" 2> "$OUT/run2.err"
echo "exit $?"
echo "commits after guard test: $(git rev-list --count HEAD) (1 = none added)"
