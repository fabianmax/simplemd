import { WidgetType, type EditorView } from "@codemirror/view";
import {
  EditorSelection,
  EditorState,
  type ChangeSpec,
  type StateCommand,
  type TransactionSpec,
} from "@codemirror/state";
import { undo, redo, isolateHistory } from "@codemirror/commands";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import { toggleTaskSpec } from "./checkbox";
import {
  cellRange,
  escapeCell,
  insertRow,
  insertColumn,
  deleteRow,
  deleteColumn,
} from "./table";

const md = new MarkdownIt({ html: false });

/** `<br>` is the one tag that renders (#18): a GFM cell cannot hold a newline,
 *  so agents break lines in cells with it. Everything else stays visible text —
 *  html stays off. A parser rule rather than a replace over the rendered string,
 *  because inside a code span the tag is escaped there too and must stay text. */
const BR = /<br ?\/?>/iy;
md.inline.ruler.before("html_inline", "br", (state, silent) => {
  BR.lastIndex = state.pos;
  const m = BR.exec(state.src);
  if (!m) return false;
  if (!silent) state.push("html_inline", "", 0).content = "<br>";
  state.pos += m[0].length;
  return true;
});

/** GitHub-shaped allow-list (per research: string-in/string-out, no hooks). */
const SANITIZE = {
  ALLOWED_TAGS: [
    "table", "thead", "tbody", "tr", "th", "td",
    "p", "strong", "em", "del", "code", "a", "br", "span",
  ],
  ALLOWED_ATTR: ["href", "align"],
  ALLOW_DATA_ATTR: false,
};

/** Where each rendered table sits in the document. Kept on the DOM rather than
 *  in the widget instance because the DOM outlives the instance: every
 *  keystroke builds a new widget, and `updateDOM` hands the old DOM back. */
const tables = new WeakMap<HTMLElement, { src: string; from: number }>();

export class TableWidget extends WidgetType {
  constructor(readonly src: string, readonly from: number) {
    super();
  }
  eq(other: TableWidget) {
    return other.src === this.src && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const div = document.createElement("div");
    div.className = "lp-table";
    div.innerHTML = DOMPurify.sanitize(md.render(this.src), SANITIZE);
    tables.set(div, { src: this.src, from: this.from });
    bindTable(div, view);
    return div;
  }
  /** Called with the DOM of the previous instance. While a cell is being
   *  edited the DOM is left exactly as it is — re-rendering it would replace
   *  the element the caret lives in, and typing would break after one
   *  character (#13). Unless the change was not the cell's own: then the edit
   *  ends and the table renders what the buffer now holds. */
  updateDOM(dom: HTMLElement, view: EditorView) {
    tables.set(dom, { src: this.src, from: this.from });
    if (editing && dom.contains(editing.cell) && liveCell(view)) return true;
    dom.innerHTML = DOMPurify.sanitize(md.render(this.src), SANITIZE);
    return true;
  }
  /** Everything inside is ours: the cell is an editable island, and a keystroke
   *  in it must not reach the editor's keymap. */
  ignoreEvent() {
    return true;
  }
}

/** [row, col] of a rendered cell, header = row 0. */
function coords(cell: Element): [number, number] {
  const row = cell.parentElement as HTMLTableRowElement | null;
  if (!row) return [0, 0];
  const col = Array.prototype.indexOf.call(row.children, cell);
  const inHead = row.parentElement?.tagName === "THEAD" || cell.tagName === "TH";
  if (inHead) return [0, col];
  const body = row.parentElement;
  const index = body ? Array.prototype.indexOf.call(body.children, row) : 0;
  return [index + 1, col];
}

/** The cell currently showing its source, if any. The rebuild check reads
 *  this rather than document.activeElement: it is our own state, it survives
 *  an environment that does not implement focus for editable islands, and it
 *  says what we actually mean. `text` is what the buffer holds at `range` as
 *  far as the cell knows — every change the cell makes updates both BEFORE it
 *  is dispatched, so a mismatch means somebody else changed the buffer. */
type OpenCell = {
  cell: HTMLTableCellElement;
  view: EditorView;
  range: { from: number; to: number };
  text: string;
  div: HTMLElement;
  tools: HTMLElement;
};
let editing: OpenCell | null = null;

/** A row/column edit of a table's source at `from`. */
type TableEdit = (src: string, from: number) => ChangeSpec;

/** The open cell in `view`, if the buffer still holds what it shows. A change
 *  the cell did not make — an agent's write reloading the file, a tab switch
 *  swapping the document — ends the edit instead, so the next keystroke can
 *  never land on offsets that now belong to someone else's text. */
function liveCell(view: EditorView): OpenCell | null {
  const open = editing;
  if (open?.view !== view) return null;
  const { from, to } = open.range;
  const doc = view.state.doc;
  if (open.cell.isConnected && to <= doc.length && doc.sliceString(from, to) === open.text) {
    return open;
  }
  endEdit(view);
  return null;
}

