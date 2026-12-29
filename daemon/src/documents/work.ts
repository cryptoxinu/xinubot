import type { JsonObject } from '@xinu/proto';
import type { Separator } from './csv/read.ts';
import { editBook, partOfBook } from './edit-book.ts';
import {
  type LocalChange,
  type OneCell,
  type SetCells,
  type TextChange,
  arrangedOf,
  mayName,
  rowsOf,
  setsOf,
  valuesOf,
} from './edits.ts';
import { DocFault, LIMITS, broken, failed, notMade, wrong } from './limits.ts';
import { makeBook, makeCsv } from './make/book.ts';
import { checkMade } from './make/check.ts';
import { makeDeck } from './make/deck.ts';
import { makePdf } from './make/pdf.ts';
import type { NewFile } from './make/spec.ts';
import { makeWord } from './make/word.ts';
import { Package } from './package.ts';
import { PASS, passLines } from './pass.ts';
import { type Opened, open } from './parse.ts';
import { loadsIn } from './patch/loads.ts';
import { readMain } from './patch/workbook.ts';
import { Parts } from './patch/zip.ts';
import { marksOfWord, patchText } from './patch/text.ts';
import { waysLeft } from './pdf/by-itself.ts';
import { type FieldValues, fillPdf } from './pdf/change.ts';
import { library, loaded } from './pdf/library.ts';
import { pagesFrom, pagesIn, pagesOf } from './pdf/pages.ts';
import { checkFilled, checkOnlyPages } from './pdf/compare.ts';
import { type PagesAsk, checkGone, checkShown, withoutSigned } from './pdf/signed-pages.ts';
import { choiceIn } from './pdf/captions.ts';
import { withoutShown } from './pdf/fields.ts';
import { besidePages } from './pdf/beside.ts';
import { laidOver } from './pdf/laid.ts';
import { checkAlone, picturesAlone } from './pdf/pictures.ts';
import type { Signing } from './pdf/sign.ts';
import { cutOuts, ownersPart, requirePlain, valuesIn } from './pdf/read.ts';
import { returnedPages, returnedWords } from './pdf/returned.ts';
import { type WordsOnPage, areaOf, withWords } from './pdf/words.ts';
import { type OnlineAsk, onlineWork } from './online/work.ts';
import { type Given, type InputName, type Request, SOURCES } from './request.ts';
import { sameContent } from './same.ts';
import type { OwnersWord } from './signed.ts';
import type { Doc } from './text.ts';
import { verifyText } from './verify-text.ts';
import { requireUnsigned, signedMade } from './unsign/made.ts';
import { checkUnsigned } from './unsign/unsign.ts';
import { type Side, type StatedSpan, packageSide, plainSide, verifyBook } from './verify.ts';
import { verifyArranged } from './verify-arrange.ts';
import { verifyRows } from './verify-rows.ts';
import type { Book } from './xlsx/workbook.ts';

export interface PagesArgs extends PagesAsk {
  keep?: string;
  /** Pages of the second file. */
  add?: string;
}
/** A change of one file, or a new one. */
export type Change =
  /**
   * `onSigned`: what the owner has said of this very file, where it looks signed (R-548). `signs`: they have ordered that it
   * is signed for them, with their name, their initials or the day (R-710).
   */
  | {
      op: 'cells';
      changes: LocalChange[];
      formulasAsText: boolean;
      separator?: Separator;
      onSigned?: OwnersWord;
      signs?: true;
    }
  | { op: 'text'; change: TextChange; isUntracked: boolean; onSigned?: OwnersWord; signs?: true }
  /** `picture`: the field that shows the second file, which is the picture of a signature. */
  | { op: 'fill'; fields: FieldValues; onSigned?: OwnersWord; signs?: true; picture?: string }
  | ({ op: 'pages' } & PagesArgs)
  /** The pictures of a new PDF are the files that come with it, in their order. */
  | { op: 'make'; file: NewFile; isUntrusted: boolean; signs?: true }
  /** Pages of several files. `input`: which one, from 0. The rest as with `pages`. */
  | ({ op: 'take'; take: Take[] } & PagesAsk)
  /** Words that were recognised, behind the pictures of the pages that they stand on. Pages from 0. */
  | { op: 'words'; pages: WordsOnPage[] }
  /** Each picture of the file alone on a page, for whoever looks for words in it. Nobody else ever gets that file. */
  | { op: 'pictures' };
