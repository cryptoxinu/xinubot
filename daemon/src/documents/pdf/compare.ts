import type { PDFArray, PDFDict, PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';
import { DocFault, failed } from '../limits.ts';
import { waysOut } from './by-itself.ts';
import { type FieldValues, stoodIn } from './change.ts';
import { type Told, numbersIn, totalsIn } from './check-totals.ts';
import { hasOlder, leavable, valueless } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import { outwardIn } from './pages.ts';
import { ownersPart, picturesIn, valuesIn } from './read.ts';
import { holds, isSigned, signaturesIn } from './signatures.ts';
import type { OwnersWord } from '../signed.ts';
import { signsAnew } from '../signing.ts';
import { type Signing, checkSigned } from './sign.ts';
import { goesWith, openedIn, standingIn } from './take-out.ts';

/** What filling a field may touch: its value, its picture and which of its pictures is shown. */
const OF_FIELD = ['V', 'AP', 'AS', 'I'];

/**
 * Holds the filled form against the old one, object by object from the catalog and from the trailer on. Beside the
 * fields that were named only that may be gone which belongs to the signature of the publisher and to the older form. Gives
 * the value of every field that had to change: those that were given, and those that the form works out from them. `told`:
 * what the answer says of the others. `word`: with `take_out` signatures of the old form are to be gone, each one, and nothing else.
 * `signing`: the owner has ordered that the fields for a signature are filled as well (R-710).
 */
export async function checkFilled(
  old: Buffer,
  next: Buffer,
  fields: FieldValues,
  told: Told = {},
  word?: OwnersWord,
  signing?: Signing,
): Promise<FieldValues> {
  const l = await library();
  const picture = signing?.picture;
  const named = [...Object.keys(fields), ...(picture === undefined ? [] : [picture.field])];
  const [a, b] = [await loaded(l, old, false), await loaded(l, next, false)];
  const was = signaturesIn(l, a, old);
  const isAdded = next.subarray(0, old.length).equals(old);
  const around = await ownersPart(old);
  const found = standingIn(l, a, was, around, { keepsPublished: isAdded });
  if (word === 'blank' && found.some((s) => s.as === 'digital')) throw failed('it is not blank');
  // By the word of the owner that nobody has signed, all that code has taken for a signature stays as it is.
  const standing = word === 'blank' ? [] : found;
  if (word !== 'blank' && around.fixed.length > 0)
    throw failed('a signature is part of a page and stands above the change');
  if (standing.length > 0 && word === undefined)
    throw failed('it was signed, and it was changed without an order');
  if (standing.length > 0 && isAdded) throw failed('the old signature is still in the file');
  const isKept = isAdded && was.certified !== null;
  if (isKept && (was.certified?.allows ?? 0) < 2) throw failed('its publisher allows no change');
  if (isKept && !holds(l, next, old.length, was.certified?.signature))
    throw failed('the signature is broken');
  if (isAdded && was.isOpened) throw failed('a signature stayed that nobody here can judge');
  if (!isAdded && !isSigned(was) && standing.length === 0 && !hasOlder(l, a))
    throw failed('the old file does not stand in it as it was');
  const free = new Map<PDFDict, readonly string[]>(isAdded ? [] : leavable(l, a, was));
  // They say now that they are empty. That each reads as it did, the values of all fields are compared for.
  if (!isAdded && hasOlder(l, a))
    for (const { dict } of valueless(l, a, await valuesIn(old)))
      free.set(dict, [...(free.get(dict) ?? []), 'V']);
  if (!isKept) {
    for (const { dict, key } of waysOut(l, a).spare) free.set(dict, [...(free.get(dict) ?? []), key]);
    if (waysOut(l, b).spare.length > 0) throw failed('something in it would start by itself');
  }
  const out = goesWith(l, a, standing);
  for (const [d, keys] of out.keys) free.set(d, [...(free.get(d) ?? []), ...keys, 'DA']);
  if (!isAdded) {
    const now = signaturesIn(l, b, next);
    if (isSigned(now)) throw failed('a part of a signature is left in it');
    const { fixed, ...rest } = await ownersPart(next);
    const isOrdered = (name?: string): boolean =>
      signing !== undefined && name !== undefined && named.includes(name);
    const left = standingIn(l, b, now, { ...rest, fixed }).filter(
      (s) => s.as === 'digital' || !isOrdered(s.name),
    );
    if (word !== 'blank' && (fixed.length > 0 || left.length > 0)) throw failed('a signature is left in it');
    for (const [d, keys] of leavable(l, b, { ...was, certified: null }))
      for (const key of keys)
        if (key !== 'SigFlags' && d.has(l.PDFName.of(key))) throw failed(`${key} is left in it`);
  }
  const form = a.getForm();
  // A field that is made for a key holds no text, so what it shows is looked at by itself.
  const isShown = (name: string): boolean => form.getFieldMaybe(name) instanceof l.PDFSignature;
  const typed = Object.fromEntries(Object.entries(fields).filter(([name]) => !isShown(name)));
  if (signing === undefined && named.some(isShown)) throw failed('it was signed without an order');
  for (const [name, text] of Object.entries(fields))
    if (isShown(name)) await checkSigned(l, b, name, { text: String(text) });
  if (picture !== undefined) await checkSigned(l, b, picture.field, { picture: picture.bytes });
  for (const [name, value] of signing === undefined ? Object.entries(fields) : []) {
    if (around.owners.has(name)) throw failed(`"${name}" is a place that only the owner fills in`);
    if (typeof value === 'string' && signsAnew(word === 'blank' ? stoodIn(l, form, name) : '', value))
      throw failed(`"${name}" would hold a signature, and nobody but the owner signs`);
  }
  const seen = await picturesIn(next);
  const totals = totalsIn(l, a, b, typed, told, around.pictures, seen);
  const emptied = standing.flatMap(({ name }) =>
    name !== undefined && form.getFieldMaybe(name) instanceof l.PDFTextField ? [[name, '']] : [],
  );
  const all = {
    ...{ ...totals, ...(Object.fromEntries(emptied) as Record<string, string>) },
    ...{ ...typed, ...numbersIn(l, b, typed, seen) },
  };
  for (const name of new Set([...Object.keys(all), ...named])) {
    const { acroField } = form.getField(name);
    for (const { dict } of [acroField, ...acroField.getWidgets()])
      free.set(dict, [...(free.get(dict) ?? []), ...OF_FIELD, ...(isKept ? [] : ['DA'])]);
  }
  // Closed by a signature that is gone, a field is open now, and nothing else of its kind may be another one.
  const opened = isAdded ? [] : openedIn(l, a, was, named);
  for (const x of opened) {
    const y = b.getForm().getFieldMaybe(x.getName());
    if (y?.isReadOnly() !== false || x.acroField.getFlags() !== (y.acroField.getFlags() | 1))
      throw failed(`"${x.getName()}" is still closed, or another field`);
    free.set(x.acroField.dict, [...(free.get(x.acroField.dict) ?? []), 'Ff']);
  }
  for (const name of named)
    if (!isAdded && form.getField(name).isReadOnly() && !opened.some((x) => x.getName() === name))
      throw failed(`"${name}" was closed by the form`);
  same(l, a, b, free, out.whole);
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
  gone: ReadonlySet<PDFDict> = new Set(),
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
    // What is gone may still be named by the tags of its page, and there is nothing behind that name.
    if (x instanceof l.PDFDict && gone.has(x) && y === undefined) continue;
    if (x instanceof l.PDFDict && y instanceof l.PDFDict) dicts(x, y, path, free.get(x) ?? []);
    else if (x instanceof l.PDFArray && y instanceof l.PDFArray) {
      const from = path.endsWith('/Annots') ? without(l, x, gone) : x.asArray();
      if (from.length !== y.size()) throw differs(path);
      for (const [i, o] of from.entries()) open.push([o, y.get(i), `${path}[${i}]`]);
    } else if (x instanceof l.PDFStream && y instanceof l.PDFStream) {
      dicts(x.dict, y.dict, path, ['Length', ...(free.get(x.dict) ?? [])]);
      if (!Buffer.from(x.getContents()).equals(y.getContents())) throw differs(path);
    } else if (x === undefined || y === undefined || x.toString() !== y.toString()) throw differs(path);
  }
}
const without = (l: Library, all: PDFArray, gone: ReadonlySet<PDFDict>): PDFObject[] =>
  all.asArray().filter((_, i) => {
    const d = all.lookup(i);
    return !(d instanceof l.PDFDict && gone.has(d));
  });
