# Collaudo

An empirical benchmark of whether starter templates and agent workflows change the quality of what a coding agent builds. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary.

## Commands

- `bun src/index.ts`: runs the `collaudo` CLI
- `collaudo validate|render <workflow.yaml>`: checks a workflow file, or prints what each phase receives
- `collaudo build <workflow.yaml> <out-dir>`: builds the bundle. The base layer lives in [`base/`](base) and is merged under every phase. The workflows are in [`workflows/`](workflows)
- `collaudo launch <gara.yaml>`: hands a gara to Mr. Collaudo on the main Sprite and returns. It refuses a dirty tree, builds every workflow, puts back any backed-up gara the main Sprite lacks, ships one snapshot and the secrets, makes the main Sprite's pages public, and starts the routine, clearing any finished gara's routine Service. The secrets are read from `.scratch/claude-token`, `.scratch/sprites-token` and `.scratch/recipient` unless a flag says otherwise
- `collaudo status <gara>`: prints the gara's state from the main Sprite: each cantiere's work orders, phases and outcomes, and what the routine is waiting for
- `collaudo teardown <gara>`: destroys the gara's workers, marks its apps torn down, and adds every gara to the backup in `.scratch/gare/`. It never runs by itself, and never touches the main Sprite or the rest of the archive
- `collaudo teardown --all`: marks every gara torn down, backs them all up to `.scratch/gare/`, then destroys every `collaudo-` Sprite, the main one included. A failed backup destroys nothing
- `bun run check`: format checks, lints, type checks, scans for unused code, tests. CI does it
- `bun run test:e2e`: the `*.e2e.ts` tests, which drive a real browser through Playwright (`bunx playwright install chromium` first). Only CI runs them routinely
- `bun run fix`: lets the agent save some tokens

## Tooling

Agents write most of the code, so the checks are strict and fast. Cheap feedback steers them.

- **Bun**: TypeScript runtime, package manager, test runner and formatter in one binary
- **oxlint**: lints with strict, type-aware rules and errors reporting (`oxlint-tsgolint`), so no ESLint and no `tsc`
- **knip**: catches unused files, exports and dependencies
- **Dependabot**: one grouped PR a month for dependencies, one for GitHub Actions

The formatter skips `.agents/` (skills pinned by `skills-lock.json`), `blueprints/` (frozen) and `.scratch/`.

## Keep the oven warm 🍞

- `bun upgrade`, bump `packageManager`, `bun update`