export interface Take {
  input: number;
  pages: string;
  turn?: number;
}
/** Work is done by one process and checked by another one, which shares no memory with the first (rule 18). */
export type Work =
  | { is: 'write'; change: Change }
  | { is: 'check'; change: Change }
  /**
   * The text of each page as this reader has it, or of each piece and each sheet of another file. Every job on a file
   * begins with it, so it takes no encrypted one.
   */
  | { is: 'texts' }
  /** The words of a Word file, or the lines of a pass of the Wallet. No file comes of it (L93). */
  | { is: 'words' }
  /** Of a sheet that exists at a service alone. No file comes of it (L45c). */
  | { is: 'online'; ask: OnlineAsk }
  /** Whether two files hold the same. No file comes of it (L45c). */
  | { is: 'same' }
  /** Of a PDF that somebody else has blacked out: what it holds beside its pages. `gone`: what may stand nowhere in it (L50b). */
  | { is: 'beside'; gone: string[] }
  /** Of the same, whether something of these pages lies under something else. Pages from 1. */
  | { is: 'laid'; from: number; to: number }
  /** What of a Word file or of the form in a PDF somebody fills in, and what the file loads from outside (L51b). */
  | { is: 'places' }
  /** What in `other` is not as in `input`, which was given out. `labels`: the words over its places to sign (L51b). */
  | { is: 'returned'; labels: string[] };

/** What the writer states of its work. Whoever checks it believes nothing of it. */
export interface Stated {
  cells?: OneCell[];
  manifest: StatedSpan[];
  derived?: { sheet: string; ref: string }[];
  /** Fields of a form of which the answer says that they were not worked out. */
  named?: string[];
  /** Fields of which it says that programs for PDF count them as another number. */
  apart?: string[];
}
export interface Done {
  kind: string;
  answer: JsonObject;
  made?: Buffer;
  stated?: Stated;
}

export async function carryOut(
  request: Extract<Request, { work: Work }>,
  bytesOf: (name: InputName) => Buffer,
): Promise<Done> {
  const { work, files, today } = request;
  const read = (name: InputName): ReturnType<Read> => {
    const given = files[name];
    if (given === undefined) throw new DocFault('invalid_argument', `the ${name} file is missing`);
    const bytes = bytesOf(name);
    if (bytes.length === 0) throw broken('it is empty');
    if (bytes.length > LIMITS.placeBytes)
      throw new DocFault('too_large', `the file is larger than ${LIMITS.placeBytes / 1024 / 1024} MB`);
    return { bytes, given, today };
  };
  if (work.is === 'texts') {
    const input = read('input');
    if (isPdf(input.bytes)) await requirePlain(input.bytes);
    const file = await opened(input);
    if ('book' in file) return { kind: file.book.kind, answer: json(await cellTexts(file.book)) };
    return { kind: file.doc.kind, answer: json(await textsOf(file.doc)) };
  }
  if (work.is === 'words') {
    const input = read('input');
    const p = await Package.open(input.bytes);
    // Its one text is all that is read of it, and whoever asks for a file to read or change gets no such kind.
    if (p.has(PASS)) return { kind: 'text', answer: { lines: await passLines(p) } };
    const file = await opened(input);
    if (!('doc' in file) || file.doc.kind !== 'docx') throw wrong('this is no Word file and no pass');
    return { kind: 'docx', answer: { text: await beginningOf(file.doc) } };
  }
  if (work.is === 'online') {
    const now = await sheetIn(read('input'));
    const base = files.other === undefined ? now : await sheetIn(read('other'));
    return { kind: now.kind, answer: json(await onlineWork(work.ask, now, base)) };
  }
  if (work.is === 'same') {
    const [a, b] = [await opened(read('input')), await opened(read('other'))];
    return { kind: 'book' in a ? a.book.kind : a.doc.kind, answer: { ...(await sameContent(a, b)) } };
  }
  if (work.is === 'beside')
    return { kind: 'pdf', answer: json(await besidePages(read('input').bytes, work.gone)) };
  if (work.is === 'laid')
    return { kind: 'pdf', answer: json({ pages: await laidOver(read('input').bytes, work.from, work.to) }) };
  if (work.is === 'places') return placesOf(read('input'));
  if (work.is === 'returned') {
    const [old, next] = [read('input'), read('other')];
    if (isPdf(old.bytes) && isPdf(next.bytes)) {
      const found = await returnedPages(old.bytes, next.bytes, work.labels);
      return { kind: 'pdf', answer: json({ ...found, format: 'pdf' }) };
    }
    const [a, b] = [docOf(await opened(old)), docOf(await opened(next))];
    const [{ pages: was }, { pages: now }] = [await textsOf(a), await textsOf(b)];
    return { kind: b.kind, answer: json({ ...returnedWords(was, now), format: b.kind }) };
  }
  if (work.is === 'check')
    return check(work.change, request.stated ?? { manifest: [] }, read).catch((e: unknown) => {
      // The old file was read before, so it is ours that is not sound.
      const isOurs = e instanceof DocFault && e.code === 'invalid_file';
      throw isOurs ? failed('it could not be read back') : e;
    });
  const done = await write(work.change, read);
  if ((done.made?.length ?? 0) > LIMITS.madeBytes)
    throw new DocFault('too_large', `the new file would be larger than ${LIMITS.madeBytes / 1024 / 1024} MB`);
  return done;
}

