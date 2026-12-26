import type { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFPage, PDFRef } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { DocFault, broken, wrong } from '../limits.ts';
import type { ChangedPdf } from './change.ts';
import { Layers, hasLostLayer, pack } from './layers.ts';
import { sweep } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import { type Doubt } from './by-hand.ts';
import { isSigned, signaturesIn } from './signatures.ts';
import { OF_DIGITAL, type PagesAsk, signaturesOff } from './signed-pages.ts';
import { nameOf } from './take-out.ts';

/** `1-3, 7, 9-` as numbers from 0, in the order in which they are given. */
export function pagesIn(text: string, count: number): number[] {
  const out: number[] = [];
  for (const piece of text.split(',')) {
    const m = /^\s*(\d{1,6})\s*(?:(-)\s*(\d{1,6})?)?\s*$/.exec(piece);
    const from = Number(m?.[1] ?? 0);
    const to = m?.[2] === undefined ? from : m[3] === undefined ? count : Number(m[3]);
    if (m === null || from < 1 || to < from)
      throw wrong(`"${short(text, 60)}" names no pages. Give them as "1-3, 7"`);
    if (to > count) throw new DocFault('not_found', `there is no page ${to}: the file has ${count}`);
    for (let n = from; n <= to; n++) out.push(n - 1);
  }
  if (out.length > MOST_PAGES) throw wrong(`more than ${MOST_PAGES} pages cannot be put into one file here`);
  return out;
}
const MOST_PAGES = 5_000;

const NOT_IN_PAGES = 'The publisher\u2019s own signature is not in the new file.';
/** Takes signatures off the pages, as what they show would say that somebody has signed the new file. */
function dropSignatures(l: Library, pdf: PDFDocument): void {
  const [FT, V, PARENT, ANNOTS] = ['FT', 'V', 'Parent', 'Annots'].map((n) => l.PDFName.of(n)) as [
    ...[PDFName, PDFName, PDFName, PDFName],
  ];
  const isOfSignature = (d: PDFDict): boolean => {
    let isSignature = false;
    let hasValue = false;
    for (let [x, n]: [unknown, number] = [d, 0]; x instanceof l.PDFDict && n < 32; n++) {
      isSignature ||= String(x.lookup(FT)) === '/Sig';
      hasValue ||= x.has(V);
      x = x.lookup(PARENT);
    }
    return isSignature && hasValue;
  };
  for (const page of pdf.getPages()) {
    const all = page.node.Annots();
    if (all === undefined) continue;
    const left = all.asArray().filter((_, i) => {
      const d = all.lookup(i);
      return !(d instanceof l.PDFDict && isOfSignature(d));
    });
    page.node.set(ANNOTS, pdf.context.obj(left));
  }
}

/** Places on a page that play or start something of their own. */
const PLAYS = ['/Movie', '/Screen', '/RichMedia', '/3D', '/Sound'];
/** What programs keep with a page for themselves, and files that hang on it. */
const PRIVATE = ['PieceInfo', 'AF'];
const TURNS = ['/NextPage', '/PrevPage', '/FirstPage', '/LastPage'];
const WEB = /^(?:https?|mailto):/i;
/** A jump that a place on a page makes, found again after the copy by its number among the places of that page. */
interface Jump {
  page: number;
  place: number;
  to: number;
  view: PDFObject[];
}

/**
 * Leaves of what a page can start only a link to the web and a jump inside the file (SEC-201, SEC-296), and cuts what ties
 * a place to the rest of the old file. Gives the jumps, which must lead to the new pages, and how much was taken out.
 */
