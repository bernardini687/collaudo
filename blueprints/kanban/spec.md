# Kanban boards

## Problem Statement

I want to organise small pieces of work visually, without signing up for anything. I need boards, columns on each board, and cards in each column. I need to be able to shuffle them around as work moves on, and everything must still be there when I come back to the page.

## Solution

A small browser app for kanban boards:

- The home page lists boards.
- Each board has its own page, with columns from left to right and cards from top to bottom inside each column.
- Boards, columns and cards can each be created, renamed and deleted.
- Columns can be moved left and right.
- Cards can be moved up and down within their column, or to another column.
- Everything is kept in the browser and survives a reload. There are no accounts and no logins.

## User Stories

### Starting the app

1. As someone running the app, I want `./serve` in a fresh checkout to install whatever it needs and serve the app, so that I can start it without knowing how it is built.
2. As someone running the app, I want it served on port 8080 on all interfaces and under the host's own name, so that I can reach it from another machine the way I would a deployed app.
3. As someone running the app, I want `./serve` to stay in the foreground and need no environment variables, so that starting it is one command with nothing to configure.
4. As someone running the app, I want the app to answer within 60 seconds of running `./serve`, install and build included, so that I can tell quickly whether it started.

### Boards

5. As a user, I want the home page to list all my boards in the order I created them, so that I can find any board.
6. As a first-time user, I want the home page to show no boards, so that I start from a clean slate.
7. As a user, I want to create a board by typing its title and pressing Enter, so that adding a board is quick.
8. As a user, I want a blank or whitespace-only title to create nothing, so that I don't end up with untitled boards.
9. As a user, I want leading and trailing spaces trimmed from a title, so that stray whitespace doesn't show.
10. As a user, I want to be allowed two boards with the same title, so that the app doesn't block me over a name.
11. As a user, I want to open a board by clicking its title, so that I can work on it.
12. As a user, I want a board's page to show the board's title, so that I know which board I'm on.
13. As a user, I want a board's address to keep working after a reload, as a bookmark or when typed in directly, so that I can return straight to a board.
14. As a user, I want an address for a board that doesn't exist to say so clearly, so that a stale bookmark doesn't leave me with a broken page.
15. As a user, I want to rename a board from the home page, so that its title can follow the work.
16. As a user, I want renaming to save on Enter and cancel on Escape, so that I can back out of a rename.
17. As a user, I want a rename to a blank title to keep the old title, so that I can't blank a board by mistake.
18. As a user, I want to delete a board straight away, together with all its columns and cards, so that clearing out is one action.
19. As a user, I want my boards and their titles to survive a reload, so that my work isn't lost.

### Columns

20. As a user, I want a new board to have no columns, so that I set up my own workflow.
21. As a user, I want to add a column by typing its title and pressing Enter, so that adding a column is quick.
22. As a user, I want a new column to appear at the right-hand end, so that adding one doesn't disturb the others.
23. As a user, I want column titles to follow the same rules as board titles (trimmed, blank rejected, duplicates allowed), so that the app behaves the same everywhere.
24. As a user, I want to rename a column, saving on Enter and cancelling on Escape, so that its title can follow the work.
25. As a user, I want to delete a column straight away, together with its cards, so that I can drop a stage I no longer need.
26. As a user, I want to move a column one place left, so that I can reorder my workflow.
27. As a user, I want to move a column one place right, so that I can reorder my workflow.
28. As a user, I want a board's columns, their titles and their order to survive a reload, so that my layout isn't lost.
29. As a user, I want columns to belong to one board only, so that changing one board never touches another.

### Cards

30. As a user, I want a new column to have no cards, so that it starts empty.
31. As a user, I want to add a card to a column by typing its title and pressing Enter, so that capturing work is quick.
32. As a user, I want a new card to appear at the bottom of its column, so that adding one doesn't disturb the others.
33. As a user, I want card titles to follow the same rules as board titles (trimmed, blank rejected, duplicates allowed), so that the app behaves the same everywhere.
34. As a user, I want to rename a card, saving on Enter and cancelling on Escape, so that I can correct or refine it.
35. As a user, I want to delete a card straight away, so that finished or mistaken work disappears.
36. As a user, I want to move a card one place up within its column, so that I can prioritise.
37. As a user, I want to move a card one place down within its column, so that I can prioritise.
38. As a user, I want to move a card to another column of the same board, so that it can progress through my workflow.
39. As a user, I want a card moved to another column to land at the bottom of that column, so that where it goes is predictable.
40. As a user, I want cards, the column each one is in, their order and their titles to survive a reload, so that my work isn't lost.

### Repo

41. As a maintainer, I want the repo to have its own automated tests and run them, so that I can change the app with confidence.

## Implementation Decisions

The app will be checked by automated browser tests that rely only on the routes, testids and start convention below. Anything else is yours to decide.

### Start convention

