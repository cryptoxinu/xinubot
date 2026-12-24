import { parse } from 'csv-parse/sync';
import { Grid, HOLDS, Room, checkPlace } from '../grid.ts';
import { LIMITS, broken, tooLarge } from '../limits.ts';
import type { Book } from '../xlsx/workbook.ts';

export const CSV_SHEET = 'Sheet1';
const MARKS = [',', ';', '\t', '|'] as const;
const SAMPLE_LINES = 50;

/** UTF-8 or UTF-16 by its mark or by its bytes, else the old Western table of Windows. */
export function decode(bytes: Buffer): { text: string; encoding: string } {
  const mark = bytes.subarray(0, 3).toString('hex');
  if (mark.startsWith('fffe')) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16' };
  if (mark.startsWith('feff')) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    if (bytes.includes(0)) throw broken('it is no text');
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

/** The lines at the front, without the marks inside quotes. */
function firstLines(text: string): string[] {
  const lines: string[] = [];
  let [line, quoted] = ['', false];
  for (let i = 0; i < text.length && i < 1_000_000 && lines.length < SAMPLE_LINES; i++) {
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

/** The mark that parts the most lines into the same number of fields. Null for a file of one column. */
function markOf(text: string): string | null {
  const lines = firstLines(text);
  const scored = MARKS.map((mark) => {
    const counts = lines.map((l) => l.split(mark).length - 1);
    const often = new Map<number, number>();
    for (const n of counts) if (n > 0) often.set(n, (often.get(n) ?? 0) + 1);
    const [fields = 0, same = 0] = [...often].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [];
    return { mark, fields, same };
  }).filter((s) => s.fields > 0);
  scored.sort((a, b) => b.same - a.same || b.fields - a.fields);
  return scored[0]?.mark ?? null;
}

/** A text file with values. Every value is a text here; what a column holds is decided for all of it together. */
export function readCsv(bytes: Buffer, isTabs: boolean): Book {
  const { text: all, encoding } = decode(bytes);
  // Excel writes the mark in a first line of its own.
  const said = /^\uFEFF?sep=(.)\r?\n/i.exec(all);
  const text = said === null ? all.replace(/^\uFEFF/, '') : all.slice(said[0].length);
  if (text.includes('\0')) throw broken('it is no text');
  const mark = said?.[1] ?? markOf(text) ?? (isTabs ? '\t' : ',');
  const warnings =
    encoding === 'windows-1252'
      ? ['The file is no UTF-8. It was read as Windows-1252; look at its special letters.']
      : [];
  const grid = new Grid(
    CSV_SHEET,
    { strings: [], formats: [], from1904: false, unverified: false },
    new Room(),
  );
  let [row, uneven, width] = [0, 0, 0];
  try {
    parse(text, {
      ...{
        delimiter: mark,
        relax_quotes: true,
        relax_column_count: true,
      },
      ...{ record_delimiter: ['\r\n', '\n', '\r'], max_record_size: LIMITS.text * 4 },
      on_record: (fields: string[]) => {
        row++;
        checkPlace(row, Math.max(1, fields.length));
        if (fields.length > 1 || fields[0] !== '') {
          width ||= fields.length;
          if (fields.length !== width) uneven++;
        }
        fields.forEach((field, i) => {
          if (field === '') return;
          if (field.length > LIMITS.text) throw tooLarge('one text in the file is longer than 1 MB');
          grid.add(row, i + 1, HOLDS.text, field.length < 13 ? field : Buffer.from(field).toString());
        });
        return null;
      },
    });
  } catch (e) {
    if (!isCsvError(e)) throw e;
    if (e.code === 'CSV_MAX_RECORD_SIZE') throw tooLarge('one line of the file is longer than 4 MB');
    throw broken(`its quotes do not match, near line ${typeof e.lines === 'number' ? e.lines : row + 1}`);
  }
  if (uneven > 0) warnings.push(`${uneven} lines have more or fewer fields than the first one.`);
  return {
    ...{ kind: isTabs ? 'tsv' : 'csv', dates: '1900', calc: 'auto', signed: false },
    entries: [{ name: CSV_SHEET, hidden: false, part: null }],
    ...{ tables: [], keeps: new Set(), warnings },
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
