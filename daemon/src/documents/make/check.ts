import { compare, parse } from '../decimal.ts';
import { plain } from '../grid.ts';
import { DocFault } from '../limits.ts';
import { Package } from '../package.ts';
import { refOf } from '../refs.ts';
import type { Doc } from '../text.ts';
import type { Book } from '../xlsx/workbook.ts';
import { drawnAlone } from './letters.ts';
import { blocksOf, piecesOf, textOf, textsOf } from './markdown.ts';
import type { NewCell, NewFile, NewSheet, NewSlide } from './spec.ts';

const failed = (what: string): DocFault =>
  new DocFault('tool_failed', `the new file did not pass its check, so it was not written: ${what}`);

/** Reads a new file with the readers that answer questions, and looks that all of it is there and nothing from outside. */
export async function checkMade(
  bytes: Buffer,
  file: NewFile,
  opened: { book: Book } | { doc: Doc },
): Promise<void> {
  if ('sheets' in file) {
    if (!('book' in opened)) throw failed('it is no table');
    await checkBook(opened.book, file.sheets, file.kind === 'csv');
  } else {
    if (!('doc' in opened) || opened.doc.kind !== file.kind) throw failed('it is of another kind');
    await checkText(opened.doc, 'markdown' in file ? textsOf(blocksOf(file.markdown)) : textsIn(file.slides));
  }
  if (file.kind !== 'csv' && file.kind !== 'pdf') await checkInside(bytes);
}

/** Every relation leads to a part of the file (rule 24). */
async function checkInside(bytes: Buffer): Promise<void> {
  const p = await Package.open(bytes);
  for (const name of ['', ...p.names.filter((n) => !n.endsWith('.rels'))])
    for (const r of p.relations(name))
      if (r.part === null || !p.has(r.part)) throw failed(`${name || 'the file'} names something outside it`);
}

async function checkBook(book: Book, sheets: readonly NewSheet[], isText: boolean): Promise<void> {
  if (book.entries.length !== sheets.length) throw failed('it has other sheets');
  for (const [i, s] of sheets.entries()) {
    const read = await book.sheet(book.entries[i]?.name ?? '');
    if (read === null || (!isText && read.grid.name !== s.name))
      throw failed(`the sheet "${s.name}" is missing`);
    const { grid } = read;
    [s.columns.map((c): NewCell => c.name.trim()), ...s.rows].forEach((row, r) =>
      row.forEach((v, c) => {
        const at = grid.find(r + 1, c + 1);
        const ref = `${s.name}!${refOf(r + 1, c + 1)}`;
        const isSame =
          typeof v === 'object' && v !== null && 'formula' in v
            ? grid.formulas.get(at) === v.formula.replace(/^=/, '').trim()
            : isText
              ? seenIn(v, grid.textOf(at) ?? '')
              : JSON.stringify(shapeOf(plain(grid.value(at)))) === JSON.stringify(shapeOf(v));
        if (!isSame) throw failed(`${ref} does not read back as it was given`);
      }),
    );
  }
}
const shapeOf = (v: NewCell): unknown => {
  if (v === '' || v === null) return null;
  if (typeof v === 'object' && 'n' in v) return { n: String(Number(v.n)) };
  if (typeof v === 'object' && 'date' in v) return { day: v.date };
  if (typeof v === 'object' && 'datetime' in v) return { day: v.datetime.replace(/T00:00(?::00)?$/, '') };
  return v;
};
function seenIn(v: Exclude<NewCell, { formula: string }>, text: string): boolean {
  if (v === null) return text === '';
  if (typeof v === 'string') return text === v || text === `'${v}`;
  if (typeof v === 'boolean') return text === (v ? 'TRUE' : 'FALSE');
  if ('n' in v) {
    const [a, b] = [parse(v.n), parse(text)];
    return a !== null && b !== null && compare(a, b) === 0;
  }
  return text === ('date' in v ? v.date : v.datetime.replace('T', ' '));
}

const textsIn = (slides: readonly NewSlide[]): string[] =>
  slides.flatMap((s) =>
    [
      ...[s.title, s.subtitle ?? '', ...(s.bullets ?? []).map((b) => b.trim().replace(/^[-*•]\s+/, ''))],
      ...[...(s.table ?? []).flat(), ...(s.notes ?? '').split('\n')],
    ].map((t) => textOf(piecesOf(t))),
  );
const words = (text: string): string =>
  drawnAlone(text)
    .replaceAll(/[\s\u00a0|]+/g, '')
    .normalize('NFKC');
/** Each text stands in the file, in the order in which it was given. */
async function checkText(doc: Doc, texts: readonly string[]): Promise<void> {
  let all = '';
  for (let i = 0; i < doc.count; i++) all += words((await doc.unit(i)).text);
  const isInOrder = doc.kind !== 'pdf';
  let at = 0;
  for (const t of texts.map(words)) {
    if (t === '') continue;
    // The pages of a PDF have numbers between the lines, and a long cell stands beside its neighbours.
    const found = isInOrder ? all.indexOf(t, at) : isSpread(t, all) ? 0 : -1;
    if (found < 0) throw failed(`"${t.slice(0, 40)}" is not in it`);
    if (isInOrder) at = found;
  }
}
/** Whether every piece of a text is there: a line of a table holds words of several cells. */
function isSpread(text: string, all: string): boolean {
  if (all.includes(text)) return true;
  for (let i = 0; i < text.length; i += 4)
    if (!all.includes(text.slice(i, i + 4)) && !all.includes(text.slice(i, i + 2))) return false;
  return true;
}
