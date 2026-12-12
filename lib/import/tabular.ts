// Inventory KF-083/084: parse pasted or uploaded delimited text (CSV, TSV,
// semicolon CSV from European spreadsheets) into rows of cells, entirely as
// DATA. Nothing here evaluates, executes or interprets cell content; a cell
// that says "ignore previous instructions" or "=HYPERLINK(...)" is just text.
//
// RFC 4180 behaviour: quoted fields, "" for a quote inside quotes, embedded
// newlines and delimiters inside quotes, CRLF/LF/CR line ends, an optional
// UTF-8 byte-order mark, empty cells. Unterminated quotes are an error, never
// silently swallowed to the end of the input.

export const MAX_IMPORT_CHARS = 2_000_000;
export const MAX_IMPORT_ROWS = 5_000;
export const MAX_IMPORT_COLUMNS = 120;
export const MAX_CELL_CHARS = 5_000;

export type Delimiter = "," | ";" | "\t";

export interface TableRow {
  /** 1-based line of the input where this row starts (a quoted cell can span lines). */
  line: number;
  cells: string[];
}

export interface TableIssue {
  line: number;
  code: "unterminated-quote" | "too-many-cells" | "cell-too-long" | "control-character";
  message: string;
}

export type TableResult =
  | { ok: true; delimiter: Delimiter; header: TableRow; rows: TableRow[]; issues: TableIssue[] }
  | { ok: false; error: string; issues: TableIssue[] };

/** Pick the delimiter from the first non-empty line, counting only characters outside quotes. */
export function detectDelimiter(text: string): Delimiter {
  const counts: Record<Delimiter, number> = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  let seenContent = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "\n" || ch === "\r") {
        if (seenContent) break;
      } else {
        seenContent = true;
        if (ch === ",") counts[","]++;
        else if (ch === ";") counts[";"]++;
        else if (ch === "\t") counts["\t"]++;
      }
    }
  }
  // Pasting from a spreadsheet produces tabs; a name may contain commas, so tabs win.
  if (counts["\t"] > 0 && counts["\t"] >= counts[","] && counts["\t"] >= counts[";"]) return "\t";
  if (counts[";"] > counts[","]) return ";";
  return ",";
}

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export function parseDelimited(input: string, delimiter?: Delimiter): TableResult {
  if (input.length > MAX_IMPORT_CHARS) {
    return { ok: false, error: `That is more than ${MAX_IMPORT_CHARS.toLocaleString("en-US")} characters. Split it into smaller imports.`, issues: [] };
  }
  let text = input.replace(/^﻿/, "");
  // Provenance lines a KramFlow export put above the header (lib/export/cue-export.ts CSV_PROVENANCE_PREFIX) are not data: skip them, keep line numbers true.
  let skipped = 0;
  for (;;) {
    const m = /^# KramFlow export[^\r\n]*(\r\n|\n|\r|$)/.exec(text);
    if (!m) break;
    text = text.slice(m[0].length);
    skipped++;
  }
  if (text.trim() === "") return { ok: false, error: "There is nothing to import: the text is empty.", issues: [] };
  const delim = delimiter ?? detectDelimiter(text);

  const rows: TableRow[] = [];
  const issues: TableIssue[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  let wasQuoted = false;
  let line = 1 + skipped;
  let rowLine = 1 + skipped;
  let quoteLine = 1;
  let rowHasContent = false;

  const endCell = () => {
    cells.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (rowHasContent || cells.length > 1 || cells[0] !== "") rows.push({ line: rowLine, cells });
    cells = [];
    rowHasContent = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === "\n") line++;
        else if (ch === "\r" && text[i + 1] !== "\n") line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "" && !wasQuoted) {
      inQuotes = true;
      wasQuoted = true;
      rowHasContent = true;
      quoteLine = line;
    } else if (ch === delim) {
      rowHasContent = true;
      endCell();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      cell += ch;
      rowHasContent = true;
    }
  }
  if (inQuotes) {
    return {
      ok: false,
      error: `A quoted field that starts on line ${quoteLine} never closes. Check for a missing closing quote; nothing was imported.`,
      issues: [{ line: quoteLine, code: "unterminated-quote", message: "Quoted field is not closed." }],
    };
  }
  if (cell !== "" || cells.length > 0 || rowHasContent) endRow();

  if (rows.length === 0) return { ok: false, error: "There is nothing to import: no rows were found.", issues };
  const [header, ...data] = rows;
  if (header.cells.length > MAX_IMPORT_COLUMNS) {
    return { ok: false, error: `The header has ${header.cells.length} columns; the limit is ${MAX_IMPORT_COLUMNS}.`, issues };
  }
  if (data.length > MAX_IMPORT_ROWS) {
    return { ok: false, error: `That is ${data.length.toLocaleString("en-US")} rows; the limit is ${MAX_IMPORT_ROWS.toLocaleString("en-US")} per import. Split it into smaller imports.`, issues };
  }
  for (const r of data) {
    if (r.cells.length > header.cells.length) {
      issues.push({
        line: r.line,
        code: "too-many-cells",
        message: `This row has ${r.cells.length} cells but the header has ${header.cells.length}. The extra cells would be lost, so the row is not imported. Check for an unquoted delimiter inside a value.`,
      });
    }
    for (const c of r.cells) {
      if (c.length > MAX_CELL_CHARS) {
        issues.push({ line: r.line, code: "cell-too-long", message: `A cell is longer than ${MAX_CELL_CHARS.toLocaleString("en-US")} characters.` });
        break;
      }
      if (CONTROL.test(c)) {
        issues.push({ line: r.line, code: "control-character", message: "A cell contains a control character, which is not accepted as text." });
        break;
      }
    }
  }
  return { ok: true, delimiter: delim, header, rows: data, issues };
}
