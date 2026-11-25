# 05: Add, rename and delete cards

**What to build:** Each column holds cards from top to bottom, and they can be added, renamed and deleted. Typing a title into a column's new-card input and pressing Enter adds a card at the bottom of that column. A card can be renamed in place or deleted immediately. Deleting a column, or the board it belongs to, takes its cards with it. This delivers user stories 30–35 of `blueprint/spec.md`, and story 40 for everything except moving cards. The contract for it is in that spec's testids (`new-card-title`, `card`, `card-title`, `card-rename`, `card-delete`, `title-input`) and its rules for creating, renaming, titles, deleting and persistence.

**Blocked by:** 04: Reorder columns.

- [ ] A new column shows no `card`.
- [ ] Typing a title into a column's `new-card-title` and pressing Enter adds a `card` inside that column, whose `card-title` is the trimmed title, after its existing cards in document order.
- [ ] A blank or whitespace-only title adds nothing. Two cards may share a title.
- [ ] Pressing `card-rename` shows `title-input` inside that card, prefilled with its title. Enter saves the trimmed title, and Escape cancels. A blank title on Enter keeps the old one.
- [ ] Pressing `card-delete` removes the card at once, with no confirmation and no native dialog.
- [ ] Deleting a column removes its cards. Deleting a board removes all its columns and cards.
- [ ] Moving a column left or right carries its cards with it.
- [ ] Cards, their titles, the column each one is in and their order are unchanged after a reload.
- [ ] `./serve` still starts the app under the start convention.
- [ ] The repo's own automated tests cover the above, and they pass.
