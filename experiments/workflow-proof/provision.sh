#!/bin/bash
# Fresh cantiere workdir: clone the template and install its dependencies.
set -e
t0=$(date +%s%N)
rm -rf /home/sprite/work && git clone -q --depth 1 https://github.com/bernardini687/bun-backend-template.git /home/sprite/work
cd /home/sprite/work && (bun install --frozen-lockfile 2>&1 || bun install 2>&1) | tail -1
echo "provision took $(( ($(date +%s%N) - t0) / 1000000 )) ms"
