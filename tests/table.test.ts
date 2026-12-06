/** Rendered table cell -> source offset (#2), and row/column edits (#18). */
import { describe, it, expect } from "vitest";
import { EditorState, type ChangeSpec } from "@codemirror/state";
import {
  splitRow,
  cellPos,
  cellRange,
  insertRow,
  deleteRow,
  insertColumn,
  deleteColumn,
} from "../src/editor/live-preview/table";

const SRC = "| name | note |\n| --- | --- |\n| a | first |\n| b | second |";

describe("splitRow", () => {
  it("drops the opening and closing pipes", () => {
    expect(splitRow("| a | b |").map(([f, t]) => "| a | b |".slice(f, t))).toEqual([
      " a ",
      " b ",
    ]);
  });
  it("keeps rows written without outer pipes", () => {
    expect(splitRow("a | b").map(([f, t]) => "a | b".slice(f, t))).toEqual(["a ", " b"]);
  });
  it("keeps empty cells", () => {
    expect(splitRow("| a |  | c |").length).toBe(3);
  });
  it("does not split on an escaped pipe or one inside code", () => {
    expect(splitRow("| a \\| b | `x | y` |").length).toBe(2);
  });
});

describe("cellPos", () => {
  const at = (row: number, col: number) => SRC.slice(cellPos(SRC, 0, row, col));

  it("lands on the header text", () => {
    expect(at(0, 0).startsWith("name")).toBe(true);
    expect(at(0, 1).startsWith("note")).toBe(true);
  });
  it("skips the delimiter row when counting body rows", () => {
    expect(at(1, 0).startsWith("a |")).toBe(true);
    expect(at(2, 1).startsWith("second")).toBe(true);
  });
  it("offsets by the table's document position", () => {
    expect(cellPos(SRC, 100, 1, 0)).toBe(cellPos(SRC, 0, 1, 0) + 100);
  });
  it("puts a blank cell's text after its first space, never an inverted range (#18)", () => {
    expect(cellRange("| h | i |\n|---|---|\n|   |   |", 0, 1, 1)).toEqual({ from: 26, to: 26 });
  });

  it("clamps coordinates that do not exist", () => {
    expect(cellPos(SRC, 0, 99, 99)).toBeLessThanOrEqual(SRC.length);
    expect(cellPos(SRC, 0, 99, 99)).toBeGreaterThan(0);
  });
});

/** Apply a table edit to a document holding the table at `from`. */
const apply = (doc: string, changes: ChangeSpec) =>
  EditorState.create({ doc }).update({ changes }).state.doc.toString();

describe("insertRow", () => {
  it("copies the pipes and widths of the row it goes under, blanked", () => {
    const src = "| name | note |\n| ---- | ---- |\n| a    | b    |";
    expect(apply(src, insertRow(src, 0, 1))).toBe(src + "\n|      |      |");
  });

  it("below the header goes after the delimiter row", () => {
    const src = "| h | i |\n|---|:-:|\n| 1 | 2 |";
    expect(apply(src, insertRow(src, 0, 0))).toBe("| h | i |\n|---|:-:|\n|   |   |\n| 1 | 2 |");
  });

  it("gives a blank row in a table without outer pipes its pipes", () => {
    // "  |  " would read as one empty cell behind an opening pipe.
    const src = "a | b\n--|--\n1 | 2";
    expect(apply(src, insertRow(src, 0, 1))).toBe(src + "\n|  |  |");
  });

  it("blanks an escaped pipe with its cell instead of splitting on it", () => {
    const src = "| a | c |\n|---|---|\n| x\\|y | z |";
    expect(apply(src, insertRow(src, 0, 1))).toBe(src + "\n|      |   |");
  });

  it("lands at the table's position in the document", () => {
    const src = "| a |\n|---|\n| 1 |";
    const doc = "text\n\n" + src + "\n\ntail";
    expect(apply(doc, insertRow(src, 6, 1))).toBe("text\n\n" + src + "\n|   |\n\ntail");
  });
});

describe("deleteRow", () => {
  const src = "| a |\n|---|\n| 1 |\n| 2 |";
  it("removes a body row and nothing else", () => {
    expect(apply(src, deleteRow(src, 0, 1))).toBe("| a |\n|---|\n| 2 |");
  });
  it("removes the last row without leaving a blank line", () => {
    expect(apply(src, deleteRow(src, 0, 2))).toBe("| a |\n|---|\n| 1 |");
  });
  it("works the same without outer pipes", () => {
    const bare = "a | b\n--|--\n1 | 2\n3 | 4";
    expect(apply(bare, deleteRow(bare, 0, 1))).toBe("a | b\n--|--\n3 | 4");
  });
});

describe("insertColumn", () => {
  it("adds a cell of one width to every line, --- in the delimiter", () => {
    const src = "| a | b |\n|:--|--:|\n| 1 | 2 |";
    expect(apply(src, insertColumn(src, 0, 0))).toBe(
      "| a |     | b |\n|:--| --- |--:|\n| 1 |     | 2 |",
    );
  });

  it("after the last column of a row without a closing pipe, closes it", () => {
    // Without the closing pipe the blank cell is trimmed away and the header
    // no longer matches the delimiter row: not a table any more.
    const src = "a | b\n--|--\n1 | 2";
    expect(apply(src, insertColumn(src, 0, 1))).toBe(
      "a | b|     |\n--|--| --- |\n1 | 2|     |",
    );
  });

  it("does not split a cell on a pipe inside code", () => {
    const src = "| `a|b` | c |\n|---|---|\n| 1 | 2 |";
    expect(apply(src, insertColumn(src, 0, 0))).toBe(
      "| `a|b` |     | c |\n|---| --- |---|\n| 1 |     | 2 |",
    );
  });

  it("appends to a row that is shorter than the header", () => {
    const src = "| a | b |\n|---|---|\n| 1 |";
    expect(apply(src, insertColumn(src, 0, 1))).toBe(
      "| a | b |     |\n|---|---| --- |\n| 1 |     |",
    );
  });
});

describe("deleteColumn", () => {
  const src = "| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |";
  it("removes the cell and its alignment from every line", () => {
    expect(apply(src, deleteColumn(src, 0, 1))).toBe("| a | c |\n|:--|--:|\n| 1 | 3 |");
  });
  it("removes the last column, keeping the closing pipe", () => {
    expect(apply(src, deleteColumn(src, 0, 2))).toBe("| a | b |\n|:--|:-:|\n| 1 | 2 |");
  });
  it("does not split on escaped pipes or pipes inside code", () => {
    const tricky = "| `a|b` | c\\|d | e |\n|---|---|---|\n| 1 | 2 | 3 |";
    expect(apply(tricky, deleteColumn(tricky, 0, 1))).toBe("| `a|b` | e |\n|---|---|\n| 1 | 3 |");
  });
  it("keeps a pipe on every line when no outer pipes are left to carry it", () => {
    // "a" over "--" is a setext heading, not a one-column table.
    const bare = "a | b\n--|--\n1 | 2";
    expect(apply(bare, deleteColumn(bare, 0, 1))).toBe("a |\n--|\n1 |");
    expect(apply(bare, deleteColumn(bare, 0, 0))).toBe("| b\n|--\n| 2");
  });
  it("leaves a row that is too short for the column alone", () => {
    const short = "| a | b |\n|---|---|\n| 1 |";
    expect(apply(short, deleteColumn(short, 0, 1))).toBe("| a |\n|---|\n| 1 |");
  });
});