function onlyLinks(
  l: Library,
  pdf: PDFDocument,
  wanted: ReadonlySet<number>,
): { jumps: Jump[]; out: number; files: number } {
  const key = (name: string): PDFName => l.PDFName.of(name);
  const pages = pdf.getPages();
  const jumps: Jump[] = [];
  let [out, files] = [0, 0];
  const cut = (d: PDFDict, name: string): void => {
    if (d.delete(key(name))) out += 1;
  };
  for (const page of wanted) {
    const { node } = pages[page] as PDFPage;
    for (const name of ['AA', 'PresSteps']) cut(node, name);
    const annots = node.Annots();
    if (annots === undefined) continue;
    const left = annots.asArray().filter((_, i) => {
      const d = annots.lookup(i);
      const kind = d instanceof l.PDFDict ? String(d.lookup(key('Subtype'))) : '';
      if (kind === '/FileAttachment') files += 1;
      if (PLAYS.includes(kind)) out += 1;
      return kind !== '/FileAttachment' && !PLAYS.includes(kind);
    });
    node.set(key('Annots'), pdf.context.obj(left));
    for (const [place, ref] of left.entries()) {
      const d = pdf.context.lookup(ref);
      if (!(d instanceof l.PDFDict)) continue;
      for (const name of ['AA', 'PA']) cut(d, name);
      d.delete(key('P'));
      if (String(d.lookup(key('Subtype'))) !== '/Popup') alone(l, pdf, ref, d);
      const action = d.lookup(key('A'));
      const dest =
        d.lookup(key('Dest')) ??
        (action instanceof l.PDFDict && kindOf(l, action) === '/GoTo' ? action.lookup(key('D')) : undefined);
      d.delete(key('Dest'));
      d.delete(key('A'));
      if (dest !== undefined) {
        const [to, ...view] = destination(l, pdf, dest)?.asArray() ?? [];
        jumps.push({
          page,
          place,
          to: pages.findIndex((p) => p.ref === to),
          view: view.map((v) => pdf.context.lookup(v) ?? l.PDFNull),
        });
      } else if (action !== undefined) {
        const plain = action instanceof l.PDFDict ? plainAction(l, action) : null;
        if (plain === null) out += 1;
        else d.set(key('A'), pdf.context.obj(plain));
      }
      if (action instanceof l.PDFDict && action.has(key('Next'))) out += 1;
    }
  }
  return { jumps, out, files };
}
/** What a place of a field has from the field above it, which may stand on other pages too. */
const FROM_FIELD = ['FT', 'Ff', 'V', 'DA', 'Q', 'MaxLen', 'Opt', 'TU'];
/**
 * Ties a place to no other one. What it had from the fields above it comes into one field for it alone: a place that is a
 * field itself is drawn anew by the Mac, in letters of another size, and one below a field is drawn as it was (E10).
 */
function alone(l: Library, pdf: PDFDocument, ref: PDFObject, d: PDFDict): void {
  const [PARENT, T] = [l.PDFName.of('Parent'), l.PDFName.of('T')];
  let above = d.lookup(PARENT);
  // Without its name a box would no longer say which one it is, and two places on a page would be told for one.
  const whole = nameOf(l, d);
  d.delete(PARENT);
  if (!(above instanceof l.PDFDict) || String(d.lookup(l.PDFName.of('Subtype'))) !== '/Widget') return;
  const field = pdf.context.obj({}) as PDFDict;
  for (let n = 0; above instanceof l.PDFDict && n < 32; n++, above = above.lookup(PARENT))
    for (const name of FROM_FIELD.map((x) => l.PDFName.of(x))) {
      const value = above.get(name);
      if (value !== undefined && !d.has(name) && !field.has(name)) field.set(name, value);
    }
  d.delete(T);
  if (whole !== '') field.set(T, l.PDFHexString.fromText(whole));
  if (ref instanceof l.PDFRef) field.set(l.PDFName.of('Kids'), pdf.context.obj([ref]));
  d.set(PARENT, pdf.context.register(field));
}
const kindOf = (l: Library, action: PDFDict): string => String(action.lookup(l.PDFName.of('S')));
function plainAction(l: Library, action: PDFDict): Record<string, PDFObject> | null {
  const [S, N, address] = ['S', 'N', 'URI'].map((n) => action.lookup(l.PDFName.of(n)));
  if (kindOf(l, action) === '/Named' && N instanceof l.PDFName && TURNS.includes(String(N)))
    return { S: S as PDFName, N };
  const isText = address instanceof l.PDFString || address instanceof l.PDFHexString;
  if (kindOf(l, action) === '/URI' && isText && WEB.test(address.decodeText()))
    return { S: S as PDFName, URI: address };
  return null;
}
/** Where a jump leads: a place itself, or the one that the file keeps under this name. */
function destination(l: Library, pdf: PDFDocument, dest: PDFObject): PDFArray | null {
  if (dest instanceof l.PDFArray) return dest;
  const inner = (o: PDFObject | undefined): PDFArray | null => {
    const at = o instanceof l.PDFDict ? o.lookup(l.PDFName.of('D')) : o;
    return at instanceof l.PDFArray ? at : null;
  };
  const dict = (d: PDFDict | undefined, name: string): PDFDict | undefined => {
    const o = d?.lookup(l.PDFName.of(name));
    return o instanceof l.PDFDict ? o : undefined;
  };
  if (dest instanceof l.PDFName) return inner(dict(pdf.catalog, 'Dests')?.lookup(dest));
  if (!(dest instanceof l.PDFString || dest instanceof l.PDFHexString)) return null;
  const name = dest.decodeText();
  const open = [dict(dict(pdf.catalog, 'Names'), 'Dests')];
  const seen = new Set<PDFDict>();
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    const names = node.lookup(l.PDFName.of('Names'));
    if (names instanceof l.PDFArray)
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const at = names.lookup(i);
        if ((at instanceof l.PDFString || at instanceof l.PDFHexString) && at.decodeText() === name)
          return inner(names.lookup(i + 1));
      }
    const kids = node.lookup(l.PDFName.of('Kids'));
    if (kids instanceof l.PDFArray)
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof l.PDFDict) open.push(kid);
      }
  }
  return null;
}

