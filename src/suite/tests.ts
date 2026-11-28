import type { Locator } from "playwright";
import { App, eventually, same } from "./app.ts";

export interface SuiteTest {
  story: number;
  workOrder: number;
  name: string;
  run: (app: App) => Promise<void>;
}

export const TESTS: SuiteTest[] = [];

type Check = Pick<SuiteTest, "story" | "workOrder" | "name">;

/** How long `./serve` of a fresh clone has for `/` to answer, install and build included. */
export const START_BUDGET_MS = 60_000;

/** What the collaudo checks itself, outside the browser; its results join the suite's. */
export const OUTSIDE_CHECKS = {
  start: {
    story: 4,
    workOrder: 1,
    name: `the app answers within ${START_BUDGET_MS / 1000} seconds of ./serve, install and build included`,
  },
  reach: {
    story: 2,
    workOrder: 1,
    name: "the app answers from another machine under the host's own name",
  },
} satisfies Record<string, Check>;

function test(
  story: number,
  workOrder: number,
  name: string,
  run: (app: App) => Promise<void>,
): void {
  TESTS.push({ story, workOrder, name, run });
}

async function expectHomeAnswers(app: App): Promise<void> {
  const response = await app.page.goto("/");
  if (response === null || !response.ok()) {
    throw new Error(`/ answered ${response?.status()}`);
  }
}

async function expectLayoutSurvivesReload(app: App): Promise<void> {
  const before = await app.layout();
  await app.page.reload();
  await app.expectCount("column", before.length);
  await eventually(async () => {
    same(await app.layout(), before);
  });
}

async function addCards(
  app: App,
  column: Locator,
  titles: string[],
): Promise<void> {
  for (const [index, title] of titles.entries()) {
    await app.create("card", title, column);
    await app.expectCount("card", index + 1, column);
  }
}

function swapped(list: string[], a: number, b: number): string[] {
  const copy = [...list];
  const first = copy[a];
  const second = copy[b];
  if (first === undefined || second === undefined) throw new Error("bad swap");
  copy[a] = second;
  copy[b] = first;
  return copy;
}

// Starting the app. Only the base URL is known here: the port and the
// interfaces are the start convention's business, so these check what a client
// can see of them.
test(1, 1, "the home page is served with its board input", async (app) => {
  await app.home();
  await app.page.getByTestId("new-board-title").waitFor();
});

test(2, 1, "the app answers over HTTP at the base address", async (app) => {
  await expectHomeAnswers(app);
});

test(
  3,
  1,
  "the app keeps answering, with nothing to configure",
  async (app) => {
    for (let attempt = 0; attempt < 3; attempt++) await expectHomeAnswers(app);
    await app.page.getByTestId("new-board-title").waitFor();
  },
);

// Boards
test(5, 1, "boards are listed in creation order", async (app) => {
  await app.home();
  for (const title of ["First", "Second", "Third"]) {
    await app.create("board", title);
  }
  await app.expectTitles("board", ["First", "Second", "Third"]);
});

test(6, 1, "a fresh profile shows no boards", async (app) => {
  await app.home();
  await app.page.getByTestId("new-board-title").waitFor();
  await app.expectCount("board", 0);
});

test(7, 1, "Enter in the new-board input creates a board", async (app) => {
  await app.home();
  await app.create("board", "Groceries");
  await app.expectTitles("board", ["Groceries"]);
});

test(8, 1, "blank and whitespace-only titles create no board", async (app) => {
  await app.home();
  await app.create("board", "");
  await app.create("board", "   ");
  await app.create("board", "Marker");
  await app.expectTitles("board", ["Marker"]);
});

test(9, 1, "board titles are trimmed", async (app) => {
  await app.home();
  await app.create("board", "   Padded   ");
  await app.expectTitles("board", ["Padded"]);
});

test(10, 1, "two boards may share a title", async (app) => {
  await app.home();
  await app.create("board", "Same");
  await app.create("board", "Same");
  await app.expectTitles("board", ["Same", "Same"]);
});

test(19, 1, "boards, titles and order survive a reload", async (app) => {
  await app.home();
  for (const title of ["Alpha", "Beta", "Gamma"]) {
    await app.create("board", title);
  }
  await app.expectTitles("board", ["Alpha", "Beta", "Gamma"]);
  await app.page.reload();
  await app.expectTitles("board", ["Alpha", "Beta", "Gamma"]);
});

// Opening, renaming and deleting boards
test(11, 2, "clicking a board title opens /boards/<id>", async (app) => {
  await app.home();
  await app.create("board", "Roadmap");
  await app.expectTitles("board", ["Roadmap"]);
  await app.openBoard(0);
  await app.page.getByTestId("board-heading").waitFor();
});