/** WebKit takes contenteditable="plaintext-only", which keeps pasted markup
 *  out; elsewhere the value does not stick and plain editable has to do.
 *  Probed on first use, not at import: this module is loaded by headless tests
 *  where there is no document at all. */
let plaintextOnly: boolean | null = null;
function editableValue(): string {
  if (plaintextOnly === null) {
    const probe = document.createElement("div");
    probe.setAttribute("contenteditable", "plaintext-only");
    plaintextOnly = probe.contentEditable === "plaintext-only";
  }
  return plaintextOnly ? "plaintext-only" : "true";
}

function bindTable(div: HTMLElement, view: EditorView) {
  div.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement | null;
    // ⌘-click follows a link, here as everywhere else (#14). The app opens it:
    // relative links have to be resolved against the file's directory.
    const link = e.metaKey ? target?.closest?.("a[href]") : null;
    if (link) {
      e.preventDefault();
      div.dispatchEvent(
        new CustomEvent("simplemd-link", {
          bubbles: true,
          detail: link.getAttribute("href"),
        }),
      );
      return;
    }
    const cell = target?.closest?.("th, td") as HTMLTableCellElement | null;
    if (!cell) return;
    if (cell === editing?.cell) return; // already source: let the caret move normally
    e.preventDefault();
    beginEdit(cell, view);
  });
  // A rendered link must never navigate the app's own webview.
  div.addEventListener("click", (e) => {
    if ((e.target as HTMLElement | null)?.closest?.("a[href]")) e.preventDefault();
  });
}

/** Show one cell's raw source and let it be typed into. The table keeps its
 *  shape; every other cell stays rendered. The CM selection is deliberately NOT
 *  moved into the table — that is what would flip the whole thing to source. */
function beginEdit(cell: HTMLTableCellElement, view: EditorView) {
  const div = cell.closest(".lp-table") as HTMLElement | null;
  const table = div && tables.get(div);
  if (!div || !table) return;

  const [row, col] = coords(cell);
  const range = cellRange(table.src, table.from, row, col);
  if (range.to > view.state.doc.length) return;

  endEdit(view); // commit whatever cell was open before this one
  const tools = addTools(view, div, row, col);
  const text = view.state.doc.sliceString(range.from, range.to);
  const open: OpenCell = { cell, view, range, text, div, tools };
  editing = open;
  cell.textContent = text;
  cell.setAttribute("contenteditable", editableValue());
  cell.classList.add("lp-cell-edit");
  cell.focus();
  const end = cell.textContent.length;
  selectIn(cell, end, end);
  placeTools(open);

  cell.oninput = () => {
    if (liveCell(view) !== open) return;
    write(open, cell.textContent ?? "", ...cellSelection(cell));
  };
  // Focus moving onto the cell's own controls (VoiceOver moves it there) must
  // not close the cell; moving anywhere else does.
  const leave = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to !== cell && !tools.contains(to)) endEdit(view);
  };
  cell.onblur = leave;
  tools.addEventListener("focusout", leave);
  cell.onkeydown = (e) => {
    const key = e.key.toLowerCase();
    if (e.metaKey && key === "z") {
      // CM's keymap never sees a key typed in here, and the app has no native
      // Undo item (menu.rs), so without this ⌘Z is dead in a cell.
      e.preventDefault();
      history(open, e.shiftKey ? redo : undo);
    } else if (e.metaKey && key === "a") {
      e.preventDefault();
      selectIn(cell, 0, (cell.textContent ?? "").length);
    } else if (e.key === "Enter") {
      e.preventDefault(); // a newline cannot live in a GFM cell
      endEdit(view);
      view.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      endEdit(view);
      view.focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const cells = [...div.querySelectorAll<HTMLTableCellElement>("th, td")];
      const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
      endEdit(view);
      if (next) beginEdit(next, view);
      else view.focus();
    }
  };
}

/** Put `text` into the open cell's source range — one targeted change. A bare
 *  pipe is escaped on the way in; whenever the result differs from what the
 *  cell shows, the cell is given it, selection shifted, so it keeps showing
 *  exactly its source. */
function write(
  open: OpenCell,
  text: string,
  anchor: number,
  head: number,
  spec: TransactionSpec = { userEvent: "input.type" },
) {
  const insert = escapeCell(text);
  const { from, to } = open.range;
  open.range = { from, to: from + insert.length };
  open.text = insert;
  open.view.dispatch({
    ...spec,
    changes: { from, to, insert },
    // No selection in the spec: the cursor stays where the reader left it in
    // the document, and the reveal predicate leaves the table rendered.
  });
  if (insert !== open.cell.textContent) {
    open.cell.textContent = insert;
    const escaped = (n: number) => escapeCell(text.slice(0, n)).length;
    selectIn(open.cell, escaped(anchor), escaped(head));
  }
  placeTools(open);
}

