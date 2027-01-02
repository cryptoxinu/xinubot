import type { JsonObject } from '@xinu/proto';
import { tagOfBoth } from './answer.ts';
import { type Separator, decoded, readCsv, shapeOf } from './csv/read.ts';
import { mapOf, readWhole } from './describe.ts';
import { openWord } from './docx/read.ts';
import { type EntryDraft, bookEntries, docEntries } from './entries.ts';
import { DocFault, LIMITS, broken, locked, wrong } from './limits.ts';
import { Package } from './package.ts';
import { openGoogleSheet } from './online/google.ts';
import { isOfx } from './ofx/nodes.ts';
import { readOfx } from './ofx/read.ts';
import { openPdf } from './pdf/read.ts';
import { isHtml, openHtml } from './plain/html.ts';
import { openText } from './plain/text.ts';
import { openSlides } from './pptx/read.ts';
import { type FindArgs, type SampleArgs, find, sample } from './query/look.ts';
import { runQuery } from './query/run.ts';
import { type WholeArgs, wholeTable } from './query/whole.ts';
import { docSigned, isFirstLook, officeSigned } from './reads-signed.ts';
import type { Given, InputName, Request } from './request.ts';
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
  /** Every row of a table, for code. No model is given it. */
  | ({ op: 'rows' } & WholeArgs & Parted)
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

