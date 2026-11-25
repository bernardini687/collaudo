#!/bin/sh
for p in $(pgrep -f 'date -u'); do [ "$p" != "$$" ] && kill "$p"; done
rm -f /tmp/tick /tmp/dl.log
nohup curl -s --limit-rate 50k -o /dev/null -w 'exit=%{exitcode} bytes=%{size_download}\n' --max-time 600 https://releases.ubuntu.com/24.04/ubuntu-24.04.3-live-server-amd64.iso > /tmp/dl.log 2>&1 &
nohup sh -c 'end=$(($(date +%s)+420)); while [ $(date +%s) -lt $end ]; do date -u +%H:%M:%S >> /tmp/tick; sleep 5; done' >/dev/null 2>&1 &
sleep 3; pgrep -a curl | cut -c1-50; cat /tmp/tick