/** Each place by its name in the file. `isBox`: it is ticked, or it is not. The owner's own part of a form is none. */
async function placesOf(input: ReturnType<Read>): Promise<Done> {
  if (isPdf(input.bytes)) {
    await requirePlain(input.bytes);
    const [values, { owners, beside }] = [await valuesIn(input.bytes), await ownersPart(input.bytes)];
    const l = await library();
    const form = (await loaded(l, input.bytes, true)).getForm();
    const isBox = (name: string): boolean => form.getFieldMaybe(name) instanceof l.PDFCheckBox;
    const places = [...values]
      // A field for a signature is never written by anybody here (rule 33), whatever it is called.
      .filter(([name]) => !owners.has(name) && !(form.getFieldMaybe(name) instanceof l.PDFSignature))
      .map(([name, now]) => ({ name, beside: beside.get(name) ?? '', now, isBox: isBox(name) }));
    return { kind: 'pdf', answer: json({ format: 'pdf', places, loads: [], toSign: owners.size }) };
  }
  const file = await opened(input);
  const { kind } = 'book' in file ? file.book : file.doc;
  if (kind !== 'docx') throw wrong(`this is a ${kind} file. A document is filled into a .docx or a PDF form`);
  const [places, loads] = [marksOfWord(input.bytes), loadsIn(input.bytes)];
  return { kind, answer: json({ format: 'docx', places, loads, toSign: 0 }) };
}

type Read = (name: InputName) => { bytes: Buffer; given: Given; today: string };
const opened = ({ bytes, given, today }: ReturnType<Read>, separator?: Separator): Promise<Opened> =>
  open(bytes, given.name, { ...given, today, separator });
async function sheetIn(given: ReturnType<Read>): Promise<Book> {
  const file = await opened(given);
  if (!('book' in file)) throw new DocFault('unsupported', 'this is no table');
  if (file.book.kind !== 'xlsx') return file.book;
  return { ...file.book, waysOut: readMain(new Parts(given.bytes)).waysOut };
}
const TO_SIGN = 'Nothing was signed. The signature and its date are for the owner to fill in.';
const json = (value: object): JsonObject => value as JsonObject;

