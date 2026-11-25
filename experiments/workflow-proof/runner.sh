#!/bin/bash
# Rough Collaudo runner for one cantiere. Usage: runner.sh <bundle.tgz> <repo-dir> <work-orders-dir> <out-dir>
# Installs the bundle offline into an empty CLAUDE_CONFIG_DIR, loops work orders then phases,
# commits after every phase, and records versions, turns and tokens per phase.
set -u
BUNDLE=$1 REPO=$2 WO_DIR=$3 OUT=$4
B=$OUT/bundle CFG=$OUT/claude-config
rm -rf "$OUT"; mkdir -p "$B" "$CFG" "$OUT/runs"
t_install=$(date +%s%N)
tar xzf "$BUNDLE" -C "$B" && cp -a "$B/config/." "$CFG/"
echo "install took $(( ($(date +%s%N) - t_install) / 1000000 )) ms, bundle sha256 $(sha256sum "$BUNDLE" | cut -c1-16)…"
export CLAUDE_CONFIG_DIR=$CFG
export CLAUDE_CODE_OAUTH_TOKEN="$(cat /home/sprite/.claude-token)"
${EXTRA_ENV:+export $EXTRA_ENV}

# Hold the Sprite awake while working (a Task, renewed every 60 s; see the main-Sprite proof).
sprite-env curl -X POST /v1/tasks -H 'Content-Type: application/json' -d '{"name":"cantiere","expire":"5m"}' >/dev/null 2>&1
( while :; do sleep 60; sprite-env curl -X PUT /v1/tasks/cantiere -H 'Content-Type: application/json' -d '{"expire":"5m"}' >/dev/null 2>&1; done ) &
HB=$!
trap 'kill $HB 2>/dev/null' EXIT

jq -n --arg bun "$(bun --version)" --arg node "$(node --version)" --arg git "$(git --version | cut -d" " -f3)" \
  '{toolchain:{bun:$bun,node:$node,git:$git}}' > "$OUT/cantiere.json"

cd "$REPO"
for wo in $(ls "$WO_DIR"/*.md | sort); do
  w=$(basename "$wo" .md)
  for p in $(jq -r '.phases[].name' "$B/manifest.json"); do
    read -r skill model effort timeout < <(jq -r --arg p "$p" '.phases[] | select(.name==$p) | "\(.skill) \(.model) \(.effort) \(.timeout)"' "$B/manifest.json")
    base=$(git rev-parse HEAD); ver=$(claude --version | cut -d" " -f1); t0=$(date +%s)
    timeout --kill-after=30s "$timeout" claude -p "/$skill $wo" \
      --output-format stream-json --verbose --model "$model" --effort "$effort" \
      --append-system-prompt-file "$B/phases/$p/steering.md" --settings "$B/phases/$p/settings.json" \
      --permission-mode bypassPermissions --permission-prompts none ${EXTRA_ARGS:-} \
      > "$OUT/runs/$w.$p.jsonl" 2> "$OUT/runs/$w.$p.err"
    code=$?; secs=$(( $(date +%s) - t0 ))
    git add -A && git -c user.name=collaudo -c user.email=runner@collaudo.invalid commit -q --allow-empty --no-verify -m "collaudo: $w / $p (exit $code)"
    jq -c --arg w "$w" --arg p "$p" --arg ver "$ver" --argjson code $code --argjson secs $secs --arg base "$base" --arg head "$(git rev-parse HEAD)" \
      --arg diff "$(git diff --shortstat "$base" HEAD)" --argjson listed "$(jq '.skills|keys' "$B/manifest.json")" -s '
      (map(select(.type=="system" and .subtype=="init"))[0]) as $i | map(select(.type=="result")) as $rs | ($rs|last) as $r |
      [ .[] | select(.type=="rate_limit_event") | .rate_limit_info.unifiedWindows.five_hour.utilization ] as $u |
      {work_order:$w, phase:$p, harness_version:$ver, exit:$code, wall_s:$secs, diff:$diff, base:$base, head:$head,
       model:$i.model, unexpected_skills:(($i.skills // []) - $listed),
       result:$r.subtype, results:($rs|length), num_turns:($rs|map(.num_turns)|add), cost_usd:$r.total_cost_usd,
       tokens:($r.modelUsage // {} | map_values({inputTokens,outputTokens,cacheReadInputTokens,cacheCreationInputTokens})),
       five_hour_utilization:{first:$u[0], last:$u[-1]},
       permission_denials:[$rs[].permission_denials[]? | {tool:.tool_name, input:(.tool_input|tostring|.[0:120])}],
       final:($r.result // "" | .[0:600])}' "$OUT/runs/$w.$p.jsonl" | tee -a "$OUT/phases.jsonl"
  done
done
echo done > "$OUT/DONE"
