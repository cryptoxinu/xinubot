import type { PDFDict, PDFDocument, PDFField, PDFObject } from '@cantoo/pdf-lib';
import { needsApp } from '../limits.ts';
import { type Signed, type OwnersWord, placeName, quoted, requireWord } from '../signed.ts';
import { isBeside, isInvitation, isOffice, whoIn } from './owners-fields.ts';
import { hasOwnWords } from './over.ts';
import type { PartOfPage } from './by-hand.ts';
import type { Library } from './library.ts';
import type { FormAround } from './read.ts';
import { textIn } from './scripts.ts';
import { type Certified, type Signatures, drawsByHand, signedOn, signerOf } from './signatures.ts';

/** A signature that stands in a form, or its day (R-548). */
export interface Standing extends Signed {
  /** The dictionaries that hold it, with the keys that go. None of them stays where `isWhole`. */
  holders: PDFDict[];
  isWhole: boolean;
  /** Nobody can tell what it is, so it goes only by the word of the owner. */
  isFree: boolean;
  place: { page: number; rect: readonly number[] } | undefined;
}

/** What a signature has written into its field, its places on the pages and what stands over them. */
const OF_SIGNATURE = ['V', 'RV', 'AP', 'AS', 'I', 'RI', 'IX'];

/**
 * Every signature of the form, by whichever way it was made. `keepsPublished`: a certification may stay in it, and does
 * so when there is no other one. `word`: with `take_out` also what may be a signature and stands at no place for one.
 */
export function standingIn(
  l: Library,
  pdf: PDFDocument,
  signatures: Signatures,
  around: FormAround,
  { keepsPublished = false, word }: { keepsPublished?: boolean; word?: OwnersWord | undefined } = {},
): Standing[] {
  const fields = pdf.getForm().getFields();
  const typed = fields.flatMap((f) => typedIn(l, f, around));
  const drawn = drawnIn(l, pdf, around).filter((s) => !s.isFree || word === 'take_out');
  const { certified } = signatures;
  const digital = digitalIn(l, signatures, around, null);
  // A day may be another one while nobody has signed in its line.
  const signed = [...digital, ...typed, ...drawn].flatMap((s) => (s.part === 'signature' ? [s.place] : []));
  const all = [...typed, ...drawn];
  const isBare = (s: Standing): boolean => s.part === 'date' && s.isUnsure;
  const days = signed.flatMap((p): Standing[] => {
    if (p === undefined) return [];
    const near = all.filter(
      ({ place, ...s }) =>
        isBare({ place, ...s }) && place?.page === p.page && around.isDayOf(p.page, place.rect, p.rect),
    );
    // Where one stands in the line of the signature, those above and below it are others.
    const inLine = near.filter((s) => isBeside(s.place?.rect ?? [], p.rect));
    return inLine.length > 0
      ? inLine
      : near.sort((a, b) => farFrom(a, p.rect) - farFrom(b, p.rect)).slice(0, 1);
  });
  const others = all.filter((s) => !isBare(s) || days.includes(s));
  const isAlone = others.length + digital.length === 0;
  const isTaken = certified !== null && isOfPerson(certified) && !(keepsPublished && isAlone);
  return [...(isTaken ? digitalIn(l, signatures, around, certified) : digital), ...others];
}

const farFrom = ({ place }: Standing, rect: readonly number[]): number =>
  Math.abs((place?.rect[1] ?? 0) - (rect[1] ?? 0));
/** Drawings and stamps at no place for a signature, which stay unless the owner says otherwise. */
export const freeIn = (l: Library, pdf: PDFDocument, around: FormAround): Standing[] =>
  drawnIn(l, pdf, around).filter((s) => s.isFree);
