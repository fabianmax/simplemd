/** Mapping a rendered table cell back to its source offset.
 *
 *  The rendered table is a block widget, so a click inside it has to be
 *  translated by hand — without this, clicking a table does nothing at all and
 *  the source never reveals (#2). Pure and line-based: GFM cells cannot contain
 *  a newline, so row N of the rendered table is one source line. */
import type { ChangeSpec } from "@codemirror/state";

/** Cell boundaries of one table row, as [start, end] offsets into `line`.
 *  Pipes inside inline code or escaped with a backslash do not split a cell —
 *  the same two exceptions GFM makes. */
export function splitRow(line: string): Array<[number, number]> {
  const cells: Array<[number, number]> = [];
  let start = 0;
  let code = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") code = !code;
    else if (c === "|" && !code) {
      cells.push([start, i]);
      start = i + 1;
    }
  }
  cells.push([start, line.length]);
  // A leading pipe opens the row rather than an empty first cell; a trailing
  // one closes it. Both are optional in GFM, hence the emptiness test.
  if (cells.length > 1 && line.slice(0, cells[0][1]).trim() === "") cells.shift();
  if (cells.length > 1 && line.slice(cells[cells.length - 1][0]).trim() === "") cells.pop();
  return cells;
}

/** Source line of rendered row `row`, header = row 0. Line 1 is the delimiter
 *  row — it renders as nothing, so every body row is one line further down. */
const lineOf = (row: number) => (row === 0 ? 0 : row + 1);

/** Offset of the start of each line of `lines`. */
function lineStarts(lines: string[]): number[] {
  let offset = 0;
  return lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
}

/** Document range of the TEXT in rendered cell (row, col), padding excluded —
 *  row 0 is the header, `from` is the table node's start. Out-of-range
 *  coordinates clamp rather than fail: the caller is a mouse event, not a
 *  parser. */
export function cellRange(
  src: string,
  from: number,
  row: number,
  col: number,
): { from: number; to: number } {
  const lines = src.split("\n");
  const target = Math.min(lineOf(row), lines.length - 1);
  const offset = from + lineStarts(lines)[target];
  const line = lines[target];
  const cells = splitRow(line);
  if (!cells.length) return { from: offset, to: offset };
  const [cellStart, cellEnd] = cells[Math.min(col, cells.length - 1)];
  const text = line.slice(cellStart, cellEnd);
  if (text.trim() === "") {
    // A blank cell has no text to span; trimming both ends would cross over.
    const pos = offset + cellStart + Math.min(1, text.length);
    return { from: pos, to: pos };
  }
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  return { from: offset + cellStart + lead, to: offset + cellEnd - trail };
}

/** Where the text of a cell starts. */
export function cellPos(src: string, from: number, row: number, col: number): number {
  return cellRange(src, from, row, col).from;
}

/** A bare pipe would split the row, so it is escaped on the way into the
 *  source; one that is already escaped is left alone rather than doubled. A
 *  newline cannot live in a GFM cell either — pasted ones become spaces. */
export function escapeCell(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/(^|[^\\])\|/g, "$1\\|");
}

// --- rows and columns (#18) ---------------------------------------------------
// Each edit is a targeted change to the table's source: existing cells are
// never re-padded, so the agent's next diff shows only the row or column the
// reader touched. `row`/`col` are rendered coordinates, header = row 0.

/** An empty row below rendered row `row` (below the header: first in the
 *  body). It is that row with every cell blanked to spaces, so the pipe style
 *  and the widths of an aligned table carry over. A blank row needs its outer
 *  pipes, though: "  |  " reads as one empty cell behind an opening pipe. */
export function insertRow(src: string, from: number, row: number): ChangeSpec {
  const lines = src.split("\n");
  const template = lines[Math.min(lineOf(row), lines.length - 1)];
  let blank = template;
  for (const [s, e] of splitRow(template)) {
    blank = blank.slice(0, s) + " ".repeat(e - s) + blank.slice(e);
  }
  if (!template.trimStart().startsWith("|")) blank = "|" + blank;
  if (!/(^|[^\\])\|\s*$/.test(template)) blank += "|";
  const after = Math.min(row === 0 ? 1 : lineOf(row), lines.length - 1);
  const pos = from + lineStarts(lines)[after] + lines[after].length;
  return { from: pos, insert: "\n" + blank };
}

/** Remove body row `row` (>= 1) with the newline before it. */
export function deleteRow(src: string, from: number, row: number): ChangeSpec {
  const lines = src.split("\n");
  const line = lineOf(row);
  const start = from + lineStarts(lines)[line];
  return { from: start - 1, to: start + lines[line].length };
}

/** An empty column right of `col`: one cell of the same width on every line,
 *  `---` in the delimiter row, so an aligned table stays aligned. Appended to a
 *  row without a closing pipe, it brings one: a trailing blank cell with none
 *  is trimmed away, and the header would stop matching the delimiter row. */
export function insertColumn(src: string, from: number, col: number): ChangeSpec[] {
  const lines = src.split("\n");
  const starts = lineStarts(lines);
  return lines.map((line, i) => {
    const cell = i === 1 ? " --- " : "     ";
    const cells = splitRow(line);
    // A row shorter than the header takes the new cell at its end.
    const [, end] = cells[Math.min(col, cells.length - 1)];
    return line[end] === "|"
      ? { from: from + starts[i] + end + 1, insert: cell + "|" }
      : { from: from + starts[i] + end, insert: "|" + cell + "|" };
  });
}

/** Remove column `col` from every line: the cell and one pipe beside it —
 *  unless that pipe is the line's last, which happens when a two-column table
 *  has no outer pipes: "a" over "--" is a setext heading, "a |" over "--|" is
 *  still a table. A row too short to have the column is left alone. */
export function deleteColumn(src: string, from: number, col: number): ChangeSpec[] {
  const lines = src.split("\n");
  const starts = lineStarts(lines);
  return lines.flatMap((line, i) => {
    const cells = splitRow(line);
    if (col >= cells.length) return [];
    const [s, e] = cells[col];
    const base = from + starts[i];
    const pipe = line[e] === "|" ? e : line[s - 1] === "|" ? s - 1 : -1;
    const lastPipe = line.indexOf("|") === line.lastIndexOf("|");
    if (pipe < 0 || lastPipe) return [{ from: base + s, to: base + e }];
    return [{ from: base + Math.min(s, pipe), to: base + Math.max(e, pipe + 1) }];
  });
}
