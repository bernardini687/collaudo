#!/bin/bash
# Base guard (PreToolUse, Bash): refuse commits, pushes and the GitHub CLI however they are spelled.
cmd=$(jq -r '.tool_input.command // ""')
deny() { jq -nc --arg r "$1" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'; exit 0; }
if grep -Eq '(^|[^[:alnum:]_-])git([[:space:]]+(-[Cc][[:space:]]+[^[:space:]]+|--?[[:alnum:]-]+(=[^[:space:]]+)?))*[[:space:]]+(commit|push)([[:space:]]|$)' <<<"$cmd"; then
  deny "Commits and pushes are made by the Collaudo runner after this session. Leave your changes in the working tree."
fi
if grep -Eq '(^|[;&|[:space:]({`])gh([[:space:]]|$)' <<<"$cmd"; then
  deny "There is no GitHub access here. The work order is a local file."
fi
exit 0
