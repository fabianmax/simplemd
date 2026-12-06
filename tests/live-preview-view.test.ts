// @vitest-environment jsdom
/** Live-preview behaviour that only exists with a running view: the drag
 *  freeze, and the parse-budget fallback. */
import { describe, it, expect } from "vitest";
import { EditorView } from "@codemirror/view";
import { forceParsing } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import { createEditorState } from "../src/editor/setup";
import { formatCommands } from "../src/editor/format";
import { undo } from "@codemirror/commands";

const DOC = "text\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\ntail\n";
const TABLE_INSIDE = 10; // inside the header row

function mount(doc = DOC) {
  const view = new EditorView({ state: createEditorState(doc), parent: document.body });
  return view;
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Driving a rendered table the way a reader does.
const cellNamed = (view: EditorView, text: string) =>
  [...view.dom.querySelectorAll<HTMLTableCellElement>("th, td")].find(
    (c) => c.textContent === text,
  )!;
const click = (cell: HTMLElement, init: MouseEventInit = {}) =>
  cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, ...init }));
const openCell = (view: EditorView, text: string) => {
  click(cellNamed(view, text));
  return view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
};
const type = (cell: HTMLElement, text: string) => {
  cell.textContent = text;
  cell.dispatchEvent(new Event("input", { bubbles: true }));
};
const selectText = (cell: HTMLElement, from: number, to: number) => {
  const text = cell.firstChild!;
  document.getSelection()!.setBaseAndExtent(text, from, text, to);
};
const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

describe("drag freeze", () => {
  it("holds decorations still while the pointer is down", () => {
    const view = mount();
    expect(view.dom.querySelector(".lp-table")).not.toBeNull();
    view.dom.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    view.dispatch({ selection: EditorSelection.cursor(TABLE_INSIDE) });
    // Frozen: the table is still rendered even though the cursor is in it.
    expect(view.dom.querySelector(".lp-table")).not.toBeNull();
    view.destroy();
  });

  it("rebuilds once the drag ends", async () => {
    const view = mount();
    view.dom.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    view.dispatch({ selection: EditorSelection.cursor(TABLE_INSIDE) });
    window.dispatchEvent(new Event("pointerup"));
    await tick(150); // freeze releases ~100ms after pointerup
    // Thawed: the cursor line reveals its source, no keystroke needed.
    expect(view.dom.querySelector(".lp-table")).toBeNull();
    view.destroy();
  });
});