test(12, 2, "a board's page shows its title", async (app) => {
  await app.home();
  await app.create("board", "One");
  await app.create("board", "Two");
  await app.expectTitles("board", ["One", "Two"]);
  await app.openBoard(1);
  await app.expectHeading("Two");
});

test(
  13,
  2,
  "a board's address survives a reload and direct loading",
  async (app) => {
    await app.home();
    await app.create("board", "Keep me");
    await app.expectTitles("board", ["Keep me"]);
    await app.openBoard(0);
    await app.page.getByTestId("board-heading").waitFor();
    const address = app.page.url();
    await app.page.reload();
    await app.expectHeading("Keep me");
    const fresh = new App(await app.page.context().newPage());
    await fresh.page.goto(address);
    await fresh.expectHeading("Keep me");
  },
);

test(14, 2, "an unknown board address shows board-not-found", async (app) => {
  await app.page.goto("/boards/no-such-board-0f3a9c1e");
  await app.page.getByTestId("board-not-found").waitFor();
  same(await app.page.getByTestId("board-heading").count(), 0);
});

test(15, 2, "a board can be renamed from the home page", async (app) => {
  await app.home();
  await app.create("board", "Old");
  await app.expectTitles("board", ["Old"]);
  const input = await app.startRename("board", 0);
  same(await input.inputValue(), "Old");
  await app.finishRename(input, "  New  ", "Enter");
  await app.expectTitles("board", ["New"]);
});

test(16, 2, "Enter saves a board rename", async (app) => {
  await app.home();
  await app.create("board", "Before");
  await app.expectTitles("board", ["Before"]);
  await app.rename("board", 0, "After", "Enter");
  await app.expectTitles("board", ["After"]);
});

test(16, 2, "Escape cancels a board rename", async (app) => {
  await app.home();
  await app.create("board", "Before");
  await app.expectTitles("board", ["Before"]);
  await app.rename("board", 0, "After", "Escape");
  await app.expectTitles("board", ["Before"]);
});

test(17, 2, "a blank board rename keeps the old title", async (app) => {
  await app.home();
  await app.create("board", "Keeper");
  await app.expectTitles("board", ["Keeper"]);
  await app.rename("board", 0, "   ", "Enter");
  await app.expectTitles("board", ["Keeper"]);
});

test(9, 2, "a board is kept with its trimmed title", async (app) => {
  await app.home();
  await app.create("board", "   Padded   ");
  await app.expectTitles("board", ["Padded"]);
  const input = await app.startRename("board", 0);
  same(await input.inputValue(), "Padded");
});

test(
  18,
  2,
  "deleting a board is immediate and takes only that board",
  async (app) => {
    await app.home();
    await app.create("board", "Doomed");
    await app.create("board", "Spared");
    await app.expectTitles("board", ["Doomed", "Spared"]);
    await app.remove("board", 0);
    await app.expectTitles("board", ["Spared"]);
    app.expectNoDialogs();
  },
);

test(18, 2, "a deleted board's address shows board-not-found", async (app) => {
  await app.home();
  await app.create("board", "Doomed");
  await app.expectTitles("board", ["Doomed"]);
  await app.openBoard(0);
  const address = app.page.url();
  await app.page.goBack();
  await app.remove("board", 0);
  await app.expectCount("board", 0);
  await app.page.goto(address);
  await app.page.getByTestId("board-not-found").waitFor();
});

test(18, 5, "deleting a board deletes its columns and cards", async (app) => {
  await app.boardWithColumns("Doomed", ["Todo"]);
  await addCards(app, app.column(0), ["Task"]);
  await app.page.goBack();
  await app.remove("board", 0);
  await app.expectCount("board", 0);
  await app.create("board", "Replacement");
  await app.expectTitles("board", ["Replacement"]);
  await app.openBoard(0);
  await app.page.getByTestId("board-heading").waitFor();
  await app.expectCount("column", 0);
  await app.expectCount("card", 0);
});

// Columns
test(20, 3, "a new board has no columns", async (app) => {
  await app.boardWithColumns("Empty", []);
  await app.page.getByTestId("new-column-title").waitFor();
  await app.expectCount("column", 0);
});

test(21, 3, "Enter in the new-column input adds a column", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
});

test(22, 3, "new columns appear at the right-hand end", async (app) => {
  await app.boardWithColumns("Board", ["Todo", "Doing", "Done"]);
});

test(23, 3, "column titles are trimmed", async (app) => {
  await app.boardWithColumns("Board", []);
  await app.create("column", "  Padded  ");
  await app.expectTitles("column", ["Padded"]);
  const input = await app.startRename("column", 0);
  same(await input.inputValue(), "Padded");
});

