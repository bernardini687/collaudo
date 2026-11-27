# Collaudo

![bun](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fbernardini687%2Fcollaudo%2Fmain%2Fpackage.json&query=%24.packageManager&label=&logo=bun&color=black)

An empirical benchmark of whether starter templates and agent workflows change the quality of what a coding agent builds. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary.

## Commands

- `bun src/index.ts`: runs the `collaudo` CLI
- `collaudo validate|render <workflow.yaml>`: checks a workflow file, or prints what each phase receives
- `collaudo build <workflow.yaml> <out-dir>`: builds the bundle. The base layer lives in [`base/`](base) and is merged under every phase. The workflows are in [`workflows/`](workflows)
- `bun run check`: format checks, lints, type checks, scans for unused code, tests. CI does it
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