async function write(change: Change, read: Read): Promise<Done> {
  if (change.op === 'make') {
    const { file, isUntrusted } = change;
    const made = await makeFile(file, isUntrusted, picturesOf(file, read));
    if (change.signs !== true) requireUnsigned(file, made.bytes);
    return { kind: file.kind, answer: json({ open: made.open }), made: made.bytes };
  }
  if (change.op === 'take') {
    const parts = change.take.map(({ input, pages, turn }) => {
      const { bytes } = read(sourceAt(input));
      const says = `Of file ${input + 1}: `;
      return { bytes, pages, says, ...(turn === undefined ? {} : { turn }) };
    });
    const { bytes, manifest, notes, takenOut = [] } = await pagesFrom(parts, change);
    return { kind: 'pdf', answer: { notes, takenOut }, made: bytes, stated: { manifest } };
  }
  const old = read('input');
  const file = await opened(old, change.op === 'cells' ? change.separator : undefined);
  const kind = 'book' in file ? file.book.kind : file.doc.kind;
  const of = (kinds: string[], says: string): void => {
    if (!kinds.includes(kind)) throw wrong(`this is a ${kind} file. ${says}`);
  };
  switch (change.op) {
    case 'cells': {
      if (!('book' in file)) throw wrong(`this is a ${kind} file and has no cells. Use the tool doc`);
      const { bytes, stated, ...told } = await editBook(old.bytes, file.book, change);
      return { kind, answer: json(told), made: bytes, stated };
    }
    case 'text': {
      of(['docx', 'pptx'], 'Only the text of a .docx or .pptx is changed; for a plain text use files_write');
      const { bytes, manifest, ...told } = patchText(old.bytes, change.change, change);
      return { kind, answer: json(told), made: bytes, stated: { manifest } };
    }
    case 'fill': {
      of(['pdf'], 'Only a PDF has fields to fill');
      const around = await ownersPart(old.bytes);
      const { isToSign, beside } = around;
      const made = await fillPdf(old.bytes, change.fields, around, change.onSigned, signingIn(change, read));
      const { bytes, manifest, fields, notes, named = [], apart = [], takenOut = [], doubts = [] } = made;
      // Only where every place for a signature is surely empty.
      const isEmpty =
        takenOut.length === 0 && doubts.length === 0 && change.onSigned !== 'blank' && change.signs !== true;
      if (isToSign && isEmpty) notes.push(TO_SIGN);
      const said = fields.map((f) => {
        const words = beside.get(choiceIn(f.name, f.after)) ?? beside.get(f.name) ?? '';
        return { ...f, ...(words === '' ? {} : { beside: words }) };
      });
      const counts = { fields: fields.length };
      const pictures = (await cutOuts(old.bytes, doubts)).map((png) => png.toString('base64'));
      const answer = json({ fields: said, counts, notes, takenOut, pictures });
      return { kind, answer, made: bytes, stated: { manifest, named, apart } };
    }
    case 'words':
      of(['pdf'], 'Only the pages of a PDF get words');
      return { kind, answer: {}, made: await withWords(old.bytes, change.pages), stated: { manifest: [] } };
    case 'pictures':
      of(['pdf'], 'Only a PDF is taken apart like this');
      return { kind, answer: {}, made: await picturesAlone(old.bytes), stated: { manifest: [] } };
    case 'pages': {
      of(['pdf'], 'Pages are taken from a PDF alone');
      const other = change.add === undefined ? undefined : read('other').bytes;
      const { bytes, manifest, doubts = [], ...told } = await pagesOf(old.bytes, change, other);
      const pictures: string[] = [];
      for (const [i, from] of [old.bytes, other].entries()) {
        const own = doubts.filter((d) => ('isOfOther' in d && d.isOfOther === true) === (i === 1));
        if (from !== undefined)
          pictures.push(...(await cutOuts(from, own)).map((png) => png.toString('base64')));
      }
      return { kind, answer: json({ ...told, pictures }), made: bytes, stated: { manifest } };
    }
  }
}

const signingIn = ({ signs, picture }: Extract<Change, { op: 'fill' }>, read: Read): Signing | undefined =>
  signs !== true
    ? undefined
    : picture === undefined
      ? {}
      : { picture: { field: picture, bytes: read('other').bytes } };
