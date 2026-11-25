#!/bin/bash
sprite-env curl -X POST /v1/tasks -H 'Content-Type: application/json' -d '{"name":"t","expire":"5m"}' >/dev/null
nohup bash -c 'for i in 1 2 3 4 5 6 7; do sleep 60; sprite-env curl -X PUT /v1/tasks/t -H "Content-Type: application/json" -d "{\"expire\":\"5m\"}" >/dev/null; done' >/dev/null 2>&1 &
nohup bash -c 'END=$(( $(date +%s) + 420 )); while [ "$(date +%s)" -lt "$END" ]; do date -u +%H:%M:%S >> /home/sprite/tick.log; sleep 5; done; echo "$(date -u +%H:%M:%S) work done" >> /home/sprite/tick.log; sleep 120; echo "$(date -u +%H:%M:%S) after-work step" >> /home/sprite/tick.log' >/dev/null 2>&1 &
echo started