export type Opened = { book: Book } | { doc: Doc };
/** How a file is opened: the day on which that is, and the mark between the fields of a CSV when somebody states it. */
export interface Opening extends Pick<Given, 'hasOwnFlag' | 'form'> {
  today: string;
  separator?: Separator | undefined;
  /** Who asks knows the names of its columns. */
  isExport?: boolean;
}
/** Decides by the bytes what a file is. A name can say anything. */
export async function open(bytes: Buffer, name: string, o: Opening): Promise<Opened> {
  if (o.form === 'gsheet') return { book: openGoogleSheet(bytes, o.today) };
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
      return { book: await openWorkbook(p, main, { today: o.today, hasOwnFlag: o.hasOwnFlag === true }) };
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
function openPlain(bytes: Buffer, suffix: string, { today, separator, isExport }: Opening): Opened {
  const text = decoded(bytes);
  // Before the mark between fields: whoever states one takes the file for a CSV, and it is none.
  if (isOfx(text.bytes.subarray(0, 4096).toString('utf8'))) return { book: readOfx(text, today) };
  if (separator !== undefined) return { book: readCsv(text, separator === 'tab', today, separator) };
  const head = text.bytes.subarray(0, 4096).toString('utf8');
  if (/^\s*<\?xml[^]*(?:schemas-microsoft-com:office|<\?mso-application)/i.test(head))
    throw saveAs('an Office file of the old XML kind');
  if (isHtml(head)) return { doc: openHtml(text.bytes.toString('utf8'), text) };
  const { mark, share, lines, isBelow } = shapeOf(text.bytes);
  const isNamed = TABLES.has(suffix);
  const isMarkup = /^\s*(?:<\?xml|[{[]\s*["{[\]}])/.test(head);
  // An export of a bank can have more lines around its table than in it.
  const isAlike = share >= 0.5 || isBelow || isExport === true;
  const isTable = isNamed ? mark === null || isAlike : mark !== null && share >= 0.8 && lines > 1;
  return isTable && !isMarkup
    ? { book: readCsv(text, suffix === 'tsv' || suffix === 'tab', today) }
    : { doc: openText(text.bytes.toString('utf8'), text) };
}
async function rootOf(p: Package, part: string): Promise<string> {
  let root = '';
  await p.xml(part, { open: (tag) => (root ||= tag) });
  return root;
}

/** The other file that a lookup reads its table from. */
interface Second {
  book: Book;
  tag: string;
}

/** Answers one question about one file, or about a table of it beside one of a second file. */
export async function parse(
  request: Extract<Request, { ask: Ask }>,
  bytesOf: (name: InputName) => Buffer,
): Promise<Parsed> {
  const { ask, files, today, withEntries } = request;
  const isExport = ask.op === 'rows' && ask.names !== undefined;
  const read = (name: InputName, separator?: Separator): Promise<Opened> => {
    const [given, bytes] = [files[name], bytesOf(name)];
    if (given === undefined || bytes.length === 0) throw broken('it is empty');
    if (bytes.length > LIMITS.placeBytes)
      throw new DocFault('too_large', `the file is larger than ${LIMITS.placeBytes / 1024 / 1024} MB`);
    return open(bytes, given.name, { ...given, today, separator, isExport });
  };
  const opened = await read('input', 'separator' in ask ? ask.separator : undefined);
  let other: Second | undefined;
  if (files.other !== undefined) {
    const second = await read('other', ask.op === 'query' ? ask.query.lookup?.separator : undefined);
    if (!('book' in second))
      throw wrong('the second file has no table of cells, so nothing can be looked up in it');
    other = { book: second.book, tag: files.other.tag };
  }
  const { kind } = 'doc' in opened ? opened.doc : opened.book;
  const { name = '', tag = '' } = files.input ?? {};
  return {
    kind,
    ...(await answer(
      opened,
      bytesOf('input'),
      { name, tag, withEntries, ...(other === undefined ? {} : { other }) },
      ask,
    )),
  };
}

async function answer(
  opened: Opened,
  bytes: Buffer,
  { name, tag, withEntries, other }: { name: string; tag: string; withEntries: boolean; other?: Second },
  ask: Ask,
): Promise<Omit<Parsed, 'kind'>> {
  if ('doc' in opened) {
    if (ask.op === 'bare') return { answer: json(await barePages(opened.doc)) };
    const doc = 'scans' in ask ? withScans(opened.doc, ask.scans) : opened.doc;
    if (ask.op === 'index') return { answer: {}, entries: await docEntries(doc, name) };
    if (ask.op !== 'read')
      throw wrong(
        `this is ${doc.kind === 'html' ? 'a web page' : `a ${doc.kind} file`} and has no table of cells. Use the tool doc`,
      );
    const read = await readDoc(doc, tag, ask);
    const signed = isFirstLook(ask) ? await docSigned(doc, bytes) : [];
    const said = json(signed.length === 0 ? read : { ...read, notes: [...signed, ...(read.notes ?? [])] });
    return withEntries ? { answer: said, entries: await docEntries(doc, name) } : { answer: said };
  }
  const { book } = opened;
  const facts: FileFacts = { name: name, kind: book.kind, tag, size: bytes.length };
  switch (ask.op) {
    case 'describe': {
      const whole = await readWhole(book);
      const map = mapOf(book, facts, whole, ask.after);
      const signed = book.kind.startsWith('xls') && ask.after === undefined ? officeSigned(bytes) : [];
      const said = json({ ...map, warnings: [...signed, ...map.warnings] });
      return withEntries && ask.after === undefined
        ? { answer: said, entries: bookEntries(name, whole) }
        : { answer: said };
    }
    case 'index':
      return { answer: {}, entries: bookEntries(name, await readWhole(book)) };
    case 'sample':
      return { answer: json(await sample(book, ask)) };
    case 'query': {
      const both = other === undefined ? tag : tagOfBoth(tag, other.tag);
      return { answer: json(await runQuery(book, both, ask.query, other?.book)) };
    }
    case 'find':
      return { answer: json(await find(book, ask)) };
    case 'rows':
      return { answer: json(await wholeTable(book, ask)) };
    case 'read':
    case 'bare':
      throw wrong(`this is a ${book.kind} file. Use the tool sheet, which works out its figures`);
  }
}
/** What we made ourselves is plain data. */
const json = (value: object): JsonObject => value as JsonObject;