const picturesOf = (file: NewFile, read: Read): Buffer[] =>
  Array.from({ length: 'pictures' in file ? (file.pictures ?? 0) : 0 }, (_, i) => read(sourceAt(i)).bytes);
async function makeFile(
  file: NewFile,
  isUntrusted: boolean,
  pictures: readonly Buffer[],
): Promise<{ bytes: Buffer; open: number }> {
  switch (file.kind) {
    case 'xlsx':
      return makeBook(file.sheets, { formulasAsText: isUntrusted });
    case 'csv':
      return makeCsv(file.sheets, { isUntrusted });
    case 'docx':
      return { bytes: makeWord(file.markdown), open: 0 };
    case 'pptx':
      return { bytes: makeDeck(file.slides), open: 0 };
    case 'pdf':
      return { bytes: await makePdf(file.markdown, pictures), open: 0 };
  }
}

async function check(change: Change, stated: Stated, read: Read): Promise<Done> {
  const separator = change.op === 'cells' ? change.separator : undefined;
  const next = read('next');
  const nextFile = await opened(next, separator);
  const kind = 'book' in nextFile ? nextFile.book.kind : nextFile.doc.kind;
  if (change.op === 'make') {
    await checkMade(next.bytes, change.file, nextFile);
    if (picturesOf(change.file, read).some((p) => !next.bytes.includes(p)))
      throw notMade('a picture does not stand in it as it was given');
    if (change.signs !== true && signedMade(change.file, next.bytes).length > 0)
      throw notMade('a name stands in it as a signature, and nobody has ordered that');
    return { kind, answer: {} };
  }
  if (change.op === 'take') {
    const { take, ...ask } = change;
    const parts = take.map((t) => [read(sourceAt(t.input)), t.pages] as const);
    return { kind, answer: { areas: await checkParts(next.bytes, docOf(nextFile), parts, ask) } };
  }
  const old = read('input');
  const oldFile = await opened(old, separator);
  if (kind !== ('book' in oldFile ? oldFile.book.kind : oldFile.doc.kind))
    throw failed('it is a file of another kind');
  switch (change.op) {
    case 'cells': {
      if (!('book' in oldFile) || !('book' in nextFile)) throw failed('it is no table');
      const isText = oldFile.book.fields !== undefined;
      const sides = await sidesOf(old.bytes, next.bytes, isText);
      const main = isText ? '' : partOfBook(await Package.open(old.bytes));
      const { manifest, derived = [] } = stated;
      const names = change.changes.some((c) => valuesOf(c).some(mayName));
      const out = isText
        ? null
        : checkUnsigned(old.bytes, next.bytes, {
            ...{ manifest, onSigned: change.onSigned, mayName: names, isSigning: change.signs === true },
          });
      const cells = asked(setsOf(change.changes), stated, out?.cells);
      const gone = out === null ? {} : { gone: out.parts };
      const [rows, arranged] = [rowsOf(change.changes), arrangedOf(change.changes)];
      if (rows !== null || arranged !== null) {
        const books = { old: oldFile.book, next: nextFile.book, sides, main, manifest, ...gone };
        const packages = isText
          ? {}
          : { packages: { old: await Package.open(old.bytes), next: await Package.open(next.bytes) } };
        const all = { ...books, ...packages, derived };
        if (arranged !== null)
          return { kind, answer: json(await verifyArranged({ ...all, change: arranged })) };
        if (rows !== null) return { kind, answer: json(await verifyRows({ ...all, change: rows })) };
      }
      const verified = await verifyBook({
        ...{ old: oldFile.book, next: nextFile.book, sides, main, cells, manifest, derived },
        ...gone,
      });
      return { kind, answer: json(verified) };
    }
    case 'text': {
      const [a, b] = [docOf(oldFile), docOf(nextFile)];
      const sides = await sidesOf(old.bytes, next.bytes, false);
      const { manifest } = stated;
      const { parts: gone, texts } = checkUnsigned(old.bytes, next.bytes, {
        manifest,
        onSigned: change.onSigned,
        isSigning: change.signs === true,
      });
      const told = await verifyText({
        ...{ old: a, next: b, sides, change: change.change, manifest, gone, texts },
      });
      return { kind, answer: json({ ...told, leadsOut: loadsIn(next.bytes) }) };
    }
    case 'fill':
      await checkFields(
        old.bytes,
        next.bytes,
        await checkFilled(
          ...([old.bytes, next.bytes, change.fields, stated, change.onSigned] as const),
          signingIn(change, read),
        ),
      );
      return { kind, answer: json({ leadsOut: await waysLeft(next.bytes) }) };
    case 'words':
      await checkWords(old.bytes, next.bytes, docOf(oldFile), docOf(nextFile), change.pages);
      // The file stays as it was, so what it starts by itself is still in it, and the owner is told.
      return { kind, answer: json({ leadsOut: await waysLeft(next.bytes) }) };
    case 'pictures':
      return { kind, answer: { count: await checkAlone(old.bytes, next.bytes) } };
    case 'pages': {
      const from: Part[] = [
        [old, change.keep],
        ...(change.add === undefined ? [] : [[read('other'), change.add] as const]),
      ];
      await checkParts(next.bytes, docOf(nextFile), from, change);
      return { kind, answer: {} };
    }
  }
}
type Part = readonly [ReturnType<Read>, string | undefined];
/** A place on a page of the new file, from 0, where a signature has gone: all else on it is as it was. */
interface Gone extends JsonObject {
  page: number;
  area: number[];
}
/** The new file has these pages of these files and nothing else. */
async function checkParts(
  next: Buffer,
  nextDoc: Doc,
  parts: readonly Part[],
  ask: PagesAsk,
): Promise<Gone[]> {
  const from: [Doc, string | undefined][] = [];
  const places: { page: number; rect: readonly number[] }[] = [];
  let first = 0;
  for (const [given, wanted] of parts) {
    const numbers = pagesIn(wanted ?? '1-', docOf(await opened(given)).count);
    const { bytes, gone } = await withoutSigned(given.bytes, numbers, ask);
    await checkGone(next, first, numbers, gone);
    await checkShown(bytes, numbers, next, first);
    for (const [i, n] of numbers.entries())
      for (const { place } of gone)
        if (place?.page === n + 1) places.push({ page: first + i, rect: place.rect });
    from.push([docOf(await opened({ ...given, bytes })), wanted]);
    first += numbers.length;
  }
  await checkPages(nextDoc, from);
  await checkOnlyPages(next);
  if (places.length === 0) return [];
  const pdf = await loaded(await library(), next, false);
  return places.map(({ page, rect }) => ({ page, area: areaOf(pdf.getPage(page), rect) }));
}
const sourceAt = (input: number): InputName => {
  const name = SOURCES[input];
  if (name === undefined) throw wrong(`there is no file ${input + 1}`);
  return name;
};
async function textsOf(doc: Doc): Promise<{ pages: string[] }> {
  const pages: string[] = [];
  for (let i = 0; i < doc.count; i++) pages.push((await doc.unit(i)).text);
  return { pages };
}
const isPdf = (bytes: Buffer): boolean => bytes.subarray(0, 1024).includes('%PDF-');
/** Each sheet as it is shown: a line for each row, and a tab between its cells. */
async function cellTexts(book: Book): Promise<{ pages: string[] }> {
  const pages: string[] = [];
  for (const { name } of book.entries) {
    const grid = (await book.sheet(name))?.grid;
    const lines: string[] = [];
    for (let row = 0; grid !== undefined && row < grid.rows; row++) {
      const [from, to] = grid.bounds(row);
      const cells: string[] = [];
      for (let cell = from; cell < to; cell++) cells.push(grid.shown(cell));
      lines.push(cells.join('\t'));
    }
    pages.push(lines.join('\n'));
  }
  return { pages };
}
/** So much of a Word file is told, in characters. */
const MOST_WORDS = 100_000;
async function beginningOf(doc: Doc): Promise<string> {
  let text = '';
  for (let i = 0; i < doc.count && text.length < MOST_WORDS; i++) text += `${(await doc.unit(i)).text}\n`;
  return text.slice(0, MOST_WORDS);
}
/** The old bytes stand, a page with text reads as before, and each page that got words has them. */
async function checkWords(
  old: Buffer,
  next: Buffer,
  was: Doc,
  now: Doc,
  pages: readonly WordsOnPage[],
): Promise<void> {
  if (!next.subarray(0, old.length).equals(old))
    throw failed('what was in the file is not the same any more');
  if (was.count !== now.count) throw failed('it has another number of pages');
  const given = new Map(pages.map((p) => [p.page, p.lines]));
  const dense = (text: string): string => text.normalize('NFC').replaceAll(/\s+/g, '');
  for (let i = 0; i < now.count; i++) {
    const [{ text: before }, { text: after, at }] = [await was.unit(i), await now.unit(i)];
    const lines = given.get(i);
    if (lines === undefined) {
      if (before !== after) throw failed(`${at} reads otherwise than before`);
      continue;
    }
    const all = dense(after);
    if (lines.some((line) => !all.includes(dense(line.text)))) throw failed(`${at} has not all of its words`);
  }
}
const docOf = (o: Opened): Doc => {
  if (!('doc' in o)) throw failed('it is no text');
  return o.doc;
};
async function sidesOf(old: Buffer, next: Buffer, isText: boolean): Promise<{ old: Side; next: Side }> {
  if (isText) return { old: plainSide(old), next: plainSide(next) };
  return { old: packageSide(await Package.open(old)), next: packageSide(await Package.open(next)) };
}

