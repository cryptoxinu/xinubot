import type { JsonObject } from '@xinu/proto';
import { type Separator, decoded, readCsv, shapeOf } from './csv/read.ts';
import { mapOf, readWhole } from './describe.ts';
import { openWord } from './docx/read.ts';
import { type EntryDraft, bookEntries, docEntries } from './entries.ts';
import { DocFault, LIMITS, broken } from './limits.ts';
import { Package } from './package.ts';
import { openPdf } from './pdf/read.ts';
import { isHtml, openHtml } from './plain/html.ts';
import { openText } from './plain/text.ts';
import { openSlides } from './pptx/read.ts';
import { type FindArgs, type SampleArgs, find, sample } from './query/look.ts';
import { runQuery } from './query/run.ts';
import { type Doc, type ReadArgs, barePages, readDoc, withScans } from './text.ts';
import type { FileFacts, SheetQuery } from './types.ts';
import { type Book, openWorkbook } from './xlsx/workbook.ts';

/** The mark between the fields of a CSV file, for one that code reads wrong. */
interface Parted {
  separator?: Separator;
}
/** The words of pages that are pictures, as they were recognised before (L48b), by the number of the page. */
interface Scanned {
  scans?: Record<number, string>;
}
/** What is asked of one file. */
export type Ask =
  | ({ op: 'describe'; after?: string } & Parted)
  | ({ op: 'sample' } & SampleArgs & Parted)
  | ({ op: 'query'; query: SheetQuery } & Parted)
  | ({ op: 'find' } & FindArgs & Parted)
  | ({ op: 'read' } & ReadArgs & Scanned)
  /** Nothing but the entries for the search. */
  | ({ op: 'index' } & Scanned)
  /** Which pages of a PDF have no text of their own. */
  | { op: 'bare' };

/** Entries for the search, and whether all that the file holds is in them. */
export interface Entries {
  entries: EntryDraft[];
  isWhole: boolean;
}
export interface Parsed {
  /** What the bytes are, whatever the name says. */
  kind: string;
  answer: JsonObject;
  entries?: Entries;
}

const START = { ole: 'd0cf11e0a1b11ae1', zip: '504b0304', pdf: '255044462d' };
/** Kinds that no reader of ours takes, and what helps. The name is the last thing that is asked. */
const CLOSED: Record<string, string> = {
  ...{ numbers: 'Numbers', pages: 'Pages', key: 'Keynote' },
};
const saveAs = (what: string): DocFault =>
  new DocFault(
    'unsupported',
    `${what} cannot be read. Ask for a copy saved as .xlsx, .csv, .docx, .pptx or .pdf`,
  );

const locked = (): DocFault =>
  new DocFault('unsupported', 'the file is protected with a password. Ask for a copy saved without one');

