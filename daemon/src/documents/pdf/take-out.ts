import type { PDFDict, PDFDocument, PDFField, PDFObject } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { DocFault, needsApp } from '../limits.ts';
import { type OwnersPart, isBeside, isInvitation, whoIn } from './owners-fields.ts';
import type { Library } from './library.ts';
import type { FormAround } from './read.ts';
import { textIn } from './scripts.ts';
import { type Certified, type Signatures, drawsByHand, signerOf } from './signatures.ts';

/** A signature that stands in a form, or its day (R-548). */
export interface Standing {
  as: 'typed' | 'drawn' | 'digital';
  part: OwnersPart;
  /** The name of its field, or the page that it lies on. */
  name?: string;
  page?: number;
  /** The caption of its place, what stands there, and who has signed. Each may be empty. */
  at: string;
  text: string;
  who: string | null;
  /** It may be something else than a signature or its day, so the answer says what stood there. */
  isUnsure: boolean;
  /** The dictionaries that hold it, with the keys that go. None of them stays where `isWhole`. */
  holders: PDFDict[];
  isWhole: boolean;
  place: { page: number; rect: readonly number[] } | undefined;
}

/** What a signature has written into its field, its places on the pages and what stands over them. */
const OF_SIGNATURE = ['V', 'RV', 'AP', 'AS', 'I', 'RI', 'IX'];

/**
 * Every signature of the form, by whichever way it was made. `keepsPublished`: a certification may stay in it, and does
 * so when there is no other one.
 */
