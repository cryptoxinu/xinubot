import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { type Range, parseRange, rangeText } from './refs.ts';
import { type Attributes, readXml } from './xml.ts';

/** A text, a reference with the sheet before it, or something in brackets. */
export const PIECES =
  /"(?:[^"]|"")*"|(?:(?<sheet>'(?:[^']|'')+'|[\p{L}\p{N}_.[\]:]+)!)?(?<![\p{L}\p{N}_.$\]])(?<cells>\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?\d{1,7}:\$?\d{1,7})(?![\p{L}\p{N}_.(!$[])|\[(?:[^[\]]|\[[^\]]*\])*\]/gu;

export const LISTS = new Set(['conditionalFormatting', 'dataValidation', 'sparkline']);
export const FORMULAS = new Set(['formula', 'formula1', 'formula2', 'f']);

/** One element of a part: its name, its attributes, and its own text. */
export interface Mark {
  name: string;
  attributes: Attributes;
  text: string;
  /** Its place in the list of the element around it. */
  parent: number;
}
export async function marksOf(p: Package, part: string): Promise<Mark[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of p.stream(part)) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  // The cells are compared by the grids.
  const start = text.search(/<(?:[\w.-]+:)?sheetData[\s/>]/);
  const end = /<\/(?:[\w.-]+:)?sheetData\s*>/.exec(text);
  const rest =
    start < 0 || end === null ? text : text.slice(0, start) + text.slice(end.index + end[0].length);
  const marks: Mark[] = [];
  const open: number[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- the same shape as a part that unpacks
  const stream = async function* (): AsyncGenerator<Buffer> {
    yield Buffer.from(rest);
  };
  await readXml(part, stream(), {
    open: (name, attributes) => {
      marks.push({ name, attributes: { ...attributes }, text: '', parent: open.at(-1) ?? -1 });
      open.push(marks.length - 1);
    },
    text: (t) => {
      const own = marks[open.at(-1) ?? -1];
      if (own !== undefined) own.text += t;
    },
    close: () => open.pop(),
  });
  return marks;
}

const cellsText = (r: Range, [top, bottom]: readonly [number, number]): string =>
  rangeText({ ...r, top, bottom });
export const mapList = (text: string, rows: (r: Range) => readonly [number, number]): string =>
  text
    .trim()
    .split(/\s+/)
    .map((x) => {
      const range = parseRange(x);
      if (range === null) return x;
      const [top, bottom] = rows(range);
      return top === range.top && bottom === range.bottom ? x : cellsText(range, [top, bottom]);
    })
    .join(' ');

const sayOf = (m: Mark | undefined): string =>
  JSON.stringify(
    m === undefined ? null : [m.name, Object.entries(m.attributes).sort(), m.text.replaceAll(/\r\n?/g, '\n')],
  );
export function compareMarks(
  part: string,
  wanted: readonly Mark[],
  old: readonly Mark[],
  now: readonly Mark[],
): void {
  for (let i = 0; i < Math.max(wanted.length, now.length); i++) {
    if (sayOf(wanted[i]) === sayOf(now[i])) continue;
    // Two rules for one cell are a damaged file, so one of them may stay as it is.
    const m = now[i];
    const list = m?.name === 'sqref' ? now[m.parent] : m;
    if (list?.name === 'dataValidation' && sayOf(old[i]) === sayOf(m)) continue;
    throw failed(`<${(wanted[i] ?? now[i])?.name ?? ''}> in ${part} is not what the change makes of it`);
  }
}