type Opened = { book: Book } | { doc: Doc };
/** How a file is opened: the day on which that is, and the mark between the fields of a CSV when somebody states it. */
export interface Opening {
  today: string;
  separator?: Separator | undefined;
}
/** Decides by the bytes what a file is. A name can say anything. */
export async function open(bytes: Buffer, name: string, o: Opening): Promise<Opened> {
  const head = bytes.subarray(0, 8).toString('hex');
  const suffix = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (head.startsWith(START.ole)) {
    if (bytes.includes(Buffer.from('EncryptedPackage', 'utf16le'))) throw locked();
    throw saveAs('a file of the old Office kind (.xls, .doc, .ppt)');
  }
  // Some programs put a few bytes before the mark of a PDF.
  if (bytes.subarray(0, 1024).includes(Buffer.from(START.pdf, 'hex'))) return { doc: await openPdf(bytes) };
  if (!head.startsWith(START.zip)) {
    if (suffix === 'rtf' || bytes.subarray(0, 5).toString('latin1') === '{\\rtf') throw saveAs('an RTF file');
    return openPlain(bytes, suffix, o);
  }
  const closed = CLOSED[suffix];
  if (closed !== undefined) throw saveAs(`a file of ${closed}`);
  const p = await Package.open(bytes);
  const main = p.related('', 'officeDocument');
  if (main === null || !p.has(main)) {
    if (p.names.some((n) => /\.iwa$|^index\.zip$/i.test(n)))
      throw saveAs('a file of Numbers, Pages or Keynote');
    throw p.has('mimetype') ? saveAs('an OpenDocument file') : broken('it is no Office file');
  }
  if (main.endsWith('.bin')) throw saveAs('a binary workbook (.xlsb)');
  switch (await rootOf(p, main)) {
    case 'workbook':
      return { book: await openWorkbook(p, main, o.today) };
    case 'document':
      return { doc: await openWord(p, main) };
    case 'presentation':
      return { doc: await openSlides(p, main) };
    default:
      throw broken('its main part is no workbook, text or deck');
  }
}
/** Names of files that hold a table as text. */
const TABLES = new Set(['csv', 'tsv', 'tab', 'psv']);
/** A web page, a table or another text. A letter with some commas is no table, whatever asks for it. */
function openPlain(bytes: Buffer, suffix: string, { today, separator }: Opening): Opened {
  const text = decoded(bytes);
  if (separator !== undefined) return { book: readCsv(text, separator === 'tab', today, separator) };
  const head = text.bytes.subarray(0, 4096).toString('utf8');
  if (/^\s*<\?xml[^]*(?:schemas-microsoft-com:office|<\?mso-application)/i.test(head))
    throw saveAs('an Office file of the old XML kind');
  if (isHtml(head)) return { doc: openHtml(text.bytes.toString('utf8'), text) };
  const { mark, share, lines } = shapeOf(text.bytes);
  const isNamed = TABLES.has(suffix);
  const isMarkup = /^\s*(?:<\?xml|[{[]\s*["{[\]}])/.test(head);
  const isTable = isNamed ? mark === null || share >= 0.5 : mark !== null && share >= 0.8 && lines > 1;
  return isTable && !isMarkup
    ? { book: readCsv(text, suffix === 'tsv' || suffix === 'tab', today) }
    : { doc: openText(text.bytes.toString('utf8'), text) };
}
async function rootOf(p: Package, part: string): Promise<string> {
  let root = '';
  await p.xml(part, { open: (tag) => (root ||= tag) });
  return root;
}

/** Answers one question about one file. `sent`: the file came by a transfer, which may bring less. */
export async function parse(
  bytes: Buffer,
  file: { name: string; tag: string; withEntries: boolean; today: string },
  ask: Ask,
): Promise<Parsed> {
  if (bytes.length === 0) throw broken('it is empty');
  if (bytes.length > LIMITS.placeBytes)
    throw new DocFault('too_large', `the file is larger than ${LIMITS.placeBytes / 1024 / 1024} MB`);
  const opened = await open(bytes, file.name, {
    today: file.today,
    separator: 'separator' in ask ? ask.separator : undefined,
  });
  const { kind } = 'doc' in opened ? opened.doc : opened.book;
  return { kind, ...(await answer(opened, bytes.length, file, ask)) };
}

async function answer(
  opened: Opened,
  size: number,
  { name, tag, withEntries }: { name: string; tag: string; withEntries: boolean },
  ask: Ask,
): Promise<Omit<Parsed, 'kind'>> {
  if ('doc' in opened) {
    if (ask.op === 'bare') return { answer: json(await barePages(opened.doc)) };
    const doc = 'scans' in ask ? withScans(opened.doc, ask.scans) : opened.doc;
    if (ask.op === 'index') return { answer: {}, entries: await docEntries(doc, name) };
    if (ask.op !== 'read')
      throw new DocFault(
        'unsupported',
        `this is ${doc.kind === 'html' ? 'a web page' : `a ${doc.kind} file`} and has no table of cells. Use the tool doc`,
      );
    const said = json(await readDoc(doc, tag, ask));
    return withEntries ? { answer: said, entries: await docEntries(doc, name) } : { answer: said };
  }
  const { book } = opened;
  const facts: FileFacts = { name: name, kind: book.kind, tag, size };
  switch (ask.op) {
    case 'describe': {
      const whole = await readWhole(book);
      const said = json(mapOf(book, facts, whole, ask.after));
      return withEntries && ask.after === undefined
        ? { answer: said, entries: bookEntries(name, whole) }
        : { answer: said };
    }
    case 'index':
      return { answer: {}, entries: bookEntries(name, await readWhole(book)) };
    case 'sample':
      return { answer: json(await sample(book, ask)) };
    case 'query':
      return { answer: json(await runQuery(book, tag, ask.query)) };
    case 'find':
      return { answer: json(await find(book, ask)) };
    case 'read':
    case 'bare':
      throw new DocFault(
        'unsupported',
        `this is a ${book.kind} file. Use the tool sheet, which works out its figures`,
      );
  }
}
/** What we made ourselves is plain data. */
const json = (value: object): JsonObject => value as JsonObject;