test(
  23,
  3,
  "blank and whitespace-only titles create no column",
  async (app) => {
    await app.boardWithColumns("Board", []);
    await app.create("column", "");
    await app.create("column", "   ");
    await app.create("column", "Marker");
    await app.expectTitles("column", ["Marker"]);
  },
);

test(23, 3, "two columns may share a title", async (app) => {
  await app.boardWithColumns("Board", ["Same", "Same"]);
});

test(23, 3, "a blank column rename keeps the old title", async (app) => {
  await app.boardWithColumns("Board", ["Keeper"]);
  await app.rename("column", 0, "  ", "Enter");
  await app.expectTitles("column", ["Keeper"]);
});

test(24, 3, "Enter saves a column rename", async (app) => {
  await app.boardWithColumns("Board", ["Before"]);
  const input = await app.startRename("column", 0);
  same(await input.inputValue(), "Before");
  await app.finishRename(input, "After", "Enter");
  await app.expectTitles("column", ["After"]);
});

test(24, 3, "Escape cancels a column rename", async (app) => {
  await app.boardWithColumns("Board", ["Before"]);
  await app.rename("column", 0, "After", "Escape");
  await app.expectTitles("column", ["Before"]);
});

test(25, 3, "deleting a column is immediate", async (app) => {
  await app.boardWithColumns("Board", ["Gone", "Stays"]);
  await app.remove("column", 0);
  await app.expectTitles("column", ["Stays"]);
  app.expectNoDialogs();
});

test(25, 5, "deleting a column deletes its cards", async (app) => {
  await app.boardWithColumns("Board", ["Gone"]);
  await addCards(app, app.column(0), ["Task"]);
  await app.remove("column", 0);
  await app.expectCount("column", 0);
  await app.create("column", "Fresh");
  await app.expectTitles("column", ["Fresh"]);
  await app.expectCount("card", 0);
});

test(26, 4, "a column moves one place left", async (app) => {
  await app.boardWithColumns("Board", ["A", "B", "C"]);
  const before = await app.titles("column");
  await app.column(1).getByTestId("column-move-left").click();
  await app.expectTitles("column", swapped(before, 0, 1));
});

test(27, 4, "a column moves one place right", async (app) => {
  await app.boardWithColumns("Board", ["A", "B", "C"]);
  const before = await app.titles("column");
  await app.column(1).getByTestId("column-move-right").click();
  await app.expectTitles("column", swapped(before, 1, 2));
});

test(28, 3, "columns and their titles survive a reload", async (app) => {
  await app.boardWithColumns("Board", ["Todo", "Doing", "Done"]);
  await app.page.reload();
  await app.expectTitles("column", ["Todo", "Doing", "Done"]);
});

test(28, 4, "the column order after a move survives a reload", async (app) => {
  await app.boardWithColumns("Board", ["A", "B", "C"]);
  const before = await app.titles("column");
  await app.column(2).getByTestId("column-move-left").click();
  const moved = swapped(before, 1, 2);
  await app.expectTitles("column", moved);
  await app.page.reload();
  await app.expectTitles("column", moved);
});

test(29, 3, "columns belong to one board only", async (app) => {
  await app.home();
  await app.create("board", "One");
  await app.create("board", "Two");
  await app.expectTitles("board", ["One", "Two"]);
  await app.openBoard(0);
  await app.create("column", "Only on one");
  await app.expectTitles("column", ["Only on one"]);
  await app.page.goBack();
  await app.openBoard(1);
  await app.page.getByTestId("board-heading").waitFor();
  await app.expectCount("column", 0);
  await app.create("column", "Only on two");
  await app.expectTitles("column", ["Only on two"]);
  await app.page.goBack();
  await app.openBoard(0);
  await app.expectTitles("column", ["Only on one"]);
});

// Cards
test(30, 5, "a new column has no cards", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await app.expectCount("card", 0);
  await app.column(0).getByTestId("new-card-title").waitFor();
});

test(
  31,
  5,
  "Enter in a column's new-card input adds a card to it",
  async (app) => {
    await app.boardWithColumns("Board", ["Todo", "Done"]);
    await app.create("card", "Write", app.column(1));
    await app.expectTitles("card", ["Write"], app.column(1));
    await app.expectCount("card", 0, app.column(0));
  },
);

test(32, 5, "new cards appear at the bottom of their column", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["First", "Second", "Third"]);
  await app.expectTitles("card", ["First", "Second", "Third"], app.column(0));
});

test(33, 5, "card titles are trimmed", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await app.create("card", "  Padded  ", app.column(0));
  await app.expectTitles("card", ["Padded"], app.column(0));
  const input = await app.startRename("card", 0, app.column(0));
  same(await input.inputValue(), "Padded");
});

