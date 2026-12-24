import { basename, extname } from 'node:path';
import { folded } from '../paths/sensitive.ts';

/** A document that is read by people, and that nothing on the Mac runs or takes as instructions. */
const DOCUMENTS = new Set(['.txt', '.md', '.csv', '.tsv']);
const TABLES = new Set(['.csv', '.tsv']);
/** Read by an agent as what to do, also with a word in the middle, as `CLAUDE.local.md`. */
const INSTRUCTIONS = /^(?:agents|claude|gemini|skill)(?:\..*)?\.md$/;
/** Text files whose lines a build runs, or whose lines name what is installed. */
const RUN_BY_A_BUILD = /^(?:cmakelists|(?:.*[-_.])?(?:requirements|constraints)(?:[-_.].*)?)\.txt$/;
const ANY_EXECUTE = 0o111;

export interface Written {
  /** The real path. */
  path: string;
  /** What stands there now, or null for a new file. */
  before: { data: Uint8Array; mode: number } | null;
  next: Uint8Array;
  /** Whether anything in this context was written by others. */
  untrusted: boolean;
}

/**
 * Whether an earlier version is kept of this file, so that the change needs no question (R-155). What is started later,
 * or read later as an instruction, would do its harm before anybody takes the change back.
 */
export function isPlainDocument({ path, before, next, untrusted }: Written): boolean {
  const whole = folded(path);
  const name = basename(whole);
  const kind = extname(name);
  if (!DOCUMENTS.has(kind) || INSTRUCTIONS.test(name) || RUN_BY_A_BUILD.test(name)) return false;
  if (whole.split('/').some((part) => part.startsWith('.'))) return false;
  if (before !== null && (before.mode & ANY_EXECUTE) !== 0) return false;
  const [was, is] = [textOf(before?.data), textOf(next)];
  if (was.startsWith('#!') || is.startsWith('#!')) return false;
  return !(untrusted && TABLES.has(kind) && gainsFormula(was, is));
}

/** The decoder drops the mark of the byte order, which would hide what the file begins with. */
const textOf = (data: Uint8Array | undefined): string => new TextDecoder().decode(data);

/** What a spreadsheet counts as the beginning of a formula. */
const FORMULA = /^[=+\-@]/;
const NUMBER = /^[+-]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:e[+-]?\d+)?$/i;

const BETWEEN_CELLS = /[,;\t\r\n]/g;
/** A first line that names another sign between the cells, for one spreadsheet program. */
const OWN_SIGN = /^[\s"]*sep=/i;

/** Whether a cell of the new table is a formula, or part of one, that the old table did not have. */
function gainsFormula(was: string, is: string): boolean {
  if (OWN_SIGN.test(is.normalize('NFKC'))) return true;
  const there = new Map<string, number>();
  for (const f of formulas(was)) there.set(f, (there.get(f) ?? 0) + 1);
  for (const f of formulas(is)) {
    const left = there.get(f) ?? 0;
    if (left === 0) return true;
    there.set(f, left - 1);
  }
  return false;
}

/**
 * Each formula with the rest of its row, as programs disagree about where a cell ends: a comma, a semicolon and a tab all
 * count, inside quotes too. The wide signs of Asian keyboards count as the plain ones.
 */
function* formulas(table: string): Generator<string> {
  for (const row of rowsOf(table.normalize('NFKC')))
    for (const start of [0, ...[...row.matchAll(BETWEEN_CELLS)].map((m) => m.index + 1)]) {
      const rest = row.slice(start).replace(/^[\s"'\p{C}]+/u, '');
      const cell = (/^[^,;\t\r\n"]*/.exec(rest)?.[0] ?? '').trim();
      if (FORMULA.test(cell) && !NUMBER.test(cell)) yield rest;
    }
}

/** The rows, where a line break inside quotes ends none. */
function* rowsOf(table: string): Generator<string> {
  let row = '';
  for (const line of table.split(/\r\n|[\r\n]/)) {
    row = row === '' ? line : `${row}\n${line}`;
    if ((row.split('"').length - 1) % 2 === 1) continue;
    yield row;
    row = '';
  }
  if (row !== '') yield row;
}