const many = (n: number, one: string, more: string): string => (n === 1 ? `1 ${one}` : `${n} ${more}`);

/** Some pages of one file, for a new one. `turn`: clockwise, on top of the turn that they have. */
export interface PagesPart {
  bytes: Buffer;
  pages: string | undefined;
  turn?: number;
  /** Before each note about this file. */
  says: string;
}
export const pagesOf = (
  bytes: Buffer,
  o: { keep?: string; add?: string } & PagesAsk,
  other?: Buffer,
): Promise<ChangedPdf> =>
  pagesFrom(
    [
      { bytes, pages: o.keep, says: '' },
      ...(other === undefined ? [] : [{ bytes: other, pages: o.add, says: 'Of the second file: ' }]),
    ],
    o,
  );

/**
 * A new file of pages of one PDF or several, part behind part. Nothing of the pages that were not asked for is in it, also
 * not where a link or a field has led to them.
 */
export async function pagesFrom(parts: readonly PagesPart[], o: PagesAsk): Promise<ChangedPdf> {
  const l = await library();
  const next = await l.PDFDocument.create({ updateMetadata: false });
  const notes: string[] = [];
  const takenOut: string[] = [];
  const doubts: (Doubt & { isOfOther: boolean })[] = [];
  const layers = new Layers(l, next);
  let [out, lost, files] = [0, 0, 0];
  for (const [part, { bytes: file, pages: wanted, turn = 0, says }] of parts.entries()) {
    const from = await loaded(l, file, false);
    const signatures = signaturesIn(l, from, file);
    const count = from.getPageCount();
    if (count === 0) throw broken('it has no page');
    const numbers = pagesIn(wanted ?? '1-', count);
    const hasFields = (from.catalog.getAcroForm()?.getAllFields().length ?? 0) > 0;
    const off = await signaturesOff(l, from, file, numbers, o);
    takenOut.push(...off.takenOut);
    doubts.push(...off.doubts.map((d) => ({ ...d, isOfOther: part > 0 })));
    notes.push(...off.notes.map((n) => `${says}${n}`));
    if (isSigned(signatures)) {
      dropSignatures(l, from);
      if (signatures.others === 0 && !off.notes.some((n) => n.startsWith(OF_DIGITAL)))
        notes.push(NOT_IN_PAGES);
    }
    if (hasFields) notes.push('Fields of a form are only seen in the new file and cannot be filled there.');
    const links = onlyLinks(l, from, new Set(numbers));
    out += links.out;
    files += links.files;
    const [first] = numbers;
    if (first !== undefined) pack(l, from, from.getPage(first).node);
    const at = new Map<number, PDFPage>();
    const copies = await next.copyPages(from, numbers);
    layers.unpack(copies.map((p) => p.node));
    for (const [i, page] of copies.entries()) {
      const n = numbers[i] as number;
      if (turn > 0) page.setRotation(l.degrees((page.getRotation().angle + turn) % 360));
      next.addPage(page);
      if (!at.has(n)) at.set(n, page);
    }
    for (const { page, place, to, view } of links.jumps) {
      const target = at.get(to);
      const d = at.get(page)?.node.Annots()?.lookup(place);
      if (target === undefined) lost += 1;
      else if (d instanceof l.PDFDict) d.set(l.PDFName.of('Dest'), next.context.obj([target.ref, ...view]));
    }
  }
  // A picture or a mark on a page may have them too.
  for (const [, o] of next.context.enumerateIndirectObjects()) {
    const d = o instanceof l.PDFStream ? o.dict : o;
    if (d instanceof l.PDFDict) for (const name of PRIVATE) d.delete(l.PDFName.of(name));
  }
  // A small preview may show a page as it was before.
  for (const { node } of next.getPages()) node.delete(l.PDFName.of('Thumb'));
  notes.push(...layers.settle());
  const own = new Set<PDFRef>(next.getPages().map((p) => p.ref));
  sweep(
    l,
    next,
    (ref, o) => o instanceof l.PDFDict && String(o.get(l.PDFName.of('Type'))) === '/Page' && !own.has(ref),
  );
  if (out > 0)
    notes.push(
      `Taken out of the new file, as it starts something outside the pages: ${many(out, 'action', 'actions')}.`,
    );
  if (files > 0)
    notes.push(`Not in the new file: ${many(files, 'file that was', 'files that were')} attached to a page.`);
  if (lost > 0)
    notes.push(
      `${many(lost, 'link leads', 'links lead')} to a page that is not in the new file, and no longer does anything.`,
    );
  return {
    bytes: Buffer.from(await next.save({ useObjectStreams: false })),
    ...{ manifest: [], fields: [], notes: [...new Set(notes)] },
    ...(takenOut.length === 0 ? {} : { takenOut }),
    ...(doubts.length === 0 ? {} : { doubts }),
  };
}

