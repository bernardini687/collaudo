#!/bin/bash
END=$(( $(date +%s) + 420 ))
while [ "$(date +%s)" -lt "$END" ]; do date -u +%H:%M:%S >> /home/sprite/tick.log; sleep 5; done
echo "$(date -u +%H:%M:%S) work done" >> /home/sprite/tick.log
sleep 120; echo "$(date -u +%H:%M:%S) after-work step" >> /home/sprite/tick.log
