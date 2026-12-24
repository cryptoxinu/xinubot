import { type Range, columnOf, letterOf, parseRange } from '../refs.ts';
import { LIMITS } from '../limits.ts';

/** A name of a sheet in quotes, a text, or a reference that no letter, digit or bracket touches. */
const PIECES =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.\]])(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})(?![\p{L}\p{N}_.(])/gu;

/** The text of a shared formula as it reads some cells further down or to the right. */
export function moved(formula: string, rows: number, columns: number): string {
  if (rows === 0 && columns === 0) return formula;
  return formula.replaceAll(
    PIECES,
    (all, fixedColumn?: string, letters?: string, fixedRow?: string, row?: string) => {
      if (letters === undefined || row === undefined || columnOf(letters) === 0) return all;
      const column = fixedColumn === '$' ? columnOf(letters) : columnOf(letters) + columns;
      const line = fixedRow === '$' ? Number(row) : Number(row) + rows;
      if (column < 1 || column > LIMITS.columns || line < 1 || line > LIMITS.rows) return '#REF!';
      return `${fixedColumn}${letterOf(column)}${fixedRow}${line}`;
    },
  );
}

export type PlainFn = 'SUM' | 'AVERAGE' | 'COUNT' | 'MIN' | 'MAX';
export type Area =
  { sheet: string | null; range: Range } | { table: string; column: string } | { number: string };

const CALL = /^\+?(SUM|AVERAGE|COUNT|MIN|MAX)\(([^()]*)\)$/i;
const AREA =
  /^(?:(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!)?(\$?[A-Za-z]{0,3}\$?\d{0,7}(?::\$?[A-Za-z]{0,3}\$?\d{0,7})?)$/u;
const COLUMN = /^([\p{L}_][\p{L}\p{N}_.]*)\[([^\][#@']+)\]$/u;

/** A formula that only adds, counts or compares ranges of the same workbook. Null for every other. */
export function plainCall(formula: string): { fn: PlainFn; areas: Area[] } | null {
  const m = CALL.exec(formula.trim());
  if (m === null) return null;
  const areas: Area[] = [];
  for (const piece of argumentsOf(m[2] ?? '')) {
    const text = piece.trim();
    const column = COLUMN.exec(text);
    const area = AREA.exec(text);
    const range = area === null ? null : parseRange(area[3] ?? '');
    if (/^-?\d+(?:\.\d+)?$/.test(text)) areas.push({ number: text });
    else if (column !== null) areas.push({ table: column[1] ?? '', column: column[2] ?? '' });
    else if (area !== null && range !== null)
      areas.push({ sheet: area[1]?.replaceAll("''", "'") ?? area[2] ?? null, range });
    else return null;
  }
  return areas.length === 0 ? null : { fn: (m[1] ?? '').toUpperCase() as PlainFn, areas };
}

/** Parted by commas, but not by one in the name of a sheet. */
const argumentsOf = (text: string): string[] => text.match(/(?:'(?:[^']|'')*'|\[[^\]]*\]|[^,'[])+/g) ?? [];
