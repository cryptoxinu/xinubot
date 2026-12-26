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

/** Whether the form is described a second time, in the older way (XFA). */
export const hasOlder = (l: Library, pdf: PDFDocument): boolean =>
  pdf.catalog.getAcroForm()?.dict.has(l.PDFName.of('XFA')) === true;

/**
 * Fields that are empty only while the older form (XFA) is there. They have a default and no value of their own, so
 * programs read the value of the older form, and without it the default as if somebody had filled it in. `values`: how
 * each field reads now. One that reads as its default does so later as well.
 */
export function valueless(
  l: Library,
  pdf: PDFDocument,
  values: ReadonlyMap<string, string>,
): { dict: PDFDict; empty: PDFObject }[] {
  if (!hasOlder(l, pdf)) return [];
  return (pdf.catalog.getAcroForm()?.getAllFields() ?? []).flatMap(([f]) => {
    if (!(f instanceof l.PDFAcroTerminal) || f instanceof l.PDFAcroSignature) return [];
    const holds = (key: string): boolean => f.getInheritableAttribute(l.PDFName.of(key)) !== undefined;
    if (holds('V') || !holds('DV')) return [];
    const isButton = f instanceof l.PDFAcroButton;
    const now = values.get(f.getFullyQualifiedName() ?? '');
    if (now !== '' && !(isButton && now === 'no')) return [];
    return [{ dict: f.dict, empty: isButton ? l.PDFName.of('Off') : l.PDFString.of('') }];
  });
}

/** Takes them out, with everything that only they have led to, so that nothing of a broken signature is left. */
export function leaveOut(
  l: Library,
  pdf: PDFDocument,
  signatures: Signatures,
  values: ReadonlyMap<string, string>,
): void {
  for (const { dict, empty } of valueless(l, pdf, values)) dict.set(l.PDFName.of('V'), empty);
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