/** The days that stand beside a signature, or above or below it, and do not go with it. */
export function daysLeft(
  l: Library,
  pdf: PDFDocument,
  around: FormAround,
  standing: readonly Standing[],
): string[] {
  const signed = standing.flatMap((s) => (s.part === 'signature' && s.place !== undefined ? [s.place] : []));
  const isNear = (page: number, rect: readonly number[]): boolean =>
    signed.some((p) => p.page === page && around.isDayOf(page, rect, p.rect));
  const typed = [...around.days].flatMap(([name, { page, rect }]) => {
    const field = pdf.getForm().getFieldMaybe(name);
    const text = field instanceof l.PDFTextField ? (textIn(l, field) ?? '').trim() : '';
    const isGone = standing.some((s) => s.name === name);
    return text === '' || isGone || !isNear(page, rect) ? [] : [`${quoted(text)} in ${quoted(name)}`];
  });
  const printed = around.printedDays.flatMap(({ page, rect, text }) =>
    isNear(page, rect) ? [`${quoted(text)}, printed on page ${page}`] : [],
  );
  const all = [...new Set([...typed, ...printed])];
  return all.length === 0
    ? []
    : [`Near the old signature a day still stands in the copy: ${all.join('; ')}.`];
}

const at = (l: Library, d: PDFDict | undefined, key: string): PDFObject | undefined =>
  d?.lookup(l.PDFName.of(key));
function digitalIn(
  l: Library,
  { others, persons }: Signatures,
  around: FormAround,
  certified: Certified | null,
): Standing[] {
  const found = persons.map(({ field, signature }): Standing => {
    const name = nameOf(l, field);
    return {
      // A witness of the time signs for nobody.
      part: String(at(l, signature, 'Type')) === '/DocTimeStamp' ? 'date' : 'signature',
      ...{ as: 'digital', name, at: around.owners.get(name)?.at ?? '', text: '' },
      ...{ who: signature === undefined ? null : signerOf(l, signature), isUnsure: false, isWhole: false },
      isFree: false,
      on: signature === undefined ? null : signedOn(l, signature),
      place: around.owners.get(name),
      holders: [field, ...kidsOf(l, field)],
    };
  });
  const ofAll: Omit<Standing, 'who'> = {
    ...{ as: 'digital', part: 'signature', at: '', text: '', holders: [], isWhole: false },
    ...{ isUnsure: false, isFree: false, place: undefined },
  };
  if (certified !== null) {
    const { field, signature } = certified;
    const holders = field === null ? [] : [field, ...kidsOf(l, field)];
    found.push({
      ...ofAll,
      ...(field === null ? {} : { name: nameOf(l, field) }),
      holders,
      who: signerOf(l, signature),
      on: signedOn(l, signature),
    });
  }
  // One that no field leads to goes with everything else that nothing leads to.
  return found.length === 0 && others > 0 ? [{ ...ofAll, who: null }] : found;
}
/** A certification that closes the form, or that a page shows, is somebody's word for what stands there. */
export const isOfPerson = ({ allows, isSeen }: Certified): boolean => allows < 2 || isSeen;

function nameOf(l: Library, field: PDFDict): string {
  const names: string[] = [];
  let d: PDFObject | undefined = field;
  for (let n = 0; d instanceof l.PDFDict && n < 32; n++) {
    const t = at(l, d, 'T');
    if (t instanceof l.PDFString || t instanceof l.PDFHexString) names.unshift(t.decodeText());
    d = at(l, d, 'Parent');
  }
  return names.join('.');
}
function kidsOf(l: Library, field: PDFDict): PDFDict[] {
  const kids = at(l, field, 'Kids');
  if (!(kids instanceof l.PDFArray)) return [];
  return kids.asArray().flatMap((_, i) => {
    const kid = kids.lookup(i);
    return kid instanceof l.PDFDict ? [kid] : [];
  });
}