/** Is a table cell open for editing in `view`? One the buffer has changed
 *  under is closed on the way but still counts — the keystroke was aimed at
 *  it. One whose document was swapped out (a tab switch) does not. */
export function cellOpen(view: EditorView): boolean {
  const shown = editing?.view === view && editing.cell.isConnected;
  liveCell(view);
  return shown;
}

/** Run a format command on the open cell instead of the document (#18). `make`
 *  sees a state holding only the cell's text and selection, so the pure
 *  commands in format.ts apply unchanged. False when no cell is open. */
export function formatCell(
  view: EditorView,
  make: (state: EditorState) => TransactionSpec,
): boolean {
  if (!cellOpen(view)) return false;
  const open = editing; // cellOpen leaves it set only while it is live
  if (!open) return true;
  const text = open.cell.textContent ?? "";
  const [anchor, head] = cellSelection(open.cell);
  const local = EditorState.create({ doc: text, selection: EditorSelection.single(anchor, head) });
  const { state } = local.update(make(local));
  const sel = state.selection.main;
  // Its own undo step: an untyped change would otherwise join the typing before it.
  write(open, state.doc.toString(), sel.anchor, sel.head, {
    annotations: isolateHistory.of("full"),
  });
  return true;
}

/** ⌘Z / ⇧⌘Z in a cell run the document's own history — one undo stack. A step
 *  confined to this cell reloads it in place; any other step closes it and
 *  hands the editor back, so nothing changes out of sight while the cell has
 *  the keys. */
function history(open: OpenCell, command: StateCommand) {
  const { view, range } = open;
  if (liveCell(view) !== open) {
    view.focus(); // the buffer changed under the cell: it is closed now
    return;
  }
  const snapshot = view.scrollSnapshot();
  let inside = true;
  let caret = range.to;
  const ran = command({
    state: view.state,
    dispatch: (tr) => {
      tr.changes.iterChangedRanges((fromA, toA, _fromB, toB) => {
        if (fromA < range.from || toA > range.to) inside = false;
        caret = toB;
      });
      if (inside) {
        const from = tr.changes.mapPos(range.from, -1);
        const to = tr.changes.mapPos(range.to, 1);
        open.range = { from, to };
        open.text = tr.newDoc.sliceString(from, to);
      }
      view.dispatch(tr);
    },
  });
  if (!ran) return;
  if (!inside) {
    endEdit(view);
    view.focus();
    return;
  }
  // History scrolls to the editor's own cursor, which is outside the table.
  view.dispatch({ effects: snapshot });
  open.cell.textContent = open.text;
  selectIn(open.cell, caret - open.range.from, caret - open.range.from);
  placeTools(open);
}

/** The row and column controls on the open cell (#18). They act on mousedown
 *  with the default prevented: letting focus move to a button would end the
 *  edit before the button ran. No delete on the header row (GFM needs one) or
 *  on a table's only column (it would stop being a table). */
function addTools(view: EditorView, div: HTMLElement, row: number, col: number) {
  const tools = document.createElement("div");
  tools.className = "lp-table-tools";
  const tool = (label: string, kind: string, edit: TableEdit, open: [number, number] | null) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "lp-tool";
    b.dataset.kind = kind;
    b.textContent = kind.startsWith("add") ? "+" : "−";
    b.title = label;
    b.setAttribute("aria-label", label);
    const act = () => reshape(view, div, edit, open);
    b.onmousedown = (e) => {
      e.preventDefault();
      act();
    };
    // A click with no mouse press behind it (detail 0) is VoiceOver or a key.
    b.onclick = (e) => {
      if (e.detail === 0) act();
    };
    tools.append(b);
  };
  const columns = div.querySelector("tr")?.children.length ?? 0;
  tool("Add row below", "add-row", (s, f) => insertRow(s, f, row), [row + 1, col]);
  tool("Add column right", "add-col", (s, f) => insertColumn(s, f, col), [row, col + 1]);
  if (row > 0) tool("Delete row", "del-row", (s, f) => deleteRow(s, f, row), null);
  if (columns > 1) tool("Delete column", "del-col", (s, f) => deleteColumn(s, f, col), null);
  div.append(tools);
  return tools;
}

/** Pin each control to its edge: add-row on the cell's bottom border, add-col
 *  on its right, delete-row on the table's left border at the cell's row,
 *  delete-col on its top at the cell's column. Positions are inside the
 *  scrolling wrapper, so a wide table's controls scroll with it. Re-run
 *  whenever the cell's text, and so possibly its size, changes. */