const OUTWARD = [
  '/Launch',
  '/JavaScript',
  '/SubmitForm',
  '/ImportData',
  '/GoToR',
  '/GoToE',
  '/Rendition',
  '/Movie',
  '/Sound',
  '/RichMediaExecute',
];
/** What in a new file of pages starts something outside it, or belongs to no page of it. Null: nothing. */
export function outwardIn(l: Library, pdf: PDFDocument): string | null {
  if (hasLostLayer(l, pdf)) return 'a layer is in it, and nothing says whether it is switched on';
  const own = new Set<PDFRef>(pdf.getPages().map((p) => p.ref));
  const open: PDFObject[] = [];
  for (const [ref, o] of pdf.context.enumerateIndirectObjects()) {
    if (o instanceof l.PDFDict && String(o.get(l.PDFName.of('Type'))) === '/Page' && !own.has(ref))
      return 'a page that nobody asked for is in it';
    open.push(o);
  }
  // References are not followed: each object behind one is in the list itself.
  for (let o = open.pop(); o !== undefined; o = open.pop()) {
    if (o instanceof l.PDFArray) open.push(...o.asArray());
    const d = o instanceof l.PDFStream ? o.dict : o;
    if (!(d instanceof l.PDFDict)) continue;
    const has = (name: string): boolean => d.has(l.PDFName.of(name));
    if (has('AA') || has('JS') || has('OpenAction'))
      return 'a script or an action that starts by itself is in it';
    if (has('EF') || has('AF') || String(d.get(l.PDFName.of('Subtype'))) === '/FileAttachment')
      return 'a file is attached to it';
    if (has('PieceInfo')) return 'private data of a program is in it';
    const kind = String(d.lookup(l.PDFName.of('S')));
    if (OUTWARD.includes(kind)) return `an action of the kind ${kind.slice(1)} is in it`;
    if (o instanceof l.PDFStream && has('F')) return 'a part of it lies in another file';
    for (const [, x] of d.entries()) open.push(x);
  }
  return null;
}
