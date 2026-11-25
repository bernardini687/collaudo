# Workflow proof (throwaway)

Scripts behind the resolution of [Prove a workflow runs one work order on a Sprite](https://github.com/bernardini687/collaudo/issues/6). Results live in that ticket's resolution comment. This branch is never merged.

| File | What it is |
|---|---|
| `workflow.yaml` | Workflow A, "implement": four fetched skills pinned by commit and content hash, one `implement` phase with its steering. |
| `workflow-guarded.yaml` | Same, with `code-review` guarded off: the shape of workflow B's first phase. Used for the guard test. |
| `base/steering.md`, `base/guard-bash.sh` | Collaudo's base layer: the steering every phase gets, and the `PreToolUse` hook that refuses commits, pushes and `gh`, however they're spelled. |
| `build.ts` | `bun build.ts workflow.yaml` builds a bundle in `dist/<name>/` and a `.tgz`. It fetches skills from codeload at the pinned commit, checks hashes, writes the base settings (guards, hidden built-ins, auto memory off), per-phase steering and settings, and a manifest. Runs off the cantiere. |
| `provision.sh` | Fresh cantiere workdir: clone `bun-backend-template`, `bun install`. |
| `runner.sh` | `runner.sh <bundle.tgz> <repo> <work-orders-dir> <out>`. Installs the bundle offline into an empty `CLAUDE_CONFIG_DIR`, holds a Task heartbeat, loops work orders then phases, commits after every phase, and writes one summary line per phase to `<out>/phases.jsonl`. |
| `canary.sh` | Steering canary (raw API bodies, `UserPromptExpansion` hook) and the guard test. |
| `probe.sh` | First contact: headless auth with an empty config dir, and what the session exposes. |
| `fixture/work-orders/` | Throwaway work orders. |

Gotchas:
- A `-p` session doesn't end when the first `result` arrives. If sub-agents run in the background (Matt's `code-review` starts two), the process keeps going and emits more `result` events (`result_index` 0..n). Summarise the **last** one, sum `num_turns` over all of them, and read tokens from the last result's `modelUsage`, which includes sub-agents. `usage` covers the main thread only.
- The init message's `skills` field omits some model-invocable built-ins (`init`, `security-review`, `keybindings-help`). The request body's skill listing is the ground truth.
- Hash algorithm: sha256 over sorted relative paths and file bytes, NUL-separated. It isn't `skills-lock.json`'s `computedHash`, which couldn't be reproduced.
- Build the tarball on macOS with `COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata`, or GNU tar on the Sprite warns about every file.
- No `bc` on the Sprite image.
- Don't `pgrep -f` a pattern that also appears in your own `bash -c` line.