function placeTools({ cell, div, tools }: OpenCell) {
  const box = div.getBoundingClientRect();
  const cellBox = cell.getBoundingClientRect();
  const tableBox = (cell.closest("table") ?? cell).getBoundingClientRect();
  const midX = cellBox.left + cellBox.width / 2;
  const midY = cellBox.top + cellBox.height / 2;
  const spots: Record<string, [number, number]> = {
    "add-row": [midX, cellBox.bottom],
    "add-col": [cellBox.right, midY],
    "del-row": [tableBox.left, midY],
    "del-col": [midX, tableBox.top],
  };
  for (const b of tools.children as HTMLCollectionOf<HTMLElement>) {
    const [x, y] = spots[b.dataset.kind ?? ""];
    b.style.left = `${x - box.left + div.scrollLeft}px`;
    b.style.top = `${y - box.top + div.scrollTop}px`;
  }
}

/** Apply a row/column edit, then open the cell at `target` in the re-rendered
 *  table, or hand the editor back when there is none (a delete). */
function reshape(
  view: EditorView,
  div: HTMLElement,
  edit: TableEdit,
  target: [number, number] | null,
) {
  const table = tables.get(div);
  if (!table) return;
  endEdit(view);
  // Park the editor's cursor just below the table first. Undo restores the
  // selection from before a change and scrolls to it — that should be here,
  // not wherever the cursor was left before the reader clicked into the table.
  const end = table.from + table.src.length;
  if (end < view.state.doc.length) view.dispatch({ selection: { anchor: end + 1 } });
  view.dispatch({
    changes: edit(table.src, table.from),
    annotations: isolateHistory.of("full"),
  });
  if (!target) {
    view.focus();
    return;
  }
  const next = [...view.dom.querySelectorAll<HTMLElement>(".lp-table")].find(
    (d) => tables.get(d)?.from === table.from,
  );
  const cell = next?.querySelectorAll("tr")[target[0]]?.children[target[1]];
  if (cell) beginEdit(cell as HTMLTableCellElement, view);
}

/** Hand the cell back to the renderer. */
function endEdit(view: EditorView) {
  if (!editing) return;
  const { cell, tools } = editing;
  editing = null;
  tools.remove();
  cell.oninput = null;
  cell.onblur = null;
  cell.onkeydown = null;
  cell.removeAttribute("contenteditable");
  cell.classList.remove("lp-cell-edit");
  const div = cell.closest(".lp-table") as HTMLElement | null;
  const table = div && tables.get(div);
  if (!div || !table) return;
  const [row, col] = coords(cell);
  const range = cellRange(table.src, table.from, row, col);
  const text = view.state.doc.sliceString(
    Math.min(range.from, view.state.doc.length),
    Math.min(range.to, view.state.doc.length),
  );
  cell.innerHTML = DOMPurify.sanitize(md.renderInline(text), SANITIZE);
}

/** [anchor, head] of the page selection as offsets into `el`'s text — the end
 *  of the text when the selection is somewhere else. */
function cellSelection(el: HTMLElement): [number, number] {
  const doc = el.ownerDocument;
  const sel = doc.getSelection?.();
  if (!sel?.anchorNode || !sel.focusNode || !el.contains(sel.anchorNode)) {
    const end = (el.textContent ?? "").length;
    return [end, end];
  }
  const offset = (node: Node, at: number) => {
    const r = doc.createRange();
    r.setStart(el, 0);
    r.setEnd(node, at);
    return r.toString().length;
  };
  return [offset(sel.anchorNode, sel.anchorOffset), offset(sel.focusNode, sel.focusOffset)];
}

/** Select [anchor, head] of `el`'s text: one text node once normalized (a
 *  paste can split it), or none when the cell is empty. */
function selectIn(el: HTMLElement, anchor: number, head: number) {
  const sel = el.ownerDocument.getSelection?.();
  if (!sel) return;
  el.normalize();
  const node = el.firstChild ?? el;
  sel.setBaseAndExtent(node, anchor, node, head);
}

export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly markerFrom: number, readonly markerTo: number) {
    super();
  }
  eq(other: CheckboxWidget) {
    return (
      other.checked === this.checked &&
      other.markerFrom === this.markerFrom &&
      other.markerTo === this.markerTo
    );
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = `lp-checkbox${this.checked ? " lp-checked" : ""}`;
    box.textContent = this.checked ? "☑" : "☐";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.onmousedown = (e) => {
      // preventDefault: the click must NOT move the cursor (Obsidian's
      // documented cursor-jump bug) — only toggle the marker text.
      e.preventDefault();
      const spec = toggleTaskSpec(view.state, this.markerFrom, this.markerTo);
      if (spec) view.dispatch(spec);
    };
    return box;
  }
  ignoreEvent(e: Event) {
    return e.type === "mousedown"; // we handle it; CM must not.
  }
}
