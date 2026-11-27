# Code quality

- Run `bun run fix`, then `bun run check`, before finishing.
- Don't loosen configuration, and don't add ignore patterns or disable comments. If you think one
  earns its place, ask first; if you can't ask, call it out in your final message.
- Comment sparingly: only to say what the code can't. Don't narrate what you changed.

# Test

- If a change touches src/suite/ or the reference build, run bun run test:e2e

## Agent skills

### Issue tracker

Issues are tracked in the local `.scratch/issues/` folder.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root.
