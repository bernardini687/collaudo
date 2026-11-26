# 02: Open, rename and delete boards

**What to build:** Each board gets its own page with a stable address, and boards can be renamed and deleted from the list. Clicking a board's title on `/` opens `/boards/<id>`, which shows the board's title. That address keeps working after a reload or when typed in directly. An address for a board that doesn't exist shows a clear not-found state. On `/`, a board can be renamed in place or deleted immediately. This delivers user stories 11–18 of `blueprint/spec.md`. The contract for it is in that spec's sections on routes (`/boards/<id>`), the testids (`board-heading`, `board-not-found`, `board-rename`, `board-delete`, `title-input`), and its rules for renaming, deleting and persistence.

**Blocked by:** 01: Serve the app and keep a list of boards.

- [ ] Clicking a `board-title` on `/` navigates to `/boards/<id>`, where `board-heading` shows that board's title.
- [ ] Reloading `/boards/<id>`, or loading it directly in a new tab, shows the same board.
- [ ] Loading `/boards/<id>` for an id that doesn't exist shows `board-not-found` and no `board-heading`.
- [ ] Pressing `board-rename` shows `title-input` inside that board, prefilled with its title. Enter saves the trimmed title, and Escape cancels. A blank title on Enter keeps the old one. Afterwards `title-input` is gone.
- [ ] Pressing `board-delete` removes the board at once, with no confirmation and no native dialog, and its address then shows `board-not-found`.
- [ ] Renames and deletions are unchanged after a reload.
- [ ] `./serve` still starts the app under the start convention.
- [ ] The repo's own automated tests cover the above, and they pass.
