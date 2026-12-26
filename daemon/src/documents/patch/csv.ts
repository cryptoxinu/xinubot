import { isUtf8 } from 'node:buffer';
import { isMoment } from '../dates.ts';
import { isRun } from '../../tools/files/formulas.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { format, parse, scaled } from '../decimal.ts';
import type { DateOrder } from '../types.ts';
import type { Book } from '../xlsx/workbook.ts';
import type { Placed } from '../fit.ts';
import type { RowsPlan } from '../append.ts';
import { type ArrangePlan, reordered } from '../arrange.ts';
import { refOf } from '../refs.ts';

/** A text file with one sign for each unit of its encoding, so that a place in the text is a place in the file. */
interface Units {
  text: string;
  /** Bytes before the text, and bytes for each unit. */
  skip: number;
  size: 1 | 2;
  write: (text: string) => Buffer | null;
}

const LATIN = new TextDecoder('windows-1252');
const western = new Map(Array.from({ length: 256 }, (_, i) => [LATIN.decode(Uint8Array.of(i)), i] as const));
function unitsOf(file: Buffer): Units {
  const mark = file.subarray(0, 3).toString('hex');
  if (mark.startsWith('fffe') || mark.startsWith('feff')) {
    const isBig = mark.startsWith('feff');
    const body = file.subarray(2);
    return {
      ...{
        text: new TextDecoder(isBig ? 'utf-16be' : 'utf-16le', { ignoreBOM: true }).decode(body),
        skip: 2,
      },
      size: 2,
      write: (text) => {
        const out = Buffer.from(text, 'utf16le');
        return isBig ? out.swap16() : out;
      },
    };
  }
  const skip = mark === 'efbbbf' ? 3 : 0;
  const text = file.subarray(skip).toString('latin1');
  if (isUtf8(file)) return { text, skip, size: 1, write: (t) => Buffer.from(t) };
  return {
    ...{ text, skip: 0, size: 1 },
    write(t) {
      const bytes = [...t].map((c) => western.get(c));
      return bytes.includes(undefined) ? null : Buffer.from(bytes as number[]);
    },
  };
}

interface Field {
  from: number;
  to: number;
  isQuoted: boolean;
}
/** The fields of the lines that are asked for, by their number. */
function fieldsIn(
  text: string,
  start: number,
  mark: string,
  wanted: ReadonlySet<number>,
): Map<number, Field[]> {
  const found = new Map<number, Field[]>();
  let [at, row] = [start, 1];
  const last = Math.max(0, ...wanted);
  while (at <= text.length && row <= last) {
    const fields: Field[] = [];
    for (;;) {
      const from = at;
      const isQuoted = text[at] === '"';
      if (isQuoted) {
        at++;
        while (at < text.length && !(text[at] === '"' && text[at + 1] !== '"'))
          at += text[at] === '"' ? 2 : 1;
        at++;
      }
      while (at < text.length && text[at] !== mark && text[at] !== '\n' && text[at] !== '\r') at++;
      at = Math.min(at, text.length);
      fields.push({ from, to: at, isQuoted });
      if (text[at] !== mark || at >= text.length) break;
      at++;
    }
    if (wanted.has(row)) found.set(row, fields);
    if (at >= text.length) break;
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
    row++;
  }
  return found;
}

/** What follows a time and says where it holds, as it stands there: `Z`, ` UTC`, `+02:00`. */
const ZONE = /[T ,]\d{1,2}:\d{2}.*?(\s*(?:Z|UTC|[+-]\d{2}:?\d{2}))\s*$/;
const two = (text: string): string => text.padStart(2, '0');
/** The day in the form that the column already has. Null when nobody can say it. */
function dayLike(value: string, like: string, order: DateOrder): string | null {
  const [day = '', time = ''] = value.split('T');
  const [y = '', m = '', d = ''] = day.split('-');
  if (/^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(like)) {
    const joint = /^\d{4}-\d{2}-\d{2}([T ])/.exec(like)?.[1] ?? ' ';
    // The new time is meant where the old one held. Without its zone it would be another moment.
    return time === '' ? day : `${day}${joint}${time}${ZONE.exec(like)?.[1] ?? ''}`;
  }
  const form = /^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})$/.exec(like.trim());
  if (form === null || time !== '') return null;
  const [, a = '', sign = '', b = '', c = ''] = form;
  const isPadded = [a, b, c].some((x) => x.length === 2 && x.startsWith('0'));
  const isBare = [a, b, c].some((x) => x.length === 1);
  const short = (x: string): string => (isBare || !isPadded ? (isBare ? String(Number(x)) : two(x)) : two(x));
  const year = Math.max(a.length, c.length) > 2 ? y : y.slice(2);
  const parts = {
    dmy: [short(d), short(m), year],
    mdy: [short(m), short(d), year],
    ymd: [year, short(m), short(d)],
  };
  return parts[order].join(sign);
}

