#!/bin/zsh
end=$(( $(date +%s) + 2700 ))
while (( $(date +%s) < end )); do
  line="$(date -u +%H:%M:%S)"
  for n in collaudo-probe-2 collaudo-probe-3 collaudo-probe-4; do
    line+=" ${n#collaudo-}=$(sprite api /v1/sprites/$n -- -sS 2>/dev/null | jq -r .status)"
  done
  echo "$line" >> /tmp/collaudo-exp/status.log
  sleep 30
done
