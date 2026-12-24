import { isUtf8 } from 'node:buffer';
import { parse } from 'csv-parse/sync';
import { Grid, HOLDS, Room, checkPlace } from '../grid.ts';
import { LIMITS, broken, tooLarge } from '../limits.ts';
import { plural } from '../telling.ts';
import type { Book } from '../xlsx/workbook.ts';

export const CSV_SHEET = 'Sheet1';
/** How a question names the mark between the fields. */
export const SEPARATORS = { ';': ';', tab: '\t', '|': '|', ',': ',' } as const;
export type Separator = keyof typeof SEPARATORS;
/** The comma last: in many countries it is the mark in a number. */
const MARKS = Object.values(SEPARATORS);
const SAMPLE_LINES = 50;
const SAMPLE_BYTES = 1_000_000;
/** How many different texts are looked for again. Numbers of orders would fill it for nothing. */
const KNOWN = 50_000;

/** The text of a file as UTF-8 without a mark at its front, and what was guessed to get there. */
export interface PlainText {
  bytes: Buffer;
  doubts: string[];
}
/** UTF-8 or UTF-16 by its mark or by its bytes, else the old Western table of Windows. */
export function decoded(file: Buffer): PlainText {
  const mark = file.subarray(0, 3).toString('hex');
  const wide = mark.startsWith('fffe') ? 'utf-16le' : mark.startsWith('feff') ? 'utf-16be' : null;
  const made = (bytes: Buffer, doubts: string[] = []): PlainText => {
    if (bytes.includes(0)) throw broken('it is no text');
    return { bytes: bytes.subarray(0, 3).toString('hex') === 'efbbbf' ? bytes.subarray(3) : bytes, doubts };
  };
  if (wide !== null) return made(Buffer.from(new TextDecoder(wide).decode(file)));
  if (isUtf8(file)) return made(file);
  if (file.includes(0)) throw broken('it is no text');
  const text = new TextDecoder('windows-1252').decode(file);
  const special = text.match(/[^\p{ASCII}]/gu)?.length ?? 0;
  return made(Buffer.from(text), [
    `The file is no UTF-8. It was read as Windows-1252, which decides ${plural(special, 'special letter')}; look at them.`,
  ]);
}
const headOf = (bytes: Buffer): string =>
  new TextDecoder('utf-8').decode(bytes.subarray(0, SAMPLE_BYTES), { stream: true });

/** The lines at the front, without the marks inside quotes. */
function firstLines(text: string): string[] {
  const lines: string[] = [];
  let [line, quoted] = ['', false];
  for (let i = 0; i < text.length && lines.length < SAMPLE_LINES; i++) {
    const c = text[i] ?? '';
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '\n' || c === '\r') {
      if (line !== '') lines.push(line);
      line = '';
    } else line += c;
  }
  return line === '' || lines.length === SAMPLE_LINES ? lines : [...lines, line];
}

/** How the lines at the front fall into fields. */
export interface Shape {
  /** The mark that parts the most lines into the same number of fields. Null when none does. */
  mark: string | null;
  /** The share of the lines that it parts so. */
  share: number;
  /** Another mark that would do it as well. */
  other: string | null;
  lines: number;
}
export function shapeOf(bytes: Buffer): Shape {
  const lines = firstLines(headOf(bytes));
  const scored = MARKS.map((mark) => {
    const often = new Map<number, number>();
    for (const l of lines) {
      const n = l.split(mark).length - 1;
      if (n > 0) often.set(n, (often.get(n) ?? 0) + 1);
    }
    const [fields = 0, same = 0] = [...often].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [];
    return { mark, fields, same };
  }).filter((s) => s.fields > 0);
  // Equal ones stay in their order, so a comma that may stand in the numbers comes last.
  const [first, second] = scored.sort((a, b) => b.same - a.same);
  if (first === undefined) return { mark: null, share: 0, other: null, lines: lines.length };
  return {
    ...{ mark: first.mark, share: first.same / lines.length, lines: lines.length },
    other: second?.same === first.same ? second.mark : null,
  };
}
const nameOf = (mark: string): string => (mark === '\t' ? 'a tab' : `"${mark}"`);