/** Rows of a column that are asked how it writes its values. */
const MOST_ALIKE = 500;
/** The text of a field for this value, written as the values around it are. */
function textFor(p: Placed, formulasAsText: boolean, notes: string[]): string {
  const { cell, holds, grid, table } = p;
  const { value } = cell;
  const ref = cell.ref;
  if (value === null) return '';
  if (typeof value === 'string') {
    if (!value.isWellFormed() || value.includes('\0'))
      throw wrong(`the new text of ${ref} has signs that no file can hold`);
    // A spreadsheet would take such a text for a formula and run it.
    if (!isRun(value)) return value;
    if (formulasAsText) return `'${value}`;
    throw needsApp(
      value.startsWith('=')
        ? `the new value of ${ref} is a formula, and a text file holds none`
        : `the new value of ${ref} begins with "${/^\s/.test(value) ? 'a tab' : value[0]}", and a spreadsheet that opens this text file would take it for a formula. Give it with another first sign`,
    );
  }
  const rule = holds?.rule ?? null;
  const column = (table?.rows ?? [])
    .slice(0, MOST_ALIKE)
    .flatMap((at) => grid.textOf(grid.findIn(at, p.column)) ?? []);
  const like = grid.textOf(grid.find(p.row, p.column)) ?? column[0] ?? '';
  if (typeof value === 'boolean') {
    const isUpper = /^[A-Z]+$/.test(like);
    const isGerman = /^(?:wahr|falsch)$/i.test(like);
    const word = isGerman ? (value ? 'wahr' : 'falsch') : String(value);
    return isUpper
      ? word.toUpperCase()
      : /^[A-Z]/.test(like)
        ? `${word[0]?.toUpperCase()}${word.slice(1)}`
        : word;
  }
  if ('n' in value)
    return numberFor(value.n, like, {
      ...{ ref, column, notes },
      decimal: rule !== null && rule !== 'bool' && 'decimal' in rule ? rule.decimal : null,
    });
  const day = 'date' in value ? value.date : value.datetime;
  if (!isMoment(value)) throw wrong(`${ref}: there is no such day or time`);
  const made =
    rule !== null && rule !== 'bool' && 'order' in rule
      ? dayLike(day, like, rule.order)
      : like === ''
        ? day
        : null;
  if (made === null)
    throw wrong(
      `${ref}: the days of this column stand in a form that is not written here. Give the new one as a text`,
    );
  return made;
}
/** A number as people write it: brackets or a sign, what stands before it, the figures, what stands behind them. */
const LOOK =
  /^(?<open>\()?(?<sign>[+\-−]?)(?<before>[^\d.,+\-−()]*)(?<inner>[+\-−]?)(?<core>(?:\d[\d.,'’ \u00a0\u202f]*)?\d|[.,]\d+)(?<after>[^\d.,+\-−()]*)(?<last>[−-]?)\)?$/u;
const lookOf = (text: string): Partial<Record<string, string>> | undefined => LOOK.exec(text.trim())?.groups;
/** The sign between groups of three in such figures: none for `1234`, null for `12`, which does not say it. */
function groupedBy(core: string, decimal: '.' | ',' | null): string | null {
  const whole = decimal === null ? core : (core.split(decimal)[0] ?? '');
  return /^\d{1,3}([.,'’ \u00a0\u202f])\d{3}/.exec(whole)?.[1] ?? (whole.length > 3 ? '' : null);
}

/**
 * The number as the old one was written: its currency or percent sign, its places behind the mark, the sign between
 * thousands, and brackets for less than nothing. What the old cell does not show, the rest of its column may.
 */
function numberFor(
  n: string,
  like: string,
  o: { ref: string; decimal: '.' | ',' | null; column: readonly string[]; notes: string[] },
): string {
  const { ref, decimal } = o;
  const value = parse(n);
  if (value === null) throw wrong(`the new value of ${ref} is no number`);
  const isPercent = like.trim().endsWith('%');
  const digits = format(isPercent ? scaled(value, -2) : value);
  if (decimal === null && digits.includes('.') && like !== '')
    throw wrong(
      `${ref}: the numbers of this column do not say what their decimal mark is. Give the new one as a text`,
    );
  const look = like === '' ? {} : lookOf(like);
  const isLess = digits.startsWith('-');
  let [whole = '', part = ''] = digits.replace('-', '').split('.');
  if (look === undefined) {
    const plainly = `${isLess ? '-' : ''}${whole}${part === '' ? '' : `${decimal ?? '.'}${part}`}`;
    o.notes.push(`${ref} is written as ${plainly}, without the look that "${like.slice(0, 40)}" had`);
    return plainly;
  }
  const { open, before = '', core = '', after = '', last = '' } = look;
  const looks = o.column.map(lookOf);
  const cores = [core, ...looks.map((x) => x?.['core'] ?? '')];
  const by = whole.length < 4 ? null : cores.map((c) => groupedBy(c, decimal)).find((x) => x !== null);
  const places = decimal === null ? 0 : (core.split(decimal)[1]?.length ?? 0);
  const isMoney = /[\p{L}\p{Sc}]/u.test(before + after) || open !== undefined || places === 2;
  if (isMoney && !isPercent) part = part.padEnd(places, '0');
  if (by != null && by !== '') whole = whole.replaceAll(/\B(?=(?:\d{3})+$)/g, by);
  const written = `${before}${whole}${part === '' ? '' : `${decimal ?? '.'}${part}`}${after}`;
  if (!isLess) return written;
  // As the old one says it, and else as the first number below nothing in the column.
  const kind = (x: Partial<Record<string, string>> | undefined): 'brackets' | 'last' | 'first' | undefined =>
    x?.['open'] !== undefined
      ? 'brackets'
      : x?.['last']
        ? 'last'
        : x?.['sign'] || x?.['inner']
          ? 'first'
          : undefined;
  const as = kind(look) ?? looks.map(kind).find((k) => k !== undefined);
  return as === 'brackets' ? `(${written})` : as === 'last' ? `${written}${last || '-'}` : `-${written}`;
}

const fieldOf = (text: string, mark: string, isQuoted: boolean): string =>
  isQuoted || text.includes(mark) || /["\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
const noSign = (ref: string): never => {
  throw new DocFault(
    'unsupported',
    `${ref}: the encoding of this file has no sign for a letter of the new text`,
  );
};

/** Writes new lines behind the last one of a table, each value as the last line writes it. */
export function appendCsv(
  bytes: Buffer,
  book: Book,
  plan: RowsPlan,
  o: { formulasAsText: boolean },
): {
  bytes: Buffer;
  manifest: { part: string; was: [number, number]; now: [number, number]; kind: 'row' }[];
  asText: string[];
  notes: string[];
} {
  const units = unitsOf(bytes);
  const { mark, skip } = book.fields ?? { mark: ',', skip: 0 };
  const { table, last, count, sheet } = plan;
  const line = fieldsIn(units.text, skip, mark, new Set([last])).get(last);
  const [first, final] = [line?.[0], line?.at(-1)];
  if (line === undefined || first === undefined || final === undefined)
    throw needsApp(`the file holds no line ${last}`);
  // The end of this line, or of the one above where the file ends without one.
  const end = (at: number): string => /^(?:\r\n|\r|\n)/.exec(units.text.slice(at, at + 2))?.[0] ?? '';
  const above = /(?:\r\n|\r|\n)$/.exec(units.text.slice(Math.max(0, first.from - 2), first.from))?.[0];
  const lineEnd = end(final.to) || (above ?? '\n');
  const [asText, notes]: [string[], string[]] = [[], []];
  let text = '';
  for (let row = last + 1; row <= last + count; row++) {
    const given = plan.cells.filter((c) => c.row === row);
    const width = Math.max(line.length, ...given.map((c) => c.column));
    const fields = Array.from({ length: width }, (_, i) => {
      const cell = given.find((c) => c.column === i + 1);
      if (cell === undefined) return '';
      const ref = refOf(row, cell.column);
      const like: Placed = {
        ...{ cell: { sheet, ref, value: cell.value }, grid: table.grid, row: last, column: cell.column },
        ...{ table, holds: table.column(cell.column - plan.left) },
      };
      const said = textFor(like, o.formulasAsText, notes);
      if (said !== cell.value && typeof cell.value === 'string') asText.push(`${sheet}!${ref}`);
      const made = fieldOf(said, mark, line[i]?.isQuoted === true);
      return units.write(made) === null ? noSign(ref) : made;
    });
    text += lineEnd + fields.join(mark);
  }
  const made = units.write(text) ?? noSign(refOf(last + 1, plan.left));
  const at = units.skip + final.to * units.size;
  return {
    bytes: Buffer.concat([bytes.subarray(0, at), made, bytes.subarray(at)]),
    manifest: [{ part: '', was: [at, at], now: [at, at + made.length], kind: 'row' }],
    asText,
    notes: [...new Set(notes)],
  };
}

/** Takes lines out of a text file and puts others in order. Each stays as it is written, to the byte. */
export function arrangeCsv(
  bytes: Buffer,
  book: Book,
  plan: ArrangePlan,
): {
  bytes: Buffer;
  manifest: { part: string; was: [number, number]; now: [number, number]; kind: 'row' }[];
} {
  const units = unitsOf(bytes);
  const { mark, skip } = book.fields ?? { mark: ',', skip: 0 };
  const { first, last } = plan;
  const wanted = new Set(Array.from({ length: last - first + 1 }, (_, i) => first + i));
  const place = (n: number): number => units.skip + n * units.size;
  const lines = new Map(
    [...fieldsIn(units.text, skip, mark, wanted)].map(([row, fields]) => [
      row,
      { from: place(fields[0]?.from ?? 0), to: place(fields.at(-1)?.to ?? 0) },
    ]),
  );
  // One letter for each byte, whatever its encoding is.
  const { from, to, text } = reordered(bytes.toString('latin1'), lines, plan);
  const made = Buffer.from(text, 'latin1');
  return {
    bytes: Buffer.concat([bytes.subarray(0, from), made, bytes.subarray(to)]),
    manifest: [{ part: '', was: [from, to], now: [from, from + made.length], kind: 'row' }],
  };
}

/** Writes values into the fields of a text file. Everything else stays: encoding, quotes, marks and line ends. */
export function patchCsv(
  bytes: Buffer,
  book: Book,
  placed: readonly Placed[],
  o: { formulasAsText: boolean },
): {
  bytes: Buffer;
  manifest: { part: string; was: [number, number]; now: [number, number]; kind: 'cell' }[];
  asText: string[];
  notes: string[];
} {
  const units = unitsOf(bytes);
  const { mark, skip } = book.fields ?? { mark: ',', skip: 0 };
  const sorted = [...placed].sort((a, b) => a.row - b.row || a.column - b.column);
  const lines = fieldsIn(units.text, skip, mark, new Set(sorted.map((p) => p.row)));
  const out: Buffer[] = [];
  const manifest: { part: string; was: [number, number]; now: [number, number]; kind: 'cell' }[] = [];
  const asText: string[] = [];
  const notes: string[] = [];
  let [at, size] = [0, 0];
  const push = (part: Buffer): void => {
    out.push(part);
    size += part.length;
  };
  for (const p of sorted) {
    const field = lines.get(p.row)?.[p.column - 1];
    if (field === undefined) throw needsApp(`the file holds no field ${p.cell.ref}: its line ends before it`);
    const text = textFor(p, o.formulasAsText, notes);
    if (text !== p.cell.value && typeof p.cell.value === 'string')
      asText.push(`${p.cell.sheet}!${p.cell.ref}`);
    const made = units.write(fieldOf(text, mark, field.isQuoted)) ?? noSign(p.cell.ref);
    const [from, to] = [field.from, field.to].map((n) => units.skip + n * units.size) as [number, number];
    push(bytes.subarray(at, from));
    manifest.push({ part: '', was: [from, to], now: [size, size + made.length], kind: 'cell' });
    push(made);
    at = to;
  }
  push(bytes.subarray(at));
  return { bytes: Buffer.concat(out), manifest, asText, notes };
}
