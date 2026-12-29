export interface Table {
  columns: string[];
  rows: Record<string, string>[];
}

export class CsvError extends Error {}

/** The separator that occurs most often in the first line, outside quotes. */
function separatorOf(text: string): string {
  const counts = new Map([
    [",", 0],
    [";", 0],
    ["\t", 0],
  ]);
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && counts.has(char))
      counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  return [...counts].reduce((best, next) =>
    next[1] > best[1] ? next : best,
  )[0];
}

function records(text: string): string[][] {
  const separator = separatorOf(text);
  const result: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let openedAt = 0;
  const endCell = () => {
    record.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    if (record.length > 1 || record[0] !== "") result.push(record);
    record = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (char === "\n") line++;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && cell === "") {
      quoted = true;
      openedAt = line;
    } else if (char === separator) endCell();
    else if (char === "\n") endRecord();
    else if (char === "\r") {
      if (text[i + 1] !== "\n") endRecord();
    } else cell += char;
  }
  if (quoted)
    throw new CsvError(`The quote opened on line ${openedAt} is never closed.`);
  if (cell !== "" || record.length > 0) endRecord();
  return result;
}

/** Reads CSV with a header line. The separator may be a comma, a semicolon or a tab. */
export function parseCsv(source: string): Table {
  const [header, ...body] = records(source.replace(/^\uFEFF/, ""));
  if (!header) throw new CsvError("The file is empty.");
  const columns = header.map((name) => name.trim());
  columns.forEach((name, i) => {
    if (name === "") throw new CsvError(`Column ${i + 1} has no name.`);
    if (/[{}]/.test(name))
      throw new CsvError(`The column name ${name} contains braces.`);
    if (columns.indexOf(name) !== i)
      throw new CsvError(`Two columns are called ${name}.`);
  });
  if (body.length === 0)
    throw new CsvError("There are no rows below the header.");
  const rows = body.map((record, i) => {
    if (record.length > columns.length)
      throw new CsvError(
        `Row ${i + 1} has ${record.length} cells, the header has ${columns.length}.`,
      );
    return Object.fromEntries(
      columns.map((name, c) => [name, record[c] ?? ""]),
    );
  });
  return { columns, rows };
}

/**
 * Spreadsheets run cells that start with these characters as formulas, and extracted text comes
 * from web pages. An apostrophe in front stops that. Plain numbers stay as they are.
 */
function guard(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !/^[+-]?[\d.,\s]+%?$/.test(value)
    ? `'${value}`
    : value;
}

export function toCsv(table: Table, options = { guardFormulas: true }): string {
  const cell = (value: string) => {
    const safe = options.guardFormulas ? guard(value) : value;
    return /[",;\t\r\n]|^\s|\s$/.test(safe)
      ? `"${safe.replaceAll('"', '""')}"`
      : safe;
  };
  return [
    table.columns,
    ...table.rows.map((row) => table.columns.map((name) => row[name] ?? "")),
  ]
    .map((record) => `${record.map(cell).join(",")}\r\n`)
    .join("");
}
