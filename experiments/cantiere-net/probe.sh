#!/bin/bash
# Probe outbound reachability of a list of hosts; prints host, DNS result, HTTP code.
hosts="api.anthropic.com registry.npmjs.org github.com codeload.github.com raw.githubusercontent.com api.github.com objects.githubusercontent.com cdn.jsdelivr.net api.sprites.dev statsig.anthropic.com claude.ai platform.claude.com downloads.claude.ai storage.googleapis.com pypi.org files.pythonhosted.org registry-1.docker.io bun.sh api.openai.com example.com api.agentmail.to"
for h in $hosts; do
  dns=$(getent hosts $h >/dev/null 2>&1 && echo ok || echo REFUSED)
  code=$(curl -sS -o /dev/null -m 6 -w '%{http_code}' https://$h/ 2>&1 | tail -1 | cut -c1-60)
  printf '%-32s dns=%-8s %s\n' "$h" "$dns" "$code"
done
printf '%-32s %s\n' "raw IP 1.1.1.1" "$(curl -sS -o /dev/null -m 6 -w '%{http_code}' https://1.1.1.1/ 2>&1 | tail -1 | cut -c1-60)"