- A fresh checkout of the repo has an executable `./serve` at its root.
- Running it installs and builds whatever the app needs, then serves the app on port 8080, listening on all interfaces.
- It stays in the foreground and needs no environment variables.
- It is reached from other machines under the host's own name, the way a deployed app is.
- `/` must answer within 60 seconds of `./serve` starting. That budget includes any install or build.
- Only committed files count. Leftovers in a working copy don't.

### Routes

- `/` is the board list.
- `/boards/<id>` is one board. `<id>` is generated by the app and is opaque: nothing may assume its format. A board keeps its id for its whole life.
- Loading `/boards/<id>` directly, by reload or by typing the address, shows that board.
- Loading `/boards/<id>` for an id that doesn't exist shows the not-found state (`board-not-found`) instead of a board or an error.

### Testids

Every element below carries the given `data-testid`. Several repeat once per board, column or card, and are found inside their container. Layout, styling, markup structure and extra elements are free.

On `/`:

| testid | What it is |
|---|---|
| `new-board-title` | Text input. Typing a title and pressing Enter creates a board. |
| `board` | One per board, in creation order. |
| `board-title` | Inside `board`. Its text is the board's title. Clicking it opens `/boards/<id>`. |
| `board-rename` | Inside `board`. Starts renaming that board. |
| `board-delete` | Inside `board`. Deletes that board. |

On `/boards/<id>`:

| testid | What it is |
|---|---|
| `board-heading` | Its text is the board's title. |
| `board-not-found` | Shown instead of the board when the id doesn't exist. |
| `new-column-title` | Text input. Typing a title and pressing Enter adds a column. |
| `column` | One per column, in board order: document order is left to right. |
| `column-title` | Inside `column`. Its text is the column's title. |
| `column-rename` | Inside `column`. Starts renaming that column. |
| `column-delete` | Inside `column`. Deletes that column. |
| `column-move-left` | Inside `column`. Moves the column one place left. |
| `column-move-right` | Inside `column`. Moves the column one place right. |
| `new-card-title` | Inside `column`. Text input. Typing a title and pressing Enter adds a card to that column. |
| `card` | Inside `column`. One per card, in column order: document order is top to bottom. |
| `card-title` | Inside `card`. Its text is the card's title. |
| `card-rename` | Inside `card`. Starts renaming that card. |
| `card-delete` | Inside `card`. Deletes that card. |
| `card-move-up` | Inside `card`. Moves the card one place up within its column. |
| `card-move-down` | Inside `card`. Moves the card one place down within its column. |
| `card-move-to` | Inside `card`. A native `<select>` with one option per column of the board, labelled with the column's title. Choosing another column's option moves the card there. |

While renaming:

| testid | What it is |
|---|---|
| `title-input` | Text input. Appears inside the board, column or card being renamed, prefilled with its current title. |

Action testids carry their entity's name (`column-delete`, not `delete`). A column contains cards, so a bare name would match the card's control as well as the column's.

### Behaviour

- **Creating.** Pressing Enter in a `new-*-title` input creates the item with the trimmed title. A blank or whitespace-only title creates nothing. New boards and columns go at the end of their list, and new cards at the bottom of their column.
- **Renaming.** Pressing a `*-rename` control shows `title-input`. Enter saves the trimmed title, and Escape cancels. A blank title on Enter keeps the old title. After either key, `title-input` is gone and the `*-title` element shows the result.
- **Titles.** Titles are trimmed. Duplicate titles are allowed at every level, and there is no length limit.
- **Deleting.** Deleting is immediate, with no confirmation step and no native dialog. Deleting a board deletes its columns and cards. Deleting a column deletes its cards.
- **Moving.** Moves happen through the controls above. A card moved to another column lands at the bottom of that column. What a move control does at an edge (the first column moved left, the last card moved down) is yours to decide: disabled, hidden and no-op are all acceptable. Drag and drop may be added on top, but the controls must still work.
- **Persistence.** Every board, column and card survives a reload, with its title, its place and its order. State lives in the browser. How it is stored is yours to decide. A new browser profile starts with no boards.

## Testing Decisions

- The repo has its own automated tests, and the repo runs them. Where they sit and what they cover is yours to decide.
- The app will be checked by external browser tests that rely only on the contract above: the start convention, the routes and the testids. They act as a user would and reload the page to check persistence. They never read storage or assume anything about internals.
- A good test here checks behaviour a user can see, not implementation details.

## Out of Scope

- Accounts, logins, sharing and any server-side storage of boards.
- Card descriptions, labels, due dates, assignees, attachments and comments.
- Search, filtering, undo and history.
- Syncing between tabs or devices.
- Moving cards between boards.
- Drag and drop as a requirement.

## Further Notes

- The work orders in `work-orders/` build this up in order, each one blocked by the one before. Each work order names the user stories it delivers.
- Anything this spec doesn't state is a free choice, including stack, structure, look and wording.