/** The looks of a button, which hold the picture that somebody has put on it. */
function looksOf(l: Library, widget: PDFDict): PDFDict[] {
  const looks = at(l, widget, 'MK');
  return looks instanceof l.PDFDict ? [looks] : [];
}
/** What is typed into a field for a signature or its day, or stands in its picture, or reads as a signature anywhere. */
function typedIn(l: Library, field: PDFField, around: FormAround): Standing[] {
  if (field instanceof l.PDFSignature && field.acroField.dict.has(l.PDFName.of('V'))) return [];
  const { owners, days, marked, pictures, looks } = around;
  const name = field.getName();
  const place = owners.get(name) ?? marked.get(name) ?? days.get(name);
  const widgets = field.acroField.getWidgets().map((w) => w.dict);
  const held = field instanceof l.PDFTextField ? textIn(l, field) : '';
  const look = looks.get(name);
  const own = (held ?? '').trim();
  const typed = own || (pictures.get(name) ?? []).join(' ').trim() || (look?.text ?? '');
  // The look of a hidden field is drawn by nobody, so it is read as it is written.
  const isDrawn = look?.isDrawn ?? widgets.some((w) => drawsByHand(l, w));
  // The words of an office in an empty field are a caption. A value that is no plain text is somebody's as well.
  const isAsked = isInvitation(typed) || (own === '' && isOffice(typed));
  if (place === undefined || !(isDrawn || held === null || !isAsked)) return [];
  if (days.has(name) && !/\d/.test(typed)) return [];
  return [
    {
      ...{ as: isDrawn && typed === '' ? 'drawn' : 'typed', part: place.part, name, place },
      ...{ at: place.at, text: typed, who: whoIn(typed), isWhole: false, isFree: false },
      isUnsure: place.isUnsure || (place.part === 'signature' && typed !== '' && whoIn(typed) === null),
      holders: [field.acroField.dict, ...widgets, ...widgets.flatMap((w) => looksOf(l, w))],
    },
  ];
}

/** What the owner is told that something over a page is. */
const KINDS: Readonly<Record<string, string | undefined>> = {
  ...{ Ink: 'drawn by hand', Stamp: 'a stamp', FreeText: 'typed over the page' },
};
/** The remarks on a page that somebody has drawn or typed there, found again by their kind and their place. */
function drawnIn(l: Library, pdf: PDFDocument, { drawn }: FormAround): Standing[] {
  return drawn.flatMap(({ page, subtype, rect, part, at: words, text, isUnsure, isFree }) => {
    const all = pdf.getPage(page - 1).node.Annots();
    const holders = (all?.asArray() ?? []).flatMap((_, i) => {
      const d = all?.lookup(i);
      if (!(d instanceof l.PDFDict) || String(at(l, d, 'Subtype')) !== `/${subtype}`) return [];
      return isAt(l, d, rect) ? [d] : [];
    });
    // Many programs write only into its name what a stamp says.
    const stamped = holders.map((d) => String(at(l, d, 'Name') ?? '').slice(1));
    if (isFree && text === '' && stamped.some(hasOwnWords)) return [];
    return [
      {
        ...{ as: subtype === 'FreeText' ? 'typed' : 'drawn', part, page, at: words, text, who: whoIn(text) },
        ...{ holders, isUnsure, isFree, isWhole: true, kind: KINDS[subtype], place: { page, rect } },
      } satisfies Standing,
    ];
  });
}
/** Whether a place on a page has this frame. */
export function isAt(l: Library, d: PDFDict, rect: readonly number[]): boolean {
  const own = at(l, d, 'Rect');
  if (!(own instanceof l.PDFArray)) return false;
  const [a = 0, b = 0, c = 0, e = 0] = own.asArray().map((_, i) => {
    const n = own.lookup(i);
    return n instanceof l.PDFNumber ? n.asNumber() : NaN;
  });
  const sorted = [Math.min(a, c), Math.min(b, e), Math.max(a, c), Math.max(b, e)];
  return sorted.every((n, i) => Math.abs(n - (rect[i] ?? NaN)) < 0.01);
}

/** The keys that go with what stands in a form, and the remarks that go as a whole, with the notes that hang on them. */
export function goesWith(
  l: Library,
  pdf: PDFDocument,
  standing: readonly Standing[],
): { keys: Map<PDFDict, readonly string[]>; whole: Set<PDFDict> } {
  const keys = new Map<PDFDict, readonly string[]>();
  const whole = new Set<PDFDict>();
  for (const { holders, isWhole } of standing)
    for (const d of holders)
      if (isWhole) whole.add(d);
      else keys.set(d, OF_SIGNATURE);
  if (whole.size > 0)
    for (const page of pdf.getPages()) {
      const all = page.node.Annots();
      for (const [i] of (all?.asArray() ?? []).entries()) {
        const d = all?.lookup(i);
        const over = d instanceof l.PDFDict ? [at(l, d, 'Parent'), at(l, d, 'IRT')] : [];
        if (d instanceof l.PDFDict && over.some((o) => o instanceof l.PDFDict && whole.has(o))) whole.add(d);
      }
    }
  return { keys, whole };
}

