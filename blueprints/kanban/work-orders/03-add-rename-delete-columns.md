# 03: Add, rename and delete columns

**What to build:** A board's page holds columns from left to right, and they can be added, renamed and deleted. On `/boards/<id>`, typing a title into the new-column input and pressing Enter adds a column at the right-hand end. A column can be renamed in place or deleted immediately. Columns belong to their board only, and deleting a board takes its columns with it. This delivers user stories 20–25 and 29 of `blueprint/spec.md`, and story 28 for everything except moving columns. The contract for it is in that spec's testids for `/boards/<id>` (`new-column-title`, `column`, `column-title`, `column-rename`, `column-delete`, `title-input`) and its rules for creating, renaming, titles, deleting and persistence.

**Blocked by:** 02: Open, rename and delete boards.

- [ ] A new board shows no `column`.
- [ ] Typing a title into `new-column-title` and pressing Enter adds a `column` whose `column-title` is the trimmed title, after the existing columns in document order.
- [ ] A blank or whitespace-only title adds nothing. Two columns may share a title.
- [ ] Pressing `column-rename` shows `title-input` inside that column, prefilled with its title. Enter saves the trimmed title, and Escape cancels. A blank title on Enter keeps the old one.
- [ ] Pressing `column-delete` removes the column at once, with no confirmation and no native dialog.
- [ ] Columns added to one board never appear on another board.
- [ ] Deleting a board and recreating one with the same title gives a board with no columns.
- [ ] Columns, their titles and their order are unchanged after a reload.
- [ ] `./serve` still starts the app under the start convention.
- [ ] The repo's own automated tests cover the above, and they pass.
