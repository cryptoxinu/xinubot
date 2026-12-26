import type { PDFDict, PDFDocument, PDFObject, PDFRawStream, PDFRef } from '@cantoo/pdf-lib';
import type { Library } from './library.ts';

/** Where the index of a file puts an object: at a byte of it, or in a stream of many objects. */
type Place = { ref: PDFRef; at: number } | { ref: PDFRef; within: number };
interface Section {
  places: Place[];
  free: number[];
  /** Such a table hides objects that older viewers could not read, and names the stream that has them. */
  hidden?: number;
  dict: PDFDict;
}

const SPACE = String.raw`[\0\t\n\f\r ]`;
const HEADER = new RegExp(`^${SPACE}*(\\d+)${SPACE}+(\\d+)${SPACE}+obj`);
const TABLE = new RegExp(`^${SPACE}*xref${SPACE}+`);
const PART = new RegExp(`${SPACE}*(\\d+)${SPACE}+(\\d+)${SPACE}+`, 'y');
const ENTRY = new RegExp(`${SPACE}*(\\d+)${SPACE}+(\\d+)${SPACE}+([nf])`, 'y');
const LONGEST_HEADER = 64;
const MOST_BEFORE_START = 1024;

class Unsound extends Error {}
const need = <T>(x: T | undefined): T => {
  if (x === undefined) throw new Unsound();
  return x;
};

/**
 * A PDF that was changed has objects twice, and its index names the one that counts. The library does not ask the index:
 * it takes the last one in the file, which can be an outdated page or value. This puts the ones that count in their
 * place. False where the index does not hold for every object it names. Viewers then go by the order in the file too, so
 * the document has to be loaded anew.
 */
export async function takeWhatCounts(l: Library, pdf: PDFDocument, bytes: Buffer): Promise<boolean> {
  try {
    const { counting, root } = await countingIn(l, pdf, bytes);
    const catalog = counting.get(root);
    if (!(catalog instanceof l.PDFCatalog)) return false;
    for (const [ref, object] of counting) if (ref !== root) pdf.context.assign(ref, object);
    // The document holds on to the catalog that it began with, so that one gets what counts.
    pdf.context.trailerInfo.Root = root;
    pdf.context.assign(root, pdf.catalog);
    for (const key of pdf.catalog.keys()) pdf.catalog.delete(key);
    for (const [key, x] of catalog.entries()) pdf.catalog.set(key, x);
    return true;
  } catch {
    // Whatever is wrong in the index, or in an object where it points: it is no index to go by.
    return false;
  }
}

async function countingIn(
  l: Library,
  pdf: PDFDocument,
  bytes: Buffer,
): Promise<{ counting: Map<PDFRef, PDFObject>; root: PDFRef }> {
  // The places are counted from the first byte of the PDF, and some files have others before it.
  const file = bytes.subarray(Math.max(0, bytes.subarray(0, MOST_BEFORE_START).indexOf('%PDF-')));
  const sections = sectionsOf(l, pdf, file);
  const places = new Map<number, Place | null>();
  const add = (n: number, place: Place | null): void => {
    if (n !== 0 && !places.has(n)) places.set(n, place);
  };
  for (const { places: named, free, hidden } of sections) {
    for (const place of named) add(place.ref.objectNumber, place);
    if (hidden !== undefined)
      for (const place of streamAt(l, pdf, file, hidden).places) add(place.ref.objectNumber, place);
    for (const n of free) add(n, null);
  }
  const counting = new Map<PDFRef, PDFObject>();
  const packed = new Map<number, PDFRef[]>();
  for (const place of places.values()) {
    if (place === null) continue;
    if ('at' in place) counting.set(place.ref, objectAt(l, pdf, file, place.at, place.ref));
    else packed.set(place.within, [...(packed.get(place.within) ?? []), place.ref]);
  }
  for (const [within, refs] of packed) {
    const stream = counting.get(l.PDFRef.of(within));
    if (!(stream instanceof l.PDFRawStream)) throw new Unsound();
    const before = refs.map((ref) => pdf.context.lookup(ref));
    await l.PDFObjectStreamParser.forStream(stream).parseIntoContext();
    for (const [i, ref] of refs.entries()) {
      const object = pdf.context.lookup(ref);
      // What is still the one from before was not in this stream. Names and numbers are one wherever they stand.
      if (object === before[i] && (object instanceof l.PDFDict || object instanceof l.PDFArray))
        throw new Unsound();
      counting.set(ref, need(object));
    }
  }
  const root = sections.map((s) => s.dict.get(l.PDFName.of('Root'))).find((x) => x !== undefined);
  if (!(root instanceof l.PDFRef)) throw new Unsound();
  return { counting, root };
}

