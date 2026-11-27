interface Board {
  id: string;
  title: string;
}
interface Column {
  id: string;
  boardId: string;
  title: string;
}
interface Card {
  id: string;
  columnId: string;
  title: string;
}
interface State {
  boards: Board[];
  columns: Column[];
  cards: Card[];
}
type Kind = "board" | "column" | "card";
type Item = Board | Column | Card;

declare global {
  interface Window {
    VARIANT: string;
  }
}

const variant = window.VARIANT;
const STORAGE_KEY = "kanban";

function isState(value: unknown): value is State {
  return (
    typeof value === "object" &&
    value !== null &&
    "boards" in value &&
    "columns" in value &&
    "cards" in value
  );
}

function load(): State {
  const raw =
    variant === "no-persistence" ? null : localStorage.getItem(STORAGE_KEY);
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  return isState(parsed) ? parsed : { boards: [], columns: [], cards: [] };
}

const state = load();
let renaming: { kind: Kind; id: string } | null = null;

function save(): void {
  if (variant !== "no-persistence") {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }
  render();
}

// delete-no-cascade needs count-based ids: orphans then reattach to a re-created board or column, which is how the missing cascade shows through the UI.
function newId(prefix: string, list: Item[]): string {
  return variant === "delete-no-cascade"
    ? `${prefix}${list.length + 1}`
    : crypto.randomUUID();
}

function cleanTitle(raw: string, creating: boolean): string | null {
  const title = raw.trim();
  if (title === "" && !(creating && variant === "blank-titles")) return null;
  return title;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  testid: string | null,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (testid !== null) node.dataset["testid"] = testid;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(testid: string, label: string, onClick: () => void) {
  const node = el("button", testid, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function newInput(
  testid: string,
  placeholder: string,
  onCreate: (title: string) => void,
) {
  const input = el("input", testid);
  input.placeholder = placeholder;
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const title = cleanTitle(input.value, true);
    if (title !== null) onCreate(title);
  });
  return input;
}

function swap<T extends Item>(list: T[], a: T, b: T): void {
  const i = list.indexOf(a);
  const j = list.indexOf(b);
  list[i] = b;
  list[j] = a;
}

function titleBlock(kind: Kind, item: Item, openable: boolean): HTMLElement[] {
  if (renaming?.kind === kind && renaming.id === item.id) {
    const input = el("input", "title-input");
    input.value = item.title;
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      if (event.key === "Enter" || variant === "escape-saves") {
        const title = cleanTitle(input.value, false);
        if (title !== null) item.title = title;
      }
      renaming = null;
      save();
    });
    queueMicrotask(() => {
      input.focus();
    });
    return [input];
  }
  const title = openable
    ? link(`${kind}-title`, item.title, `/boards/${item.id}`)
    : el("span", `${kind}-title`, item.title);
  return [
    title,
    button(`${kind}-rename`, "Rename", () => {
      renaming = { kind, id: item.id };
      render();
    }),
  ];
}

function link(testid: string | null, text: string, path: string) {
  const node = el("a", testid, text);
  node.href = path;
  node.addEventListener("click", (event) => {
    event.preventDefault();
    navigate(path);
  });
  return node;
}

function navigate(path: string): void {
  history.pushState(null, "", path);
  rerender();
}

function rerender(): void {
  renaming = null;
  render();
}

function renderHome(root: HTMLElement): void {
  root.append(
    el("h1", null, "Boards"),
    newInput("new-board-title", "New board", (title) => {
      state.boards.push({ id: newId("b", state.boards), title });
      save();
    }),
  );
  const list = el("ul", null);
  for (const board of state.boards) {
    const row = el("li", "board");
    row.append(
      ...titleBlock("board", board, true),
      button("board-delete", "Delete", () => {
        deleteBoard(board);
      }),
    );
    list.append(row);
  }
  root.append(list);
}

function deleteBoard(board: Board): void {
  state.boards = state.boards.filter((b) => b !== board);
  if (variant !== "delete-no-cascade") {
    const gone = new Set(
      state.columns.filter((c) => c.boardId === board.id).map((c) => c.id),
    );
    state.columns = state.columns.filter((c) => c.boardId !== board.id);
    state.cards = state.cards.filter((c) => !gone.has(c.columnId));
  }
  save();
}