describe("editing a table cell in place (#13)", () => {
  const doc = "text\n\n| name | note |\n| --- | --- |\n| a | **first** |\n\ntail\n";

  it("shows that cell's source and leaves the table rendered", () => {
    const view = mount(doc);
    const cell = cellNamed(view, "first"); // rendered: **first** shows as first
    click(cell);

    expect(cell.textContent).toBe("**first**"); // source, in place
    expect(cell.getAttribute("contenteditable")).toBeTruthy();
    expect(view.dom.querySelector(".lp-table")).not.toBeNull(); // still a table
    // The CM cursor must NOT move into the table, or the reveal predicate
    // would turn the whole thing back into pipe syntax.
    expect(view.state.selection.main.from).toBe(0);
    view.destroy();
  });

  it("writes what is typed back into that cell's range", () => {
    const view = mount(doc);
    click(cellNamed(view, "first"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "**second**");

    expect(view.state.doc.toString()).toBe(doc.replace("**first**", "**second**"));
    // Same element, still editing: a re-render here would eat the caret.
    expect(view.dom.querySelector(".lp-cell-edit")).toBe(cell);
    view.destroy();
  });

  it("escapes a typed pipe instead of splitting the row", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "x | y");
    expect(view.state.doc.toString()).toContain("| x \\| y |");
    expect(cell.textContent).toBe("x \\| y"); // the cell shows exactly its source
    view.destroy();
  });

  it("only one cell is in source at a time", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    click(cellNamed(view, "note"));
    expect(view.dom.querySelectorAll(".lp-cell-edit").length).toBe(1);
    view.destroy();
  });

  it("Tab moves to the next cell, Escape hands the editor back", () => {
    const view = mount(doc);
    click(cellNamed(view, "name"));
    const first = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    const second = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    expect(second).not.toBe(first);
    expect(second.textContent).toBe("note");

    second.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull();
    view.destroy();
  });

  it("⌘Z undoes what was typed in the cell and keeps it open (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "first"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "**second**");
    press(cell, "z", { metaKey: true });

    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelector(".lp-cell-edit")).toBe(cell);
    expect(cell.textContent).toBe("**first**");

    press(cell, "z", { metaKey: true, shiftKey: true }); // redo
    expect(view.state.doc.toString()).toBe(doc.replace("**first**", "**second**"));
    expect(cell.textContent).toBe("**second**");
    view.destroy();
  });

  it("⌘Z whose step lies outside the cell closes it and undoes there (#18)", () => {
    const view = mount(doc);
    view.dispatch({ changes: { from: 0, insert: "new " }, userEvent: "input.type" });
    click(cellNamed(view, "first"));
    press(view.dom.querySelector<HTMLElement>(".lp-cell-edit")!, "z", { metaKey: true });

    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull();
    view.destroy();
  });

  it("⌘A selects the cell's text, not the document (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "first"));
    press(view.dom.querySelector<HTMLElement>(".lp-cell-edit")!, "a", { metaKey: true });
    expect(document.getSelection()!.toString()).toBe("**first**");
    view.destroy();
  });

  it("⌘B wraps the text selected in the cell, which stays open (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "alpha beta");
    selectText(cell, 6, 10); // "beta"
    formatCommands["fmt:bold"](view);

    expect(view.state.doc.toString()).toBe(doc.replace("| a |", "| alpha **beta** |"));
    expect(view.dom.querySelector(".lp-cell-edit")).toBe(cell);
    expect(cell.textContent).toBe("alpha **beta**");
    expect(document.getSelection()!.toString()).toBe("beta");

    formatCommands["fmt:bold"](view); // toggles back
    expect(cell.textContent).toBe("alpha beta");
    formatCommands["fmt:bold"](view);
    press(cell, "z", { metaKey: true }); // the format is its own undo step
    expect(cell.textContent).toBe("alpha beta");
    view.destroy();
  });

  it("a link in a cell selects the url placeholder (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "note"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    selectText(cell, 0, 4);
    formatCommands["fmt:link"](view);
    expect(cell.textContent).toBe("[note](url)");
    expect(document.getSelection()!.toString()).toBe("url");
    view.destroy();
  });

  it("an open cell shows <br> as source and breaks the line again on close (#18)", () => {
    const view = mount("text\n\n| a |\n|---|\n| one<br>two |\n");
    const cell = view.dom.querySelector<HTMLElement>(".lp-table td")!;
    expect(cell.querySelector("br")).not.toBeNull();
    click(cell);
    expect(cell.textContent).toBe("one<br>two");
    press(cell, "Escape");
    expect(cell.querySelector("br")).not.toBeNull();
    view.destroy();
  });

  it("block formats do nothing while a cell is open (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    for (const id of ["fmt:h1", "fmt:h0", "fmt:list", "fmt:task", "fmt:fence", "fmt:table"]) {
      formatCommands[id](view);
    }
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelector(".lp-cell-edit")).not.toBeNull();
    view.destroy();
  });

  it("formats the right characters in a cell holding an escaped pipe (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "x | y"); // the cell now shows its source: x \| y
    selectText(cell, 5, 6); // "y"
    formatCommands["fmt:bold"](view);
    expect(view.state.doc.toString()).toContain("| x \\| **y** |");
    view.destroy();
  });

  it("an agent's write under an open cell closes it, never writes at old offsets (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "first"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    // A clean-buffer reload replaces the whole document, table moved and cell rewritten.
    const theirs = "agent line\n" + doc.replace("**first**", "**theirs**");
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: theirs } });

    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull();
    type(cell, "mine");
    formatCommands["fmt:bold"](view);
    expect(view.state.doc.toString()).not.toContain("mine");
    expect(view.state.doc.toString()).toContain("**theirs**");
    view.destroy();
  });

  it("a swapped document (tab switch) leaves no cell open behind it (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "first"));
    view.setState(createEditorState("other\n"));
    formatCommands["fmt:h1"](view);
    expect(view.state.doc.toString()).toBe("# other\n");
    view.destroy();
  });

  it("focus moving onto the cell's own controls keeps it open (#18)", () => {
    const view = mount(doc);
    click(cellNamed(view, "a"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    const control = view.dom.querySelector<HTMLButtonElement>(".lp-table button")!;
    cell.dispatchEvent(new FocusEvent("blur", { relatedTarget: control }));
    expect(view.dom.querySelector(".lp-cell-edit")).toBe(cell);
    expect(control.isConnected).toBe(true);
    view.destroy();
  });

  it("⌘-click on a link inside a cell asks the app to open it (#14)", () => {
    const linky = "| a |\n|---|\n| [docs](https://example.com) |\n";
    const view = mount("text\n\n" + linky);
    const seen: string[] = [];
    view.dom.addEventListener("simplemd-link", (e) =>
      seen.push((e as CustomEvent<string>).detail),
    );
    const link = view.dom.querySelector<HTMLElement>(".lp-table a")!;
    link.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, metaKey: true }));

    expect(seen).toEqual(["https://example.com"]);
    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull(); // not an edit
    view.destroy();
  });
});

