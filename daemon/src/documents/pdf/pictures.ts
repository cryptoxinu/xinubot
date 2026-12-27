import type { PDFDict, PDFDocument, PDFRawStream, PDFRef } from '@cantoo/pdf-lib';
import { failed, tooLarge } from '../limits.ts';
import { type Library, library, loaded } from './library.ts';

/** More pictures than this are looked at by nobody here, and that is said. */
const MOST_PICTURES = 200;
/** A picture that is smaller, in dots, shows no word. */
const LEAST = 8;
/** Points for each dot, so that a page that is drawn at 200 dots an inch shows each dot of its picture. */
const POINTS = 72 / 200;
/** A small picture is shown larger, up to this many times, until its longer side has so many dots. */
const [LARGER, ENOUGH] = [3, 1_600];
/** What one page may have, in dots, and its longer side in points, as no program shows a larger one. */
const [MOST_DOTS, LONGEST] = [30_000_000, 14_000];
/** What belongs to a picture and changes how it shows: each of it that is a picture has a page of its own. */
const BESIDE = ['SMask', 'Mask', 'SMaskInData', 'OC', 'Metadata', 'Alternates', 'OPI', 'StructParent'];

interface Found {
  picture: PDFRawStream;
  wide: number;
  high: number;
  /** How the page that shows it is turned. */
  turns: number;
}

/** Every picture in the file, whether a page shows it or not. */
function picturesIn(l: Library, pdf: PDFDocument): Found[] {
  const N = (name: string) => l.PDFName.of(name);
  const turns = new Map<PDFRef, number>();
  for (const page of pdf.getPages()) {
    const all = page.node.Resources()?.lookup(N('XObject'));
    if (all instanceof l.PDFDict)
      for (const ref of all.values()) if (ref instanceof l.PDFRef) turns.set(ref, page.getRotation().angle);
  }
  const out: Found[] = [];
  for (const [ref, o] of pdf.context.enumerateIndirectObjects()) {
    if (!(o instanceof l.PDFRawStream) || String(o.dict.lookup(N('Subtype'))) !== '/Image') continue;
    const [wide, high] = [sizeOf(l, o.dict, 'Width'), sizeOf(l, o.dict, 'Height')];
    if (wide >= LEAST && high >= LEAST) out.push({ picture: o, wide, high, turns: turns.get(ref) ?? 0 });
  }
  if (out.length > MOST_PICTURES) throw tooLarge(`it holds more than ${MOST_PICTURES} pictures`);
  return out;
}
function sizeOf(l: Library, dict: PDFDict, key: string): number {
  const n = dict.lookup(l.PDFName.of(key));
  return n instanceof l.PDFNumber ? n.asNumber() : 0;
}

/**
 * A new file in which each picture of this one stands alone on a page of its own, bare of whatever covers it, so that a reader
 * sees what is under a box.
 */
export async function picturesAlone(bytes: Buffer): Promise<Buffer> {
  const l = await library();
  const pdf = await loaded(l, bytes, false);
  const next = await l.PDFDocument.create({ updateMetadata: false });
  const copier = l.PDFObjectCopier.for(pdf.context, next.context);
  for (const { picture, wide, high, turns } of picturesIn(l, pdf)) {
    const dict = picture.dict.clone(pdf.context);
    for (const key of BESIDE) dict.delete(l.PDFName.of(key));
    const own = next.context.register(copier.copy(l.PDFRawStream.of(dict, picture.contents)));
    const larger = Math.max(1, Math.min(LARGER, ENOUGH / Math.max(wide, high)));
    const scale = Math.min(
      larger,
      Math.sqrt(MOST_DOTS / (wide * high)),
      LONGEST / (Math.max(wide, high) * POINTS),
    );
    const [w, h] = [wide * scale * POINTS, high * scale * POINTS];
    const page = next.addPage([w, h]);
    page.setRotation(l.degrees(turns));
    page.node.setXObject(l.PDFName.of('Im1'), own);
    const steps = next.context.stream(`q ${w} 0 0 ${h} 0 0 cm /Im1 Do Q`);
    page.node.addContentStream(next.context.register(steps));
  }
  // The library puts an empty page into a file without any.
  return Buffer.from(await next.save({ useObjectStreams: false }));
}

/** By another process: whether the new file has a page for each picture of the old one. Gives how many there are. */
export async function checkAlone(old: Buffer, next: Buffer): Promise<number> {
  const l = await library();
  const count = picturesIn(l, await loaded(l, old, false)).length;
  const pages = (await loaded(l, next, false)).getPages();
  const shown = pages.filter((page) => page.node.Resources()?.lookup(l.PDFName.of('XObject')) !== undefined);
  if (shown.length !== count) throw failed('a picture is missing');
  return count;
}
