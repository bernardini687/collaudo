import type { Locator, Page } from "playwright";

type Kind = "board" | "column" | "card";

const TIMEOUT_MS = 5000;
const POLL_MS = 50;

/** What a user does on the page, in the contract's own vocabulary: testids found inside their container. */
export class App {
  private readonly dialogs: string[] = [];

  constructor(readonly page: Page) {
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on("dialog", (dialog) => {
      this.dialogs.push(dialog.message());
      void dialog.dismiss();
    });
  }

  async home(): Promise<void> {
    await this.page.goto("/");
  }

  private scope(within?: Locator): Pick<Page, "getByTestId"> {
    return within ?? this.page;
  }

  items(kind: Kind, within?: Locator): Locator {
    return this.scope(within).getByTestId(kind);
  }

  column(index: number): Locator {
    return this.items("column").nth(index);
  }

  async create(kind: Kind, title: string, within?: Locator): Promise<void> {
    const input = this.scope(within).getByTestId(`new-${kind}-title`);
    await input.fill(title);
    await input.press("Enter");
  }

  async titles(kind: Kind, within?: Locator): Promise<string[]> {
    const texts = await this.items(kind, within)
      .getByTestId(`${kind}-title`)
      .allInnerTexts();
    return texts.map((text) => text.trim());
  }

  async expectTitles(
    kind: Kind,
    expected: string[],
    within?: Locator,
  ): Promise<void> {
    await eventually(async () => {
      same(await this.titles(kind, within), expected);
    });
  }

  async expectCount(
    kind: Kind,
    expected: number,
    within?: Locator,
  ): Promise<void> {
    await eventually(async () => {
      const actual = await this.items(kind, within).count();
      if (actual !== expected) {
        throw new Error(`expected ${expected} ${kind}, saw ${actual}`);
      }
    });
  }

  /** Titles in the board's columns, as columns of card titles. */
  async layout(): Promise<{ column: string; cards: string[] }[]> {
    const columns = await this.titles("column");
    const layout = [];
    for (const [index, column] of columns.entries()) {
      layout.push({
        column,
        cards: await this.titles("card", this.column(index)),
      });
    }
    return layout;
  }

  async startRename(
    kind: Kind,
    index: number,
    within?: Locator,
  ): Promise<Locator> {
    const item = this.items(kind, within).nth(index);
    await item.getByTestId(`${kind}-rename`).click();
    const input = item.getByTestId("title-input");
    await input.waitFor();
    return input;
  }

  async rename(
    kind: Kind,
    index: number,
    text: string,
    key: "Enter" | "Escape",
    within?: Locator,
  ): Promise<void> {
    await this.finishRename(
      await this.startRename(kind, index, within),
      text,
      key,
    );
  }

  async finishRename(
    input: Locator,
    text: string,
    key: "Enter" | "Escape",
  ): Promise<void> {
    await input.fill(text);
    await input.press(key);
    await this.page.getByTestId("title-input").waitFor({ state: "detached" });
  }

  async remove(kind: Kind, index: number, within?: Locator): Promise<void> {
    await this.items(kind, within)
      .nth(index)
      .getByTestId(`${kind}-delete`)
      .click();
  }

  async expectHeading(title: string): Promise<void> {
    await eventually(async () => {
      same(
        (await this.page.getByTestId("board-heading").innerText()).trim(),
        title,
      );
    });
  }

  async openBoard(index: number): Promise<void> {
    await this.items("board").nth(index).getByTestId("board-title").click();
    await this.page.waitForURL(/\/boards\//u);
  }

  async boardWithColumns(title: string, columns: string[]): Promise<void> {
    await this.home();
    await this.create("board", title);
    await this.expectTitles("board", [title]);
    await this.openBoard(0);
    for (const column of columns) await this.create("column", column);
    await this.expectTitles("column", columns);
  }

  expectNoDialogs(): void {
    if (this.dialogs.length > 0) {
      throw new Error(`a native dialog appeared: ${this.dialogs[0]}`);
    }
  }
}

export async function eventually(check: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(POLL_MS);
    }
  }
}

export function same(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`,
    );
  }
}