/** A text file with values. Every value is a text here; what a column holds is decided for all of it together. */
export function readCsv(file: PlainText, isTabs: boolean, stated?: Separator): Book {
  // Excel writes the mark in a first line of its own.
  const said = /^sep=(.)\r?\n/i.exec(file.bytes.subarray(0, 10).toString('latin1'));
  const bytes = said === null ? file.bytes : file.bytes.subarray(said[0].length);
  const doubts = [...file.doubts];
  let mark = stated === undefined ? said?.[1] : SEPARATORS[stated];
  if (mark === undefined) {
    const shape = shapeOf(bytes);
    mark = shape.mark ?? (isTabs ? '\t' : ',');
    if (shape.other !== null)
      doubts.push(
        `${nameOf(mark)} and ${nameOf(shape.other)} part the first ${plural(shape.lines, 'line')} equally well. The fields were parted by ${nameOf(mark)}; say separator if that is wrong.`,
      );
  }
  const grid = new Grid(
    CSV_SHEET,
    { strings: [], formats: [], from1904: false, unverified: false },
    new Room(),
  );
  const known = new Map<string, string>();
  /** The same text for the same words, so that a name in each of a million rows takes room once. */
  const once = (field: string): string => {
    const same = known.get(field);
    if (same !== undefined) return same;
    // A long piece of a text would keep the whole text in memory.
    const own = field.length < 13 ? field : Buffer.from(field).toString();
    if (known.size < KNOWN) known.set(own, own);
    return own;
  };
  const counts: number[] = [];
  const often = new Map<number, number>();
  try {
    parse(bytes, {
      ...{ delimiter: mark, relax_quotes: true, relax_column_count: true },
      ...{ record_delimiter: ['\r\n', '\n', '\r'], max_record_size: LIMITS.text * 4 },
      on_record: (fields: string[]) => {
        const isEmpty = fields.length === 1 && fields[0] === '';
        const row = counts.push(isEmpty ? 0 : fields.length);
        checkPlace(row, Math.max(1, fields.length));
        if (!isEmpty) often.set(fields.length, (often.get(fields.length) ?? 0) + 1);
        fields.forEach((field, i) => {
          if (field === '') return;
          if (field.length > LIMITS.text) throw tooLarge('one text in the file is longer than 1 MB');
          grid.add(row, i + 1, HOLDS.text, once(field));
        });
        return null;
      },
    });
  } catch (e) {
    if (!isCsvError(e)) throw e;
    if (e.code === 'CSV_MAX_RECORD_SIZE') throw tooLarge('one line of the file is longer than 4 MB');
    throw broken(
      `its quotes do not match, near line ${typeof e.lines === 'number' ? e.lines : counts.length + 1}`,
    );
  }
  const [width] = [...often].sort((a, b) => b[1] - a[1])[0] ?? [];
  counts.forEach((n, i) => n !== 0 && n !== width && grid.uneven.add(i + 1));
  return {
    ...{ kind: isTabs ? 'tsv' : 'csv', dates: '1900', calc: 'auto', signed: false },
    entries: [{ name: CSV_SHEET, hidden: false, part: null }],
    ...{ tables: [], keeps: new Set(), doubts, notes: [] },
    fields: { mark, skip: said?.[0].length ?? 0 },
    sheet: (name) =>
      Promise.resolve(
        name.toLowerCase() === CSV_SHEET.toLowerCase()
          ? { grid, facts: { protected: false, keeps: new Set() } }
          : null,
      ),
  };
}

const isCsvError = (e: unknown): e is Error & { code: string; lines?: unknown } =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('CSV_');
