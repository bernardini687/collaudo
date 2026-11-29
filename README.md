# Collaudo

![The first section of a certificate: the impresa, its toolchain, the work orders carried out and Mr. Collaudo's stamp](docs/images/certificato.png)

A framework for testing **agentic workflows** and **starter templates** head to head. Each workflow/template combination builds the same app from a given **blueprint**, on its own isolated machine. Once the work is done, a **hidden test** suite judges the running apps and **Mr. Collaudo** inspects their code. He'll go as far as sending you an email with a link to the results at the end.

- 🔍 _Collaudo_ is an Italian term for the formal acceptance test of a finished work
- 🛠️ An _impresa_ (contractor) is one workflow/template combination
- 🏗️ A _cantiere_ (building site) is the work carried out by an impresa
- 📊 A _gara_ (competition) starts a grid of imprese together, each repeated a given number of times
- 👷 _Mr. Collaudo_ is the agent who oversees a gara overnight and signs a certificate for each cantiere

```
Usage:
  collaudo validate <workflow.yaml>
  collaudo render <workflow.yaml>
  collaudo launch <gara.yaml> [--claude-token-file f] [--sprites-token-file f] [--recipient-file f]
  collaudo status <gara-name> [--sprites-token-file f]
  collaudo teardown <gara-name>|--all [--force] [--sprites-token-file f]
```

## The blueprint

Every impresa builds the same app: a small browser-based kanban board described in [`blueprints/kanban`](blueprints/kanban). Its [spec](blueprints/kanban/spec.md) lists the user stories and fixes the contract the hidden suite judges against. Six [work orders](blueprints/kanban/work-orders) carry the work. A gara names the blueprint by git tag (`kanban@kanban-v2`).

Spec and work orders follow the shape of the `/to-spec` and `/to-tickets` skills from [Matt Pocock's skills](https://github.com/mattpocock/skills). Both example workflows hand each work order to his `/implement` skill.

## Workflows

A workflow is a YAML in [`workflows/`](workflows) that configures the **harness** and the **skills** it needs, along with the **phases** each work order goes through. Every phase is a fresh, unattended session with its own **prompt**, **model** and **timeout**. A trimmed take on [`implement-simplify-review.yaml`](workflows/implement-simplify-review.yaml):

```yaml
name: implement-simplify-review
harness: claude-code

skills:
  implement:
    fetched: # pinned to a commit and checked against its hash
      source: mattpocock/skills
      commit: d65391149dbb5fe76478e76fa8d5122b2aa5a70e
      path: skills/engineering/implement
    hash: 72f446ef5b35d3df73c21b574ba2ae50ab3d02fc5d4da44b80f27ce13e7dc18d
  code-review:
    fetched:
      source: mattpocock/skills
      commit: d65391149dbb5fe76478e76fa8d5122b2aa5a70e
      path: skills/engineering/code-review
    hash: cd5bdf2afe1680d10150ae58abacbc32e7a11d034be76c7ef6fad58546ce85e3
  simplify: built-in # ships with the harness

phases:
  - name: implement
    prompt: /implement {work_order}
    model: claude-sonnet-5-5
    effort: medium
    timeout: 30m
    steering: | # appended to the session, to bend what a skill would do
      The code-review skill is unavailable in this phase. A later phase reviews your work.
    guards: # enforced by the harness, whatever the agent decides
      unavailable_skills:
        - code-review
  - name: simplify
    prompt: simplify changes since {work_order_base}
    model: claude-sonnet-5-5
    effort: high
    timeout: 20m
    steering: ""
    guards: {}
  - name: review
    prompt: /code-review {work_order_base}
    model: claude-opus-5-5
    effort: medium
    timeout: 30m
    steering: ""
    guards: {}
```

`collaudo validate` checks a workflow file, and `collaudo render` prints what each phase receives.

## Bundles

A **bundle** is everything a workflow's session is given: skills (fetched, then checked against their pinned hashes), the harness settings, and each phase's settings. Collaudo's base layer in [`base/`](base) is merged under every workflow, so every impresa works within the same **guard rails** that the base defines. `launch` builds a fresh bundle for each workflow and ships it to every worker that needs it.

## Gare

A gara is another YAML in [`gare/`](gare): one **blueprint**, a set of **templates**, a set of **workflows**, and how many times each combination runs (**repetitions**). This is [`hacksgiving.yaml`](gare/hacksgiving.yaml):

```yaml
name: hacksgiving # <gara-name>
blueprint: kanban@kanban-v2
templates:
  - name: bun-backend
    scaffold: "bun create bernardini687/bun-backend-template ."
  - name: bare
    scaffold: ""
workflows:
  - workflows/implement.yaml
  - workflows/implement-simplify-review.yaml
repetitions: 1
work_orders: all
foreword: |
  example foreword
notes: |
  example notes
```

Two templates by two workflows, once each: **four cantieri**. A template is any command that scaffolds a repo into the current folder, and an empty one is for an empty repo. `work_orders` can be `all` or an integer, to **run just a subset** of them. The **foreword** and **notes** end up on the gara's website.

## Try it yourself

Collaudo runs on [Sprites](https://fly.io/sprites/), Fly.io's sandboxed machines, and for now supports building with Claude Code.

1. `bun install`, then `bun link` to put `collaudo` on your PATH
2. Put three secrets in the git-ignored `.scratch/`, or point `launch`'s flags elsewhere:
   - `claude-token`: a Claude Code token, minted from `claude setup-token`
   - `sprites-token`: a Sprites token, minted from `fly.io/dashboard/<org>/sprites/tokens`
   - `recipient`: the email address for Mr. Collaudo to send the email to
3. Configure the AgentMail connector with an API key from the [service](https://www.agentmail.to/) (`fly.io/dashboard/<org>/sprites/connectors`)
4. Run `collaudo launch gare/hacksgiving.yaml`

![collaudo launch going through each step, from checking out the blueprint to starting the pages and the routine, each with how long it took](docs/images/launch.gif)

What happens on Fly.io:

- `launch` builds everything on your laptop first, then ships one snapshot of Collaudo and the secrets to a `collaudo-main` Sprite (creating it if missing), serves the website and starts the **routine** there. **Nothing runs on your laptop from now on**
- The routine gives each cantiere its own **worker Sprite**, scaffolds the template, adds the blueprint and commits the baseline
- Work orders go round-robin over every cantiere, one phase at a time, paced to the subscription's five-hour usage windows
- Once the work is done, Mr. Collaudo judges each cantiere and signs its certificate, then emails you a link to the gara's website served by `collaudo-main`
- `collaudo status <gara-name>` shows how a gara is doing. Workers stay until `collaudo teardown <gara-name>`, which backs up the gara to `.scratch/gare/` first

## Internal commands

Not listed by typing `collaudo`, because `launch` runs or starts each of them itself:

- `collaudo build <workflow.yaml> <out-dir>`: writes a workflow's bundle to a folder, for inspecting it before a gara; `launch` builds every bundle itself
- `collaudo routine <gara>`: the routine that drives a gara, started by `launch` on the main Sprite
- `collaudo serve <gare-dir> <commit> [port]`: serves the website, started by `launch` on the main Sprite
- `collaudo build-runner <out-file>`: bundles the **runner**, the script that a worker Sprite uses to tackle a work order through its workflow phases; `launch` builds it into the snapshot it ships
- `collaudo suite <base-url> [--token <token>] [--out <results.json>]`: copies the hidden suite onto a cantiere's worker Sprite only after the work has ended, runs it against the app on localhost, then deletes it