export function standingIn(
  l: Library,
  pdf: PDFDocument,
  signatures: Signatures,
  around: FormAround,
  keepsPublished = false,
): Standing[] {
  const fields = pdf.getForm().getFields();
  const typed = fields.flatMap((f) => typedIn(l, f, around));
  const drawn = drawnIn(l, pdf, around);
  const { certified } = signatures;
  const digital = digitalIn(l, signatures, around, null);
  // A day may be another one while nobody has signed in its line.
  const signed = [...digital, ...typed, ...drawn].flatMap((s) => (s.part === 'signature' ? [s.place] : []));
  const isDay = ({ part, isUnsure, place }: Standing): boolean =>
    part === 'signature' ||
    !isUnsure ||
    signed.some((p) => p?.page === place?.page && isBeside(place?.rect ?? [], p?.rect ?? []));
  const others = [...typed, ...drawn].filter(isDay);
  const isAlone = others.length + digital.length === 0;
  const isTaken = certified !== null && isOfPerson(certified) && !(keepsPublished && isAlone);
  return [...(isTaken ? digitalIn(l, signatures, around, certified) : digital), ...others];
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
      place: around.owners.get(name),
      holders: [field, ...kidsOf(l, field)],
    };
  });
  const ofAll: Omit<Standing, 'who'> = {
    ...{ as: 'digital', part: 'signature', at: '', text: '', holders: [], isWhole: false },
    ...{ isUnsure: false, place: undefined },
  };
  if (certified !== null) {
    const { field, signature } = certified;
    const holders = field === null ? [] : [field, ...kidsOf(l, field)];
    found.push({
      ...ofAll,
      ...(field === null ? {} : { name: nameOf(l, field) }),
      holders,
      who: signerOf(l, signature),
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
function typedIn(l: Library, field: PDFField, { owners, pictures }: FormAround): Standing[] {
  if (field instanceof l.PDFSignature && field.acroField.dict.has(l.PDFName.of('V'))) return [];
  const name = field.getName();
  const place = owners.get(name);
  const widgets = field.acroField.getWidgets().map((w) => w.dict);
  const held = field instanceof l.PDFTextField ? textIn(l, field) : '';
  const typed = (held ?? '').trim() || (pictures.get(name) ?? []).join(' ').trim();
  const isDrawn = widgets.some((w) => drawsByHand(l, w));
  // A value that is no plain text is somebody's as well.
  const isThere = isDrawn || held === null || !isInvitation(typed);
  if (place === undefined || !isThere) return [];
  return [
    {
      ...{ as: isDrawn && typed === '' ? 'drawn' : 'typed', part: place.part, name, place },
      ...{ at: place.at, text: typed, who: whoIn(typed), isWhole: false },
      isUnsure: place.isUnsure || (place.part === 'signature' && typed !== '' && whoIn(typed) === null),
      holders: [field.acroField.dict, ...widgets, ...widgets.flatMap((w) => looksOf(l, w))],
    },
  ];
}

/** The remarks on a page that somebody has drawn or typed there, found again by their kind and their place. */
function drawnIn(l: Library, pdf: PDFDocument, { drawn }: FormAround): Standing[] {
  return drawn.map(({ page, subtype, rect, part, at: words, text, isUnsure }) => {
    const all = pdf.getPage(page - 1).node.Annots();
    const holders = (all?.asArray() ?? []).flatMap((_, i) => {
      const d = all?.lookup(i);
      if (!(d instanceof l.PDFDict) || String(at(l, d, 'Subtype')) !== `/${subtype}`) return [];
      return isAt(l, d, rect) ? [d] : [];
    });
    return {
      ...{ as: 'drawn', part, page, at: words, text, who: whoIn(text), isUnsure },
      ...{ holders, isWhole: true, place: { page, rect } },
    };
  });
}
function isAt(l: Library, d: PDFDict, rect: readonly number[]): boolean {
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

const quoted = (text: string, most = 60): string => `"${short(text, most)}"`;
/** The caption without the line that is there to write on. */
const placeName = (words: string): string => words.replaceAll(/[\s_.:]+$|_{3,}.*$/g, '').trim();
/** One line for each thing that is taken out, with what stood there. */
export function outOf(standing: readonly Standing[], beside: ReadonlyMap<string, string>): string[] {
  return standing.map(({ as, name, page, at: words, text, who }) => {
    const place = placeName(words);
    const said = short(text === '' ? (who ?? '') : text, 80);
    const by = name === undefined ? '' : (beside.get(name) ?? '');
    const where =
      page !== undefined
        ? `page ${page}${place === '' ? '' : `, at ${quoted(place)}`}`
        : name === undefined
          ? 'the file'
          : quoted(name, 80);
    const how = [...(by === '' ? [] : [by]), ...(as === 'typed' ? [] : [as])].join(', ');
    return `${where}${how === '' ? '' : ` (${how})`}${said === '' ? '' : `: ${said}`}`;
  });
}
const listed = (all: readonly string[]): string =>
  all.length < 3 ? all.join(' and ') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
/** The one sentence that the owner is told (R-548). */
export function toSignAgain(standing: readonly Standing[]): string {
  const signs = standing.filter((s) => s.part === 'signature');
  const all = signs.length === 0 ? standing : signs;
  const who = [...new Set(all.flatMap((s) => (s.who === null ? [] : [short(s.who, 80)])))];
  const places = all.flatMap((s) => {
    const place = placeName(s.at) || (s.name ?? '');
    return s.who !== null || place === '' ? [] : [quoted(place)];
  });
  const [by, where] = [listed(who), listed([...new Set(places)])];
  const again = [...(by === '' ? [] : [` by ${by}`]), ...(where === '' ? [] : [` at ${where}`])].join(
    ', and',
  );
  return `The copy has to be signed again${again}; the old signature and its day are not in it.`;
}

/** What may have been something else, with what stood in it, so that nothing is lost without a word. */
export function unsureOf(standing: readonly Standing[], beside: ReadonlyMap<string, string>): string[] {
  const unsure = standing.filter((s) => s.isUnsure);
  return unsure.length === 0
    ? []
    : [`Emptied as well, as it may belong to a signature: ${outOf(unsure, beside).join('; ')}.`];
}

/** Ends the change where a signature cannot be taken out, and where nobody said that this very form is to be changed. */
export function requireOrder(
  { fixed, beside }: FormAround,
  standing: readonly Standing[],
  mayUnsign: boolean,
): void {
  const [one] = fixed;
  if (one !== undefined) {
    const place = placeName(one.at);
    throw needsApp(
      `a signature${place === '' ? '' : ` at ${quoted(place)}`} is part of page ${one.page} itself and cannot be taken out, so a change would stand above it. Tell the owner so in one sentence and ask for a blank form`,
    );
  }
  if (standing.length === 0 || mayUnsign) return;
  throw new DocFault(
    'conflict',
    `This form is signed: ${outOf(standing, beside).slice(0, MOST_NAMED).join('; ')}. When the owner has told you to change exactly this file, ask nothing and call again with signed: true, which gives a copy without the signature. Else leave it as it is`,
  );
}
const MOST_NAMED = 10;
