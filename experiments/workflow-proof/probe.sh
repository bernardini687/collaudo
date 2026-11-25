#!/bin/bash
# Probe: headless auth with an empty CLAUDE_CONFIG_DIR, and list what the session exposes.
set -u
export CLAUDE_CODE_OAUTH_TOKEN="$(cat /home/sprite/.claude-token)"
export CLAUDE_CONFIG_DIR=/home/sprite/probe-config
rm -rf "$CLAUDE_CONFIG_DIR" /home/sprite/probe-repo; mkdir -p "$CLAUDE_CONFIG_DIR" /home/sprite/probe-repo
cd /home/sprite/probe-repo && git init -q
claude -p "Reply with the single word: ok" --output-format stream-json --verbose --max-turns 1 \
  > /home/sprite/probe.jsonl 2> /home/sprite/probe.err
echo "exit $?"
jq -c 'select(.type=="system" and .subtype=="init") | {claude_code_version, model, apiKeySource, tools, skills, slash_commands, plugins, mcp_servers}' /home/sprite/probe.jsonl
jq -c 'select(.type=="result") | {subtype, is_error, num_turns, duration_ms, total_cost_usd, usage, result}' /home/sprite/probe.jsonl
head -c 600 /home/sprite/probe.err
ls -la "$CLAUDE_CONFIG_DIR"
