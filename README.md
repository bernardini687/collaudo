# Collaudo

> picture of the first section of a certificate

A framework for testing agentic workflows and starter templates head to head. Each workflow—template combination builds the same app from a given blueprint, on its own isolated machine. Once the work is done, a hidden test suite judges the running apps and _Mr. Collaudo_ inspects the code. He'll kindly send you an email with a link to the certificates at the end.

- A _collaudo_ is Italian for the formal acceptance test of a finished work 🔍
- An _impresa_ (contractor) is one workflow—template combination 🛠️
- A _cantiere_ (building site) is one run of it, from a clean start to its collaudo 🏗️
- A _gara_ (competition) starts a grid of imprese together, each repeated the same number of times 📊
- _Mr. Collaudo_ is the agent who oversees a gara overnight and signs a _certificato_ (certificate) for each cantiere 👷

commands

```
```

> a sentence or two about the kanban blueprint, how coupled it is to spec and tickets proposed by matt pocock's skills

> a short workflow definition yaml example

> a sentence or two about what we mean by "bundle"

> a short gara definition yaml example

> how to try it yourself and what to expect happening on fly.io
    > `bun link`
    > .scratch requirements

## Internal commands

Not listed by typing `collaudo` because they are not expected to be run by hand:

- `collaudo routine <gara>`: the routine that drives a gara, started by `launch` on the main Sprite
- `collaudo serve <gare-dir> <commit> [port]`: serves the public pages, started by `launch` on the main Sprite
- `collaudo build-runner <out-file>`: builds the worker's runner, which `launch` does while it builds the bundle
- `collaudo suite <base-url> [--token <token>] [--out <results.json>]`: the hidden suite, handed run after the app is built  each worker Sprite against a cantiere's app
