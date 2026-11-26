# 06: Move cards

**What to build:** Cards can be moved, so that a user can prioritise within a column and progress work across the board. A card moves one place up or down within its column, or to the bottom of another column of the same board. Every move is still there after a reload. This delivers user stories 36–40 of `blueprint/spec.md`. The contract for it is in that spec's testids (`card-move-up`, `card-move-down`, `card-move-to`) and its rules for moving and persistence.

**Blocked by:** 05: Add, rename and delete cards.

- [ ] Pressing `card-move-up` on any card but the first in its column swaps it with the card above.
- [ ] Pressing `card-move-down` on any card but the last in its column swaps it with the card below.
- [ ] At the top and bottom of a column, `card-move-up` and `card-move-down` may be disabled, hidden or no-ops, whichever you choose.
- [ ] `card-move-to` is a native `<select>` with one option per column of the board, labelled with that column's title.
- [ ] Choosing another column in `card-move-to` moves the card to the bottom of that column and leaves the other cards' order unchanged.
- [ ] A card keeps its title through any move.
- [ ] Every card's column and position after a move are unchanged after a reload.
- [ ] Drag and drop, if added, doesn't replace these controls.
- [ ] `./serve` still starts the app under the start convention.
- [ ] The repo's own automated tests cover the above, and they pass.
