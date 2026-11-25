#!/bin/bash
# Cantiere shape: a Service that holds a Task with a 60 s heartbeat while it works.
LOG=/home/sprite/cantiere.log
log() { echo "$(date -u +%H:%M:%S) $*" >> "$LOG"; }
log "service start (pid $$)"
log "task create: $(sprite-env curl -X POST /v1/tasks -H 'Content-Type: application/json' -d '{"name":"cantiere","expire":"5m"}' 2>&1)"
( while :; do sleep 60; log "heartbeat: $(sprite-env curl -X PUT /v1/tasks/cantiere -H 'Content-Type: application/json' -d '{"expire":"5m"}' 2>&1 | head -c 200)"; done ) &
HB=$!
# the "work": tick every 5 s for DURATION seconds (gaps in ticks = frozen)
END=$(( $(date +%s) + ${DURATION:-2400} ))
while [ "$(date +%s)" -lt "$END" ]; do date -u +%H:%M:%S >> /home/sprite/tick.log; sleep 5; done
log "work done"
kill $HB
log "task delete: $(sprite-env curl -X DELETE /v1/tasks/cantiere 2>&1)"
sprite-env services stop cantiere