/** Takes them out of the file. Whoever looks for them by any way in it finds nothing. */
export function takeOut(l: Library, pdf: PDFDocument, standing: readonly Standing[]): void {
  const { keys, whole } = goesWith(l, pdf, standing);
  for (const [d, names] of keys) for (const name of names) d.delete(l.PDFName.of(name));
  for (const page of pdf.getPages()) {
    const all = page.node.Annots();
    if (all === undefined) continue;
    const left = all.asArray().filter((_, i) => {
      const d = all.lookup(i);
      return !(d instanceof l.PDFDict && whole.has(d));
    });
    if (left.length < all.size()) page.node.set(l.PDFName.of('Annots'), pdf.context.obj(left));
  }
  // The tags of a page, or an order of reading, may still name one.
  for (const [ref, o] of pdf.context.enumerateIndirectObjects())
    if (o instanceof l.PDFDict && whole.has(o)) pdf.context.delete(ref);
}

/** Whether a name still stands in its field after it was taken out, as a field further up holds it. */
export function isHeldAbove(l: Library, pdf: PDFDocument, { name }: Standing): boolean {
  const field = name === undefined ? undefined : pdf.getForm().getFieldMaybe(name);
  return field instanceof l.PDFTextField && textIn(l, field) !== '';
}

/** Whether a signature that goes had closed this field. Whoever has made the form may have closed others. */
export function closedBy(l: Library, signatures: Signatures, name: string): boolean {
  const all = [...signatures.persons.map((p) => p.signature), signatures.certified?.signature];
  const locks = [
    ...signatures.persons.map((p) => at(l, p.field, 'Lock')),
    ...all.flatMap((s) => {
      const by = at(l, s, 'Reference');
      if (!(by instanceof l.PDFArray)) return [];
      return by.asArray().map((_, i) => {
        const d = by.lookup(i);
        return d instanceof l.PDFDict && String(at(l, d, 'TransformMethod')) === '/FieldMDP'
          ? at(l, d, 'TransformParams')
          : undefined;
      });
    }),
  ];
  return locks.some((lock) => {
    if (!(lock instanceof l.PDFDict)) return false;
    const fields = at(l, lock, 'Fields');
    const names = fields instanceof l.PDFArray ? fields.asArray().map((_, i) => fields.lookup(i)) : [];
    const isNamed = names.some((n) => {
      const text = n instanceof l.PDFString || n instanceof l.PDFHexString ? n.decodeText() : null;
      return text !== null && (name === text || name.startsWith(`${text}.`));
    });
    const how = String(at(l, lock, 'Action'));
    return how === '/All' || (how === '/Include' && isNamed) || (how === '/Exclude' && !isNamed);
  });
}

export function partOf({ at: words, text, page }: PartOfPage): string {
  const place = placeName(words);
  const said = `${place === '' ? '' : ` at ${quoted(place)}`}${text === '' ? '' : ` (${quoted(text)})`}`;
  return `a signature${said} is part of page ${page} itself and cannot be taken out`;
}
/** Ends the change where a signature cannot be taken out, and where nobody said that this very form is to be changed. */
export function requireOrder(
  { fixed, beside }: FormAround,
  standing: readonly Standing[],
  word?: OwnersWord,
): void {
  const [one] = fixed;
  if (one !== undefined && word !== 'blank')
    throw needsApp(
      `${partOf(one)}, so a change would stand above it. Tell the owner so in one sentence and ask for a blank form. Only when they have said that nobody has signed this one, call again with signed: "blank"`,
    );
  requireWord(standing, word, beside);
}