/**
 * The cells as they were asked for, and those that went with a signature. The writer may only write a place in its own way,
 * and mark a formula as text.
 */
function asked(
  changes: readonly SetCells[],
  { cells = [] }: Stated,
  emptied: readonly OneCell[] = [],
): OneCell[] {
  const key = (sheet: string, ref: string): string =>
    `${sheet.toLowerCase()}!${ref.replaceAll('$', '').toUpperCase()}`;
  const wanted = new Map(
    changes.flatMap((c) =>
      c.cells.map((x) => [key(c.sheet, x.ref), x.value === '' ? null : x.value] as const),
    ),
  );
  for (const c of emptied) wanted.set(key(c.sheet, c.ref), c.value);
  const isAll = cells.length === wanted.size && cells.every((c) => wanted.has(key(c.sheet, c.ref)));
  if (!isAll) throw failed('other cells were changed than those that were named');
  return cells.map((c) => ({ ...c, value: wanted.get(key(c.sheet, c.ref)) ?? null }));
}

/** The fields hold what was asked for, and all others what they held. */
async function checkFields(old: Buffer, next: Buffer, fields: FieldValues): Promise<void> {
  const [before, after] = [await valuesIn(old), await valuesIn(next)];
  if (before.size !== after.size) throw failed('a field is missing');
  for (const [name, was] of before) {
    const given = Object.hasOwn(fields, name) ? fields[name] : undefined;
    const wanted = given === undefined ? was : typeof given === 'boolean' ? (given ? 'yes' : 'no') : given;
    const now = after.get(name) ?? '';
    if (now.replaceAll(/\r\n?/g, '\n') !== wanted.replaceAll(/\r\n?/g, '\n'))
      throw failed(
        `the field "${name.slice(0, 80)}" ${given === undefined ? 'has changed' : 'does not read back'}`,
      );
  }
}
async function checkPages(next: Doc, from: readonly (readonly [Doc, string | undefined])[]): Promise<void> {
  let n = 0;
  for (const [doc, wanted] of from)
    for (const i of pagesIn(wanted ?? '1-', doc.count)) {
      const [was, now] = [await doc.unit(i), await next.unit(n++)];
      // What a script would show is not in the new file, which has none. The pictures of the fields are compared apart.
      if (withoutShown(was.text) !== withoutShown(now.text))
        throw failed(`${was.at} of the source reads otherwise in the new file`);
    }
  if (n !== next.count) throw failed('it has another number of pages');
}