/** The parts of the index, the newest first. */
function sectionsOf(l: Library, pdf: PDFDocument, file: Buffer): Section[] {
  const [sections, seen] = [[] as Section[], new Set<number>()];
  let at: number | undefined = pdf.context.pdfFileDetails.prevStartXRef;
  while (at !== undefined && !seen.has(at)) {
    seen.add(at);
    const section = TABLE.test(file.toString('latin1', at, at + LONGEST_HEADER))
      ? tableAt(l, pdf, file, at)
      : streamAt(l, pdf, file, at);
    sections.push(section);
    at = numberIn(l, section.dict, 'Prev');
  }
  return sections;
}

function numberIn(l: Library, dict: PDFDict, key: string): number | undefined {
  const x = dict.get(l.PDFName.of(key));
  if (x === undefined) return undefined;
  if (!(x instanceof l.PDFNumber)) throw new Unsound();
  return x.asNumber();
}

function tableAt(l: Library, pdf: PDFDocument, file: Buffer, at: number): Section {
  const end = file.indexOf('trailer', at);
  if (end < 0) throw new Unsound();
  const text = file.toString('latin1', at, end);
  const [places, free]: [Place[], number[]] = [[], []];
  let next = need(TABLE.exec(text)?.[0]).length;
  const take = (what: RegExp): RegExpExecArray => {
    what.lastIndex = next;
    const found = what.exec(text);
    if (found === null) throw new Unsound();
    next = what.lastIndex;
    return found;
  };
  while (text.slice(next).trim() !== '') {
    const part = take(PART);
    let first = Number(part[1]);
    for (let i = 0; i < Number(part[2]); i++) {
      const [, where, generation, kind] = take(ENTRY);
      // Some programs count from one, though the first entry is always that of object 0.
      if (i === 0 && kind === 'f' && first === 1) first = 0;
      if (kind === 'n' && Number(where) > 0)
        places.push({ ref: l.PDFRef.of(first + i, Number(generation)), at: Number(where) });
      else free.push(first + i);
    }
  }
  const dict = parsed(l, pdf, file, end + 'trailer'.length);
  if (!(dict instanceof l.PDFDict)) throw new Unsound();
  const hidden = numberIn(l, dict, 'XRefStm');
  return { places, free, dict, ...(hidden === undefined ? {} : { hidden }) };
}

function streamAt(l: Library, pdf: PDFDocument, file: Buffer, at: number): Section {
  const object = objectAt(l, pdf, file, at);
  if (!(object instanceof l.PDFRawStream) || !isIndex(l, object)) throw new Unsound();
  const [places, free]: [Place[], number[]] = [[], []];
  for (const e of l.PDFXRefStreamParser.forStream(object).parseIntoContext()) {
    if (e.deleted || e.offset === 0) free.push(e.ref.objectNumber);
    else places.push(e.inObjectStream ? { ref: e.ref, within: e.offset } : { ref: e.ref, at: e.offset });
  }
  return { places, free, dict: object.dict };
}

const isIndex = (l: Library, stream: PDFRawStream): boolean =>
  stream.dict.get(l.PDFName.of('Type')) === l.PDFName.of('XRef');

function objectAt(l: Library, pdf: PDFDocument, file: Buffer, at: number, wanted?: PDFRef): PDFObject {
  const header = HEADER.exec(file.toString('latin1', at, at + LONGEST_HEADER));
  if (header === null) throw new Unsound();
  const ref = l.PDFRef.of(Number(header[1]), Number(header[2]));
  if (wanted !== undefined && ref !== wanted) throw new Unsound();
  return parsed(l, pdf, file, at + header[0].length);
}

const parsed = (l: Library, pdf: PDFDocument, file: Buffer, at: number): PDFObject =>
  l.PDFObjectParser.forBytes(file.subarray(at), pdf.context).parseObject();
