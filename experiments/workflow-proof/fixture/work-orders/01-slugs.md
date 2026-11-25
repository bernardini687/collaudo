# Work order 01: board slugs

Boards will be addressed by a URL-safe slug derived from their title.

## What to build

- A function `slugify(title: string): string` exported from `src/slug.ts`.
- `bun dev` prints the slug of the title given as its first command-line argument, e.g. `bun dev "My First Board"` prints `my-first-board`.

## Rules

- Lowercase. Runs of anything that isn't a letter or digit become a single `-`. No leading or trailing `-`.
- Accented Latin letters lose their accent: `"Caffè Ristretto"` becomes `caffe-ristretto`.
- A title with no letters or digits slugifies to `board`.
- Slugs are at most 40 characters, cut at a `-` boundary when one exists within the limit, never ending in `-`.

## Done when

- The rules above are covered by tests and `bun run check` passes.
