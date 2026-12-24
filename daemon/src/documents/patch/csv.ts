import { isUtf8 } from 'node:buffer';
import { dateText } from '../dates.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { format, parse, scaled } from '../decimal.ts';
import type { DateOrder } from '../types.ts';
import type { Book } from '../xlsx/workbook.ts';
import type { Placed } from '../fit.ts';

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

const two = (text: string): string => text.padStart(2, '0');
/** The day in the form that the column already has. Null when nobody can say it. */
function dayLike(value: string, like: string, order: DateOrder): string | null {
  const [day = '', time = ''] = value.split('T');
  const [y = '', m = '', d = ''] = day.split('-');
  if (/^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(like)) {
    const joint = /^\d{4}-\d{2}-\d{2}([T ])/.exec(like)?.[1] ?? ' ';
    return time === '' ? day : `${day}${joint}${time}`;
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

/** The text of a field for this value, written as the values around it are. */
function textFor(p: Placed, formulasAsText: boolean): string {
  const { cell, holds, grid, table } = p;
  const { value } = cell;
  const ref = cell.ref;
  if (value === null) return '';
  if (typeof value === 'string') {
    if (!value.isWellFormed() || value.includes('\0'))
      throw wrong(`the new text of ${ref} has signs that no file can hold`);
    // A spreadsheet would take such a text for a formula and run it.
    if (!/^[=+\-@\t\r]/.test(value)) return value;
    if (formulasAsText) return `'${value}`;
    throw needsApp(`the new value of ${ref} is a formula, and a text file holds none`);
  }
  const rule = holds?.rule ?? null;
  const like = ((): string => {
    const own = grid.textOf(grid.find(p.row, p.column));
    if (own !== null) return own;
    for (const at of table?.rows ?? []) {
      const text = grid.textOf(grid.findIn(at, p.column));
      if (text !== null) return text;
    }
    return '';
  })();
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
    return numberFor(
      value.n,
      like,
      ref,
      rule !== null && rule !== 'bool' && 'decimal' in rule ? rule.decimal : null,
    );
  const day = 'date' in value ? value.date : value.datetime;
  if (dateText(day) === null) throw wrong(`${ref}: there is no such day`);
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
function numberFor(n: string, like: string, ref: string, decimal: '.' | ',' | null): string {
  const value = parse(n);
  if (value === null) throw wrong(`the new value of ${ref} is no number`);
  const isPercent = like.trim().endsWith('%');
  const digits = format(isPercent ? scaled(value, -2) : value);
  if (decimal === null && digits.includes('.') && like !== '')
    throw wrong(
      `${ref}: the numbers of this column do not say what their decimal mark is. Give the new one as a text`,
    );
  const written = decimal === ',' ? digits.replace('.', ',') : digits;
  // What stands beside the number stays: a currency, a percent sign. A sign in it would mean something else.
  const around = /^([^\d.,+\-−()]*)[\d.,'’ \u00a0\u202f]*\d([^\d.,+\-−()]*)$/u.exec(like);
  return around === null ? written : `${around[1]}${written}${around[2]}`;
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
} {
  const units = unitsOf(bytes);
  const { mark, skip } = book.fields ?? { mark: ',', skip: 0 };
  const sorted = [...placed].sort((a, b) => a.row - b.row || a.column - b.column);
  const lines = fieldsIn(units.text, skip, mark, new Set(sorted.map((p) => p.row)));
  const out: Buffer[] = [];
  const manifest: { part: string; was: [number, number]; now: [number, number]; kind: 'cell' }[] = [];
  const asText: string[] = [];
  let [at, size] = [0, 0];
  const push = (part: Buffer): void => {
    out.push(part);
    size += part.length;
  };
  for (const p of sorted) {
    const field = lines.get(p.row)?.[p.column - 1];
    if (field === undefined) throw needsApp(`the file holds no field ${p.cell.ref}: its line ends before it`);
    const text = textFor(p, o.formulasAsText);
    if (text !== p.cell.value && typeof p.cell.value === 'string')
      asText.push(`${p.cell.sheet}!${p.cell.ref}`);
    const needsQuotes = field.isQuoted || text.includes(mark) || /["\r\n]|^\s|\s$/.test(text);
    const made = units.write(needsQuotes ? `"${text.replaceAll('"', '""')}"` : text);
    if (made === null)
      throw new DocFault(
        'unsupported',
        `${p.cell.ref}: the encoding of this file has no sign for a letter of the new text`,
      );
    const [from, to] = [field.from, field.to].map((n) => units.skip + n * units.size) as [number, number];
    push(bytes.subarray(at, from));
    manifest.push({ part: '', was: [from, to], now: [size, size + made.length], kind: 'cell' });
    push(made);
    at = to;
  }
  push(bytes.subarray(at));
  return { bytes: Buffer.concat(out), manifest, asText };
}