function deleteColumn(column: Column): void {
  state.columns = state.columns.filter((c) => c !== column);
  if (variant !== "delete-no-cascade") {
    state.cards = state.cards.filter((c) => c.columnId !== column.id);
  }
  save();
}

function moveColumn(column: Column, step: -1 | 1): void {
  const row = state.columns.filter((c) => c.boardId === column.boardId);
  const other = row[row.indexOf(column) + step];
  if (other !== undefined) swap(state.columns, column, other);
  save();
}

function moveCard(card: Card, step: -1 | 1): void {
  const stack = state.cards.filter((c) => c.columnId === card.columnId);
  const other = stack[stack.indexOf(card) + step];
  if (other !== undefined) swap(state.cards, card, other);
  save();
}

function addCard(column: Column, title: string): void {
  const card = { id: newId("k", state.cards), columnId: column.id, title };
  if (variant === "cards-on-top") {
    const first = state.cards.find((c) => c.columnId === column.id);
    state.cards.splice(
      first === undefined ? state.cards.length : state.cards.indexOf(first),
      0,
      card,
    );
  } else {
    state.cards.push(card);
  }
  save();
}

function renderCard(card: Card, columns: Column[]): HTMLElement {
  const stack = state.cards.filter((c) => c.columnId === card.columnId);
  const node = el("div", "card");
  const move = el("select", "card-move-to");
  for (const column of columns) {
    const option = el("option", null, column.title);
    option.value = column.id;
    option.selected = column.id === card.columnId;
    move.append(option);
  }
  move.addEventListener("change", () => {
    const target = move.value;
    state.cards = state.cards.filter((c) => c !== card);
    card.columnId = target;
    state.cards.push(card);
    save();
  });
  const up = button("card-move-up", "Up", () => {
    moveCard(card, -1);
  });
  up.disabled = stack[0] === card;
  const down = button("card-move-down", "Down", () => {
    moveCard(card, 1);
  });
  down.disabled = stack.at(-1) === card;
  node.append(
    ...titleBlock("card", card, false),
    up,
    down,
    move,
    button("card-delete", "Delete", () => {
      state.cards = state.cards.filter((c) => c !== card);
      save();
    }),
  );
  return node;
}

function renderColumn(column: Column, columns: Column[]): HTMLElement {
  const node = el("section", "column");
  const left = button("column-move-left", "←", () => {
    moveColumn(column, -1);
  });
  left.disabled = columns[0] === column;
  const right = button("column-move-right", "→", () => {
    moveColumn(column, 1);
  });
  right.disabled = columns.at(-1) === column;
  node.append(
    ...titleBlock("column", column, false),
    left,
    right,
    button("column-delete", "Delete", () => {
      deleteColumn(column);
    }),
    newInput("new-card-title", "New card", (title) => {
      addCard(column, title);
    }),
  );
  for (const card of state.cards.filter((c) => c.columnId === column.id)) {
    node.append(renderCard(card, columns));
  }
  return node;
}

function renderBoard(root: HTMLElement, id: string): void {
  const board = state.boards.find((b) => b.id === id);
  if (board === undefined) {
    root.append(el("p", "board-not-found", "Board not found"));
    return;
  }
  const columns = state.columns.filter((c) => c.boardId === board.id);
  root.append(
    el("h1", "board-heading", board.title),
    newInput("new-column-title", "New column", (title) => {
      state.columns.push({
        id: newId("c", state.columns),
        boardId: board.id,
        title,
      });
      save();
    }),
  );
  const row = el("div", null);
  row.style.display = "flex";
  row.style.gap = "1rem";
  for (const column of columns) row.append(renderColumn(column, columns));
  root.append(row);
}

function render(): void {
  const root = document.querySelector<HTMLElement>("#root");
  if (root === null) return;
  root.replaceChildren(link(null, "Boards", "/"));
  const match = /^\/boards\/([^/]+)\/?$/u.exec(location.pathname);
  if (match?.[1] === undefined) renderHome(root);
  else renderBoard(root, decodeURIComponent(match[1]));
}

window.addEventListener("popstate", rerender);
render();
