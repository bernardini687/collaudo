#!/bin/bash
cd /home/sprite/orch
sprite-env curl -X POST /v1/tasks -H 'Content-Type: application/json' -d '{"name":"orchestrator","expire":"5m"}' >/dev/null
( while :; do sleep 60; sprite-env curl -X PUT /v1/tasks/orchestrator -H 'Content-Type: application/json' -d '{"expire":"5m"}' >/dev/null; done ) &
HB=$!
node orchestrate.mjs > /home/sprite/orch/run.log 2>&1
echo "EXIT $?" >> /home/sprite/orch/run.log
kill $HB; sprite-env curl -X DELETE /v1/tasks/orchestrator >/dev/null
sprite-env services stop orchestrator
