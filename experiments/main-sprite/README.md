# Main-Sprite experiments (throwaway)

Scripts behind the resolution of [Prove a main Sprite can carry a cantiere overnight](https://github.com/bernardini687/collaudo/issues/5). Results live in that ticket's resolution comment. This branch is never merged.

| Script | What it proved |
|---|---|
| `orchestrate.mjs` + `run-orch.sh` | Main Sprite, running as a Service under a Task, uses `@fly/sprites` 0.2.5 to create a worker, exec, write a file, run a Service with `httpPort`, fetch its URL with a bearer token, wake it from warm via URL, checkpoint, and delete it. Token is read from `/home/sprite/.sprites-token`. |
| `run-cantiere.sh` | Cantiere shape: Service + Task with a 60 s heartbeat. Ran 40 min with no tick gaps. |
| `svc-only.sh` | Control: a Service without a Task freezes in ~50 s. |
| `task-only.sh` | Control: a Task (no Service) keeps bare background loops running. |
| `outbound.sh` | Control: an active outbound download doesn't keep a Sprite awake (froze in 16 s). |
| `provision.sh` | Scripted cantiere provisioning (clone template + `bun install`): 2–3 s. |
| `poll.zsh` | Polls Sprite status from outside via the API, without waking it. |

Gotchas: `sprite-env services create --args` splits on commas. `bash -l` adds `.bashrc` `bind` warnings to stderr, so use `bash -c`. A Sprite object from the SDK embeds the client token, so never log it whole. Don't `pkill -f` a pattern that also appears in your own `sh -c` line.
