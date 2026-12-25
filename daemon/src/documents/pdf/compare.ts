import type { PDFDict, PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';
import { DocFault, failed } from '../limits.ts';
import type { FieldValues } from './change.ts';
import { type Told, numbersIn, totalsIn } from './check-totals.ts';
import { leavable } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import { outwardIn } from './pages.ts';
import { picturesIn } from './read.ts';
import { holds, isSigned, signaturesIn } from './signatures.ts';

/** What filling a field may touch: its value, its picture and which of its pictures is shown. */
const OF_FIELD = ['V', 'AP', 'AS', 'I'];

/**
 * Holds the filled form against the old one, object by object from the catalog and from the trailer on. Beside the
 * fields that were named only that may be gone which belongs to the signature of the publisher and to the older form. Gives
 * the value of every field that had to change: those that were given, and those that the form works out from them. `told`:
 * what the answer says of the others.
 */
export async function checkFilled(
  old: Buffer,
  next: Buffer,
  fields: FieldValues,
  told: Told = {},
): Promise<FieldValues> {
  const l = await library();
  const [a, b] = [await loaded(l, old, false), await loaded(l, next, false)];
  const was = signaturesIn(l, a, old);
  const isAdded = next.subarray(0, old.length).equals(old);
  if (was.others > 0) throw failed('somebody has signed it');
  const isKept = isAdded && was.certified !== null;
  if (isKept && !holds(l, next, old.length, was.certified?.signature))
    throw failed('the signature is broken');
  if (isAdded && was.isOpened) throw failed('a signature stayed that nobody here can judge');
  if (!isAdded && !isSigned(was) && a.catalog.getAcroForm()?.dict.has(l.PDFName.of('XFA')) !== true)
    throw failed('the old file does not stand in it as it was');
  const free = new Map<PDFDict, readonly string[]>(isAdded ? [] : leavable(l, a, was));
  if (!isAdded) {
    if (isSigned(signaturesIn(l, b, next))) throw failed('a part of a signature is left in it');
    for (const [d, keys] of leavable(l, b, { ...was, certified: null }))
      for (const key of keys)
        if (key !== 'SigFlags' && d.has(l.PDFName.of(key))) throw failed(`${key} is left in it`);
  }
  const form = a.getForm();
  const totals = totalsIn(l, a, b, fields, told, await picturesIn(old));
  const all = { ...totals, ...fields, ...numbersIn(l, b, fields) };
  for (const name of Object.keys(all)) {
    const { acroField } = form.getField(name);
    for (const { dict } of [acroField, ...acroField.getWidgets()])
      free.set(dict, [...(free.get(dict) ?? []), ...OF_FIELD, ...(isKept ? [] : ['DA'])]);
  }
  same(l, a, b, free);
  return all;
}

/** That nothing of a signature came into a new file of pages, nothing that starts something, and no other page. */
export async function checkOnlyPages(next: Buffer): Promise<void> {
  const l = await library();
  const pdf = await loaded(l, next, false);
  if (isSigned(signaturesIn(l, pdf, next))) throw failed('a part of a signature is left in it');
  const outward = outwardIn(l, pdf);
  if (outward !== null) throw failed(outward);
}

function same(
  l: Library,
  a: PDFDocument,
  b: PDFDocument,
  free: ReadonlyMap<PDFDict, readonly string[]>,
): void {
  const pairs = new Map<PDFRef, PDFRef>();
  const open: [PDFObject | undefined, PDFObject | undefined, string][] = [
    [a.context.trailerInfo.Root, b.context.trailerInfo.Root, ''],
    [a.context.trailerInfo.Info, b.context.trailerInfo.Info, '/Info'],
  ];
  const differs = (path: string): DocFault => failed(`something else has changed at ${path.slice(0, 200)}`);
  const dicts = (x: PDFDict, y: PDFDict, path: string, but: readonly string[]): void => {
    const names = new Set([...x.keys(), ...y.keys()].map(String));
    for (const name of names) {
      const key = l.PDFName.of(name.slice(1));
      if (!but.includes(name.slice(1))) open.push([x.get(key), y.get(key), `${path}${name}`]);
    }
  };
  for (let pair = open.pop(); pair !== undefined; pair = open.pop()) {
    let [x, y] = pair;
    const path = pair[2];
    if (x instanceof l.PDFRef && y instanceof l.PDFRef) {
      const seen = pairs.get(x);
      // One object may not have become two, or two of them one.
      if (seen !== undefined && seen !== y) throw differs(path);
      if (seen !== undefined) continue;
      pairs.set(x, y);
    }
    [x, y] = [a.context.lookup(x), b.context.lookup(y)];
    if (x === undefined && y === undefined) continue;
    if (x instanceof l.PDFDict && y instanceof l.PDFDict) dicts(x, y, path, free.get(x) ?? []);
    else if (x instanceof l.PDFArray && y instanceof l.PDFArray) {
      if (x.size() !== y.size()) throw differs(path);
      for (let i = 0; i < x.size(); i++) open.push([x.get(i), y.get(i), `${path}[${i}]`]);
    } else if (x instanceof l.PDFStream && y instanceof l.PDFStream) {
      dicts(x.dict, y.dict, path, ['Length']);
      if (!Buffer.from(x.getContents()).equals(y.getContents())) throw differs(path);
    } else if (x === undefined || y === undefined || x.toString() !== y.toString()) throw differs(path);
  }
}
