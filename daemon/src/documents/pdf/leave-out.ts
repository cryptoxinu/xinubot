import type { PDFDict, PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';
import type { Library } from './library.ts';
import type { Signatures } from './signatures.ts';

/** Keys of the catalog that speak of a signature or of the older form (XFA) beside the fields. */
const OF_CATALOG = ['Perms', 'DSS', 'NeedsRendering'];
const OF_PROGRAMS = [
  ...(['/Page', '/Catalog', '/Form'] as const).map((of) => [of, 'PieceInfo'] as const),
  ['/Page', 'Thumb'],
] as const;
/** Scripts that Adobe's designer adds to such a form. They warn whoever opens it that the older form cannot be shown. */
const OF_ADOBE = '!ADBE::';

const lookup = (l: Library, d: PDFDict | undefined, key: string): PDFDict | undefined => {
  const o = d?.lookup(l.PDFName.of(key));
  return o instanceof l.PDFDict ? o : undefined;
};

/** What may go from a document with the signature of its publisher: the dictionaries of the old file and their keys. */
export function leavable(l: Library, pdf: PDFDocument, signatures: Signatures): Map<PDFDict, string[]> {
  const all = new Map<PDFDict, string[]>([[pdf.catalog, OF_CATALOG]]);
  const form = pdf.catalog.getAcroForm()?.dict;
  if (form !== undefined) all.set(form, ['XFA', 'SigFlags']);
  const field = signatures.certified?.field;
  if (field != null) all.set(field, ['V']);
  // A small preview of a page, and what a program keeps for itself, may show it as it was.
  for (const [, o] of pdf.context.enumerateIndirectObjects()) {
    const d = o instanceof l.PDFStream ? o.dict : o;
    if (!(d instanceof l.PDFDict)) continue;
    const kind = [String(d.get(l.PDFName.of('Type'))), String(d.get(l.PDFName.of('Subtype')))];
    const keys = OF_PROGRAMS.flatMap(([of, key]) =>
      kind.includes(of) && d.has(l.PDFName.of(key)) ? [key] : [],
    );
    if (keys.length > 0) all.set(d, [...(all.get(d) ?? []), ...keys]);
  }
  const names = lookup(l, pdf.catalog, 'Names');
  const scripts = lookup(l, names, 'JavaScript')?.lookup(l.PDFName.of('Names'));
  if (names !== undefined && scripts instanceof l.PDFArray) {
    const texts = scripts
      .asArray()
      .filter((_, i) => i % 2 === 0)
      .map((o) => (o instanceof l.PDFString || o instanceof l.PDFHexString ? o.decodeText() : o.toString()));
    if (texts.every((t) => t.startsWith(OF_ADOBE))) all.set(names, ['JavaScript']);
  }
  return all;
}

/**
 * Fields that hold no value of their own and have a default one. While the older form (XFA) is there, programs read its
 * value for them. Without it some of them read the default as if somebody had filled it in.
 */
export function valueless(l: Library, pdf: PDFDocument): { dict: PDFDict; empty: PDFObject }[] {
  const form = pdf.catalog.getAcroForm();
  if (form?.dict.has(l.PDFName.of('XFA')) !== true) return [];
  return form.getAllFields().flatMap(([f]) => {
    if (!(f instanceof l.PDFAcroTerminal) || f instanceof l.PDFAcroSignature) return [];
    const holds = (key: string): boolean => f.getInheritableAttribute(l.PDFName.of(key)) !== undefined;
    if (holds('V') || !holds('DV')) return [];
    const empty = f instanceof l.PDFAcroButton ? l.PDFName.of('Off') : l.PDFString.of('');
    return [{ dict: f.dict, empty }];
  });
}

/** Takes them out, with everything that only they have led to, so that nothing of a broken signature is left. */
export function leaveOut(l: Library, pdf: PDFDocument, signatures: Signatures): void {
  for (const { dict, empty } of valueless(l, pdf)) dict.set(l.PDFName.of('V'), empty);
  for (const [d, keys] of leavable(l, pdf, signatures)) for (const key of keys) d.delete(l.PDFName.of(key));
  const form = pdf.catalog.getAcroForm();
  // Fields for a signature that are still empty are stated in the form.
  if (form?.getAllFields().some(([f]) => f instanceof l.PDFAcroSignature) === true)
    form.dict.set(l.PDFName.of('SigFlags'), l.PDFNumber.of(1));
  sweep(l, pdf);
}
/** Deletes every object that nothing in the file leads to. `isShut`: an object that no way may lead to. */
export function sweep(
  l: Library,
  pdf: PDFDocument,
  isShut: (ref: PDFRef, o: PDFObject | undefined) => boolean = () => false,
): void {
  const { context } = pdf;
  const { Root, Info, Encrypt, ID } = context.trailerInfo;
  const reached = new Set<PDFRef>();
  const open: (PDFObject | undefined)[] = [Root, Info, Encrypt, ID];
  while (open.length > 0) {
    const o = open.pop();
    if (o instanceof l.PDFRef) {
      if (reached.has(o) || isShut(o, context.lookup(o))) continue;
      reached.add(o);
      open.push(context.lookup(o));
    } else if (o instanceof l.PDFArray) for (const x of o.asArray()) open.push(x);
    else if (o instanceof l.PDFDict) for (const [, x] of o.entries()) open.push(x);
    else if (o instanceof l.PDFStream) open.push(o.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!reached.has(ref)) context.delete(ref);
}