describe("adding and removing rows and columns (#18)", () => {
  const doc = "text\n\n| h | i |\n|---|---|\n| a | b |\n| c | d |\n\ntail\n";
  const tool = (view: EditorView, label: string) =>
    view.dom.querySelector<HTMLButtonElement>(`.lp-table button[aria-label="${label}"]`);
  const use = (view: EditorView, label: string) =>
    tool(view, label)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));

  it("the controls are there only while a cell is open", () => {
    const view = mount(doc);
    expect(view.dom.querySelector(".lp-table button")).toBeNull();
    const cell = openCell(view, "a");
    expect(view.dom.querySelectorAll(".lp-table button").length).toBe(4);
    press(cell, "Escape");
    expect(view.dom.querySelector(".lp-table button")).toBeNull();
    view.destroy();
  });

  it("+ row adds an empty row below and opens its cell in the same column", () => {
    const view = mount(doc);
    openCell(view, "b");
    use(view, "Add row below");
    expect(view.state.doc.toString()).toBe(doc.replace("| a | b |\n", "| a | b |\n|   |   |\n"));
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    expect(cell.textContent).toBe("");
    type(cell, "new");
    expect(view.state.doc.toString()).toContain("| a | b |\n|   | new  |\n| c | d |");
    view.destroy();
  });

  it("+ column adds an empty column right and opens its cell in the same row", () => {
    const view = mount(doc);
    openCell(view, "a");
    use(view, "Add column right");
    expect(view.state.doc.toString()).toBe(
      "text\n\n| h |     | i |\n|---| --- |---|\n| a |     | b |\n| c |     | d |\n\ntail\n",
    );
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    type(cell, "x");
    expect(view.state.doc.toString()).toContain("| a | x    | b |");
    view.destroy();
  });

  it("− row deletes it and hands the editor back; ⌘Z restores it", () => {
    const view = mount(doc);
    openCell(view, "c");
    use(view, "Delete row");
    expect(view.state.doc.toString()).toBe(doc.replace("| c | d |\n", ""));
    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull();
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelector(".lp-table")).not.toBeNull(); // the cursor did not land in it
    view.destroy();
  });

  it("− column deletes it from every line", () => {
    const view = mount(doc);
    openCell(view, "i");
    use(view, "Delete column");
    expect(view.state.doc.toString()).toBe("text\n\n| h |\n|---|\n| a |\n| c |\n\ntail\n");
    view.destroy();
  });

  it("offers no − on the header row, nor on a table's only column", () => {
    const view = mount(doc);
    openCell(view, "h");
    expect(tool(view, "Delete row")).toBeNull();
    expect(tool(view, "Delete column")).not.toBeNull();
    view.destroy();

    const narrow = mount("text\n\n| h |\n|---|\n| a |\n");
    openCell(narrow, "a");
    expect(tool(narrow, "Delete column")).toBeNull();
    expect(tool(narrow, "Delete row")).not.toBeNull();
    narrow.destroy();
  });

  it("⌘Z right after + takes it back and closes the cell", () => {
    const view = mount(doc);
    openCell(view, "a");
    use(view, "Add row below");
    const cell = view.dom.querySelector<HTMLElement>(".lp-cell-edit")!;
    press(cell, "z", { metaKey: true });
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelector(".lp-cell-edit")).toBeNull();
    view.destroy();
  });
});

describe("streaming parse", () => {
  /** A document far too big to parse inside the first build's budget: the tail
   *  is undecorated at first, and the field has to catch up as the background
   *  parse advances — with no keystroke to prompt it (#3, #9). */
  const BIG = "| a | b |\n|---|---|\n| 1 | 2 |\n\nprose paragraph\n\n".repeat(20_000);

  /** TableWidgets in the decorations the view is actually using. */
  const tables = (view: EditorView) => {
    let n = 0;
    for (const source of view.state.facet(EditorView.decorations)) {
      const set = typeof source === "function" ? source(view) : source;
      set.between(0, view.state.doc.length, (_f, _t, d) => {
        const w = (d.spec as { widget?: { constructor: { name: string } } }).widget;
        if (w?.constructor.name === "TableWidget") n++;
      });
    }
    return n;
  };

  it("decorates the tail once the parse gets there", () => {
    const view = new EditorView({ state: createEditorState(BIG), parent: document.body });
    const first = tables(view);
    expect(first).toBeGreaterThan(0); // the top of the file reads at once
    expect(first).toBeLessThan(20_000); // …and the rest is not parsed yet

    forceParsing(view, view.state.doc.length, 20_000);
    expect(tables(view)).toBeGreaterThan(first); // caught up on its own
    view.destroy();
  });
});
