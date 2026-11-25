# 04: Reorder columns

**What to build:** A user can move a column one place to the left or to the right, so that the board's columns follow their workflow. The new order is still there after a reload. This delivers user stories 26–28 of `blueprint/spec.md`. The contract for it is in that spec's testids (`column-move-left`, `column-move-right`) and its rules for moving and persistence.

**Blocked by:** 03: Add, rename and delete columns.

- [ ] Pressing `column-move-left` on any column but the first swaps it with the column on its left.
- [ ] Pressing `column-move-right` on any column but the last swaps it with the column on its right.
- [ ] The leftmost column's `column-move-left` and the rightmost column's `column-move-right` may be disabled, hidden or no-ops, whichever you choose.
- [ ] A column keeps its title through a move.
- [ ] The order after a move is unchanged after a reload.
- [ ] `./serve` still starts the app under the start convention.
- [ ] The repo's own automated tests cover the above, and they pass.
