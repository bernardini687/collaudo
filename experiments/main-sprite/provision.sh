#!/bin/bash
set -e
t0=$(date +%s.%N)
cd /home/sprite
git clone -q --depth 1 https://github.com/bernardini687/bun-backend-template.git work
cd work
bun install --frozen-lockfile 2>&1 | tail -1 || bun install 2>&1 | tail -1
echo "bun $(bun --version) node $(node --version) claude $(claude --version 2>/dev/null) git $(git --version | cut -d' ' -f3)"
echo "provision took $(echo "$(date +%s.%N) - $t0" | bc)s"
