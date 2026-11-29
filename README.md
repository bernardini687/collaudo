# Collaudo

> picture of the first section of a certificate

A framework for testing agentic workflows and starter templates head to head. Each workflow—template combination builds the same app from a given blueprint, on its own isolated machine. Once the work is done, a hidden test suite judges the running apps and _Mr. Collaudo_ inspects the code. He'll kindly send you an email with a link to the certificates at the end.

- A _collaudo_ is Italian for the formal acceptance test of a finished work 🔍
- An _impresa_ (contractor) is one workflow—template combination 🛠️
- A _cantiere_ (building site) is one run of it, from a clean start to its collaudo 🏗️
- A _gara_ (competition) starts a grid of imprese together, each repeated the same number of times 📊
- _Mr. Collaudo_ is the agent who oversees a gara overnight and signs a _certificato_ (certificate) for each cantiere 👷

```
Usage:
  collaudo validate <workflow.yaml>
  collaudo render <workflow.yaml>
  collaudo launch <gara.yaml> [--claude-token-file f] [--sprites-token-file f] [--recipient-file f]
  collaudo status <gara> [--sprites-token-file f]
  collaudo teardown <gara>|--all [--force] [--sprites-token-file f]
```

> a sentence or two about the kanban blueprint, how coupled it is to spec and tickets proposed by matt pocock's skills

> a short workflow definition yaml example

> a sentence or two about what we mean by "bundle"

> a short gara definition yaml example

> how to try it yourself and what to expect happening on fly.io
  > - `bun link`
  > - .scratch requirements

## Internal commands

Not listed by typing `collaudo`, because `launch` runs or starts each of them itself:

- `collaudo build <workflow.yaml> <out-dir>`: writes a workflow's bundle to a folder, for inspecting it before a gara; `launch` builds every bundle itself
- `collaudo routine <gara>`: the routine that drives a gara, started by `launch` on the main Sprite
- `collaudo serve <gare-dir> <commit> [port]`: serves the public pages, started by `launch` on the main Sprite
- `collaudo build-runner <out-file>`: bundles the runner, the script that a worker Sprite uses to tackle a work order through its workflow phases; `launch` builds it into the snapshot it ships
- `collaudo suite <base-url> [--token <token>] [--out <results.json>]`: copies the hidden suite onto a cantiere's worker Sprite only after the work has ended, runs it against the app on localhost, then deletes it