test(33, 5, "blank and whitespace-only titles create no card", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await app.create("card", "", app.column(0));
  await app.create("card", "   ", app.column(0));
  await app.create("card", "Marker", app.column(0));
  await app.expectTitles("card", ["Marker"], app.column(0));
});

test(33, 5, "two cards may share a title", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["Same", "Same"]);
});

test(33, 5, "a blank card rename keeps the old title", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["Keeper"]);
  await app.rename("card", 0, "  ", "Enter", app.column(0));
  await app.expectTitles("card", ["Keeper"], app.column(0));
});

test(34, 5, "Enter saves a card rename", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["Before"]);
  const input = await app.startRename("card", 0, app.column(0));
  same(await input.inputValue(), "Before");
  await app.finishRename(input, "After", "Enter");
  await app.expectTitles("card", ["After"], app.column(0));
});

test(34, 5, "Escape cancels a card rename", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["Before"]);
  await app.rename("card", 0, "After", "Escape", app.column(0));
  await app.expectTitles("card", ["Before"], app.column(0));
});

test(
  35,
  5,
  "deleting a card is immediate and takes only that card",
  async (app) => {
    await app.boardWithColumns("Board", ["Todo"]);
    await addCards(app, app.column(0), ["Gone", "Stays"]);
    const before = await app.titles("card", app.column(0));
    const index = before.indexOf("Gone");
    await app.remove("card", index, app.column(0));
    await app.expectTitles("card", ["Stays"], app.column(0));
    app.expectNoDialogs();
  },
);

test(36, 6, "a card moves one place up in its column", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["a", "b", "c"]);
  const before = await app.titles("card", app.column(0));
  await app
    .items("card", app.column(0))
    .nth(2)
    .getByTestId("card-move-up")
    .click();
  await app.expectTitles("card", swapped(before, 1, 2), app.column(0));
});

test(37, 6, "a card moves one place down in its column", async (app) => {
  await app.boardWithColumns("Board", ["Todo"]);
  await addCards(app, app.column(0), ["a", "b", "c"]);
  const before = await app.titles("card", app.column(0));
  await app
    .items("card", app.column(0))
    .nth(0)
    .getByTestId("card-move-down")
    .click();
  await app.expectTitles("card", swapped(before, 0, 1), app.column(0));
});

test(38, 6, "a card moves to another column of the board", async (app) => {
  await app.boardWithColumns("Board", ["Todo", "Doing", "Done"]);
  await addCards(app, app.column(0), ["Task"]);
  const select = app
    .items("card", app.column(0))
    .nth(0)
    .getByTestId("card-move-to");
  const options = await select.locator("option").allInnerTexts();
  same(options.map((option) => option.trim()).toSorted(), [
    "Doing",
    "Done",
    "Todo",
  ]);
  await select.selectOption({ label: "Done" });
  await app.expectTitles("card", [], app.column(0));
  await app.expectTitles("card", ["Task"], app.column(2));
  await app.expectCount("card", 0, app.column(1));
});

test(
  39,
  6,
  "a moved card lands at the bottom of the target column",
  async (app) => {
    await app.boardWithColumns("Board", ["Todo", "Doing"]);
    await addCards(app, app.column(0), ["mover", "stayer"]);
    await addCards(app, app.column(1), ["x", "y"]);
    const target = await app.titles("card", app.column(1));
    const index = (await app.titles("card", app.column(0))).indexOf("mover");
    await app
      .items("card", app.column(0))
      .nth(index)
      .getByTestId("card-move-to")
      .selectOption({ label: "Doing" });
    await app.expectTitles("card", [...target, "mover"], app.column(1));
    await app.expectTitles("card", ["stayer"], app.column(0));
  },
);

test(
  40,
  5,
  "cards, their columns, order and titles survive a reload",
  async (app) => {
    await app.boardWithColumns("Board", ["Todo", "Done"]);
    await addCards(app, app.column(0), ["a", "b"]);
    await addCards(app, app.column(1), ["c"]);
    await expectLayoutSurvivesReload(app);
  },
);

test(40, 6, "moved cards survive a reload", async (app) => {
  await app.boardWithColumns("Board", ["Todo", "Done"]);
  await addCards(app, app.column(0), ["a", "b", "c"]);
  await app
    .items("card", app.column(0))
    .nth(2)
    .getByTestId("card-move-up")
    .click();
  await app
    .items("card", app.column(0))
    .nth(0)
    .getByTestId("card-move-to")
    .selectOption({ label: "Done" });
  await app.expectCount("card", 1, app.column(1));
  await app.expectCount("card", 2, app.column(0));
  await expectLayoutSurvivesReload(app);
});

/** Every check of a story, in the browser or outside it. */
export const CHECKS: Check[] = [...TESTS, ...Object.values(OUTSIDE_CHECKS)];
