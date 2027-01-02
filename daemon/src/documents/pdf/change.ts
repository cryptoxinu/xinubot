import type {
  PDFAcroField,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFForm,
  PDFObject,
  PDFRef,
  PDFWidgetAnnotation,
} from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { format } from '../decimal.ts';
import { currencyOf } from '../formats.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { fontFile, signsFile } from '../make/fonts.ts';
import { hasFromRight } from '../make/letters.ts';
import { readsFonts } from '../make/pdf.ts';
import { marksIn, signsAnew } from '../signing.ts';
import { type OwnersWord, type Signed, leftAs, outOf, toSignAgain, unclearOf, unsureOf } from '../signed.ts';
import type { Doubt } from './by-hand.ts';
import { takeOutWays } from './by-itself.ts';
import type { StatedSpan } from '../verify.ts';
import { type Calculated, workOut } from './calculate.ts';
import { givenTo, seenFor, shownAs } from './held.ts';
import { hasOlder, leaveOut } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import type { OwnersPart } from './owners-fields.ts';
import { type FormAround, valuesIn } from './read.ts';
import { lookOf, scriptOf, setsInXfa, textIn } from './scripts.ts';
import { type Signing, signWithName, signWithPicture } from './sign.ts';
import { type Signatures, holds, signaturesIn } from './signatures.ts';
import {
  daysLeft,
  asDoubt,
  freeIn,
  isOfPerson,
  openedIn,
  requireOrder,
  standingIn,
  takeOut,
} from './take-out.ts';

/** In the words of the owner's answer. */
const LEFT_OUT = 'Filled in a copy. The publisher\u2019s own signature is not in the copy.';
const KEPT = 'Filled in a copy. The publisher\u2019s own signature is still in it, and it holds.';
export type FieldValues = Readonly<Record<string, string | boolean>>;
export interface FilledField {
  name: string;
  before: string;
  after: string;
  /** The words that are printed beside it. */
  beside?: string;
}
export interface ChangedPdf {
  bytes: Buffer;
  manifest: StatedSpan[];
  fields: FilledField[];
  notes: string[];
  /** Fields of a form that hang on the change and were not worked out. */
  named?: string[];
  /** Fields that programs for PDF count as another number than it was done here. */
  apart?: string[];
  /** Signatures that are not in the copy, one line each, with what stood there. */
  takenOut?: string[];
  /** What nobody can judge from here, for a picture of its place. */
  doubts?: Doubt[];
}

const MOST_NAMES = 40;
/**
 * Whether what is new can stand behind the old bytes, so that the old file is whole at its front (rule 26). A signature
 * of the publisher stays only where that is proven to leave it whole; else the copy is written anew without it.
 */
function staysWhole(l: Library, pdf: PDFDocument, bytes: Buffer, s: Signatures): boolean {
  // A form that is described twice would show its fields empty in Adobe's programs, which look at the older one (XFA).
  if (hasOlder(l, pdf)) return false;
  if (s.isOpened) return false;
  const { certified } = s;
  if (certified === null) return true;
  return certified.allows > 1 && !certified.locks && holds(l, bytes, bytes.length, certified.signature);
}

/**
 * Fills fields of a form. All is added behind the last byte, or written as a file of its own where the form comes with a
 * signature of its publisher, with its older description (XFA) or with a signature that goes (R-548). `around`: what the
 * pages say of the fields. `word`: what the owner has said of this very form, where it looks signed. `signing`: they have
 * ordered that their name, their initials or the day go where a form asks for them (R-710).
 */
export async function fillPdf(
  bytes: Buffer,
  values: FieldValues,
  around: FormAround,
  word?: OwnersWord,
  signing?: Signing,
): Promise<ChangedPdf> {
  const { owners, pictures } = around;
  const picture = signing?.picture;
  const asked = [...Object.keys(values), ...(picture === undefined ? [] : [picture.field])];
  const l = await library();
  let pdf = await loaded(l, bytes, true);
  const signatures = signaturesIn(l, pdf, bytes);
  if (pdf.catalog.getAcroForm() === undefined)
    throw new DocFault(
      'unsupported',
      'the PDF has no form to fill. It only looks like one; the owner has to write on it in a viewer',
    );
  const isWhole = staysWhole(l, pdf, bytes, signatures);
  const found = standingIn(l, pdf, signatures, around, { keepsPublished: isWhole });
  requireOrder(around, found, word);
  // By the word of the owner that nobody has signed, all that was taken for a signature stays.
  const standing = word === 'blank' ? [] : found;
  const stays: Signed[] = word === 'blank' ? [...found, ...around.fixed.map(asSigned)] : [];
  const free = freeIn(l, pdf, around, standing);
  const doubts: Doubt[] = word === 'blank' ? [] : [...around.doubts, ...free.flatMap(asDoubt)];
  const near = daysLeft(l, pdf, around, standing);
  // Behind the old bytes the old signature would still be in the file.
  const isAdded = isWhole && standing.length === 0;
  const isSetByOlder = !isAdded && setsInXfa(l, pdf);
  const without: string[] = [];
  if (!isAdded) {
    pdf = await loaded(l, bytes, false);
    if (pdf.getForm().getFields().length === 0)
      throw new DocFault(
        'unsupported',
        'the form is one of the old kind (XFA), which only Adobe’s own programs fill',
      );
    const now = signaturesIn(l, pdf, bytes);
    if (word !== 'blank') takeOut(l, pdf, standingIn(l, pdf, now, around));
    without.push(...takeOutWays(l, pdf));
    leaveOut(l, pdf, now, hasOlder(l, pdf) ? await valuesIn(bytes) : new Map());
  }
  const form = pdf.getForm();
  const known = form.getFields().map((f) => f.getName());
  const unknown = asked.filter((name) => !known.includes(name));
  if (unknown.length > 0)
    throw new DocFault(
      'not_found',
      `the form has no field ${unknown.map((n) => `"${short(n, 80)}"`).join(', ')}. It has: ${known
        .slice(0, MOST_NAMES)
        .map((n) => `"${short(n, 80)}"`)
        .join(', ')}${known.length > MOST_NAMES ? ` and ${known.length - MOST_NAMES} more` : ''}`,
    );
  if (!isAdded) for (const f of openedIn(l, pdf, signatures, asked)) f.disableReadOnly();
  const snapshot = pdf.takeSnapshot();
  const before = objectsOf(l, pdf);
  // Under a signature of the publisher nothing of the form may go, so what is left is told.
  if (isAdded && signatures.certified === null) without.push(...takeOutWays(l, pdf));
  const latin = pdf.embedStandardFont(l.StandardFonts.Helvetica);
  const embedded = new Map<typeof fontFile | typeof signsFile, PDFFont>();
  /** The font that has every letter of the text: the one that each viewer brings, or else one that goes into the file. */
  const fontFor = async (text: string): Promise<{ font: PDFFont; lacks: string[] }> => {
    if (lackingIn(latin, text).length === 0) return { font: latin, lacks: [] };
    let first: { font: PDFFont; lacks: string[] } | undefined;
    for (const from of [fontFile, signsFile]) {
      const file = embedded.has(from) ? null : from('regular');
      if (file !== null) {
        await readsFonts(pdf);
        // The whole font: whoever fills on needs letters that are not there yet.
        embedded.set(from, await pdf.embedFont(file, { subset: false }));
      }
      const font = embedded.get(from);
      const found = font === undefined ? undefined : { font, lacks: lackingIn(font, text) };
      if (found?.lacks.length === 0) return found;
      first ??= found;
    }
    return first ?? { font: latin, lacks: lackingIn(latin, text) };
  };
  const fields: FilledField[] = [];
  const { isOpened, certified } = signatures;
  const isPublished = isOpened || (certified !== null && (isAdded || !isOfPerson(certified)));
  const notes = isPublished ? [isAdded ? KEPT : LEFT_OUT] : [];
  if (standing.length > 0)
    notes.unshift(toSignAgain(standing), ...unsureOf(standing, around.beside), ...near);
  notes.push(...leftAs(stays, around.beside), ...unclearOf(doubts), ...without);
  // Drawing a field writes a font of the library into it that the form does not know, and its flags anew, so what stood
  // there comes back.
  const kept = {
    DA: new Map<PDFDict, PDFObject | undefined>(),
    Ff: new Map<PDFDict, PDFObject | undefined>(),
  };
  const keep = (name: string, key: keyof typeof kept): void => {
    for (const { dict } of partsOf(form, name)) kept[key].set(dict, dict.get(l.PDFName.of(key)));
  };
  // Another size of the letters is a change that no signature of a publisher allows.
  const isKept = isAdded && signatures.certified !== null;
  /** Drawn as the form shows it, and held as the bare number that a program for forms calculates with. */
  const hold = async (name: string, value: string, shown: string): Promise<string> => {
    const field = form.getTextField(name);
    const { font, lacks } = await fontFor(shown);
    const seen = lacks.length === 0 ? shown : withoutSign(shown);
    if (lacks.length > 0 && !/\p{L}/u.test(seen)) notes.push(lacksUnit(name, lacks));
    field.acroField.setValue(l.PDFHexString.fromText(seen));
    if (!fits(l, form, name, seen, font)) notes.push(tooLong(name));
    if (!isKept) keep(name, 'DA');
    field.updateAppearances(font);
    field.acroField.setValue(l.PDFHexString.fromText(value));
    return seen;
  };
  for (const { name, text } of standing) {
    const field = name === undefined ? undefined : form.getFieldMaybe(name);
    if (name === undefined || !(field instanceof l.PDFTextField)) continue;
    if (textIn(l, field) !== '') throw needsApp(isStuck(name));
    if (asked.includes(name)) continue;
    keep(name, 'DA');
    keep(name, 'Ff');
    if (!field.isRichFormatted()) field.updateAppearances(latin);
    fields.push({ name, before: text, after: '' });
  }
  const names: { name: string; text: string }[] = [];
  for (const [name, value] of Object.entries(values)) {
    const part = owners.get(name)?.part;
    if (signing === undefined) {
      if (part !== undefined) throw needsApp(isOwners(name, part));
      // The signature that was just taken out does not come back in another field.
      const by = typeof value === 'string' ? marksIn(value).flatMap((m) => m.who ?? []) : [];
      const isBack = standing.some((s) => s.who !== null && by.includes(s.who));
      if (isBack || (typeof value === 'string' && signsAnew(stoodIn(l, form, name), value)))
        throw needsApp(readsAsOne(name));
    }
    const field = form.getField(name);
    if (signing !== undefined && field instanceof l.PDFSignature) {
      if (typeof value !== 'string' || value === '') throw wrong(`"${short(name, 80)}" takes a name`);
      if (field.isReadOnly()) throw needsApp(`"${short(name, 80)}" is closed by whoever made the form`);
      names.push({ name, text: value });
      continue;
    }
    keep(name, 'DA');
    keep(name, 'Ff');
    const { held, ...filled } = set(l, form, name, value);
    if (held !== undefined) {
      fields.push({ ...filled, after: await hold(name, held, filled.after) });
      continue;
    }
    fields.push(filled);
    if (filled.after === '' || typeof value === 'boolean') continue;
    if (hasFromRight(filled.after))
      throw needsApp(
        `the text for "${short(name, 80)}" runs from right to left, and its letters cannot be set in a form here. The owner can type it in a program for PDF. Fill in the others without it`,
      );
    const { font, lacks } = await fontFor(filled.after);
    if (lacks.length > 0)
      throw wrong(
        `"${short(name, 80)}": there is no letter here for ${[...new Set(lacks)].slice(0, 10).join(' ')}`,
      );
    if (!fits(l, form, name, filled.after, font)) notes.push(tooLong(name));
    if (!isKept) keep(name, 'DA');
    if (font === latin) continue;
    if (field instanceof l.PDFTextField || field instanceof l.PDFDropdown || field instanceof l.PDFOptionList)
      field.updateAppearances(font);
  }
  const typed = Object.entries(values).filter(([name]) => !names.some((n) => n.name === name));
  const calculated = workOut(l, pdf, Object.fromEntries(typed), pictures);
  for (const { name, value, shown, before } of calculated.worked) {
    keep(name, 'DA');
    keep(name, 'Ff');
    fields.push({ name, before, after: await hold(name, value, shown) });
  }
  notes.push(...saysOf(calculated, isSetByOlder));
  const told = {
    ...{ fields, notes, named: [...calculated.not.keys()], apart: calculated.apart },
    ...{ takenOut: outOf(standing, around.beside), doubts },
  };
  for (const { name } of fields) {
    const field = form.getField(name);
    if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances(latin);
  }
  for (const { name, text } of names) {
    const { font, lacks } = await fontFor(text);
    if (lacks.length > 0 || hasFromRight(text))
      throw wrong(`"${short(name, 80)}": this name cannot be written here. Give a picture of the signature`);
    signWithName(l, pdf, name, text, font);
    fields.push({ name, before: '', after: text });
  }
  if (picture !== undefined) {
    await signWithPicture(l, pdf, picture);
    fields.push({ name: picture.field, before: '', after: 'the picture of the signature' });
  }
  for (const [key, all] of Object.entries(kept))
    for (const [dict, was] of all)
      if (was === undefined) dict.delete(l.PDFName.of(key));
      else dict.set(l.PDFName.of(key), was);
  // The library adds what is new; what has changed has to be named.
  await pdf.flush();
  if (!isAdded) {
    const made = Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    return { bytes: made, manifest: [], ...told };
  }
  const after = objectsOf(l, pdf);
  for (const [ref, text] of before) if (after.get(ref) !== text) snapshot.markRefForSave(ref);
  const added = Buffer.from(await pdf.saveIncremental(snapshot, { useObjectStreams: false }));
  const next = added.subarray(0, 5).toString('latin1') === '%PDF-' ? added : Buffer.concat([bytes, added]);
  return {
    bytes: next,
    manifest: [
      { part: '', was: [bytes.length, bytes.length], now: [bytes.length, next.length], kind: 'added' },
    ],
    ...told,
  };
}
const asSigned = ({ page, at, text }: FormAround['fixed'][number]): Signed => ({
  ...{ as: 'drawn', part: 'signature', page, at, text, who: null, isUnsure: true },
});

const HOW = { SUM: 'the sum', PRD: 'the product', AVG: 'the average', MIN: 'the least', MAX: 'the greatest' };
const named = (names: readonly string[]): string =>
  `${names
    .slice(0, MOST_NAMES)
    .map((n) => `"${short(n, 80)}"`)
    .join(', ')}${names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : ''}`;
/** What became of the fields that the form works out itself. */
function saysOf({ worked, not, set: given, apart, mayReach }: Calculated, isSetByOlder: boolean): string[] {
  const reasons = new Map<string, string[]>();
  for (const [name, why] of not) reasons.set(why, [...(reasons.get(why) ?? []), name]);
  return [
    ...worked.map(
      ({ name, how, count }) => `Worked out again: "${short(name, 80)}", ${HOW[how]} of ${count} fields.`,
    ),
    ...[...reasons].map(
      ([why, names]) =>
        `Not worked out again: ${named(names)}. ${why} What stands there may be old: look at it in a program for PDF, or give the value here.`,
    ),
    ...(given.length === 0
      ? []
      : [`The form works out ${named(given)} itself, so a program for PDF may put its own value there.`]),
    ...(apart.length === 0
      ? []
      : [
          `A program for PDF counts what stands in ${named(apart)} as another number, so it may put other totals there when somebody types into the form.`,
        ]),
    ...(mayReach
      ? ['The form has scripts that may set other fields. None was run, so look at its totals.']
      : []),
    ...(isSetByOlder
      ? [
          'The form had scripts that set or check fields in Adobe\u2019s programs. They are not in the copy, so look at its totals.',
        ]
      : []),
  ];
}
const ONLY_ORDERED =
  'which goes in when the owner tells you to sign. If they have, call again with `signs`: true; else fill in the others without it';
const isOwners = (name: string, part: OwnersPart): string =>
  `"${short(name, 80)}" is for ${part === 'date' ? 'the day of the signature' : 'a signature'}, ${ONLY_ORDERED}`;
const readsAsOne = (name: string): string =>
  `the text for "${short(name, 80)}" reads as a signature, ${ONLY_ORDERED}`;
const isStuck = (name: string): string =>
  `the signature in "${short(name, 80)}" is held in a way that cannot be taken out here, so a change would stand above it. Tell the owner so in one sentence and ask for a blank form`;
const lacksUnit = (name: string, lacks: readonly string[]): string =>
  `"${short(name, 80)}" shows its number without what it counts, as there is no letter here for ${[...new Set(lacks)].slice(0, 10).join(' ')}. Tell the owner, who can add it.`;
/**
 * A number whose sign for the currency no font here has: with the three letters of the currency, as `TRY 120`, since a sum
 * without its currency is another one. The signs of the number stay as the form has them.
 */
function withoutSign(shown: string): string {
  const number = shown.replaceAll(/\p{L}+\.?|[^\d.,'()%-]/gu, '');
  const code = currencyOf(shown.replaceAll(/[\d.,'()%\s-]/g, ''));
  return code === null || !/^[A-Z]{3}$/.test(code) ? number : `${code} ${number}`;
}
const tooLong = (name: string): string =>
  `The text for "${short(name, 80)}" is longer than its field shows. The whole of it is in the field, and on paper its end is missing.`;

/** The size of letters that a form leaves open, at most, and the smallest that anybody reads. */
const [OPEN_SIZE, LEAST_SIZE] = [11, 6];
/** Whether the text can be seen as a whole. Where the form leaves the size open, it takes the one that fits. */
function fits(l: Library, form: PDFForm, name: string, text: string, font: PDFFont): boolean {
  const field = form.getField(name);
  if (!(field instanceof l.PDFTextField)) return true;
  const boxes = field.acroField.getWidgets().map((w) => w.getRectangle());
  const isSeen = (size: number): boolean =>
    boxes.every((box) => {
      const width = Math.max(1, box.width - 6);
      const lines = text.split('\n').reduce((n, line) => {
        let [count, used] = [1, 0];
        for (const word of line.split(' ')) {
          const w = font.widthOfTextAtSize(`${word} `, size);
          if (used > 0 && used + w > width) [count, used] = [count + 1, 0];
          used += w;
          if (used > width && w > width) count += Math.floor(w / width);
        }
        return n + count;
      }, 0);
      return field.isMultiline()
        ? lines * size * 1.25 + 4 <= box.height
        : font.widthOfTextAtSize(text, size) <= width;
    });
  const parts = partsOf(form, name);
  const SIZE = /([\d.]+)(\s+Tf)/;
  const looks = parts.map((x) => x.getDefaultAppearance());
  const stated = Math.max(0, ...looks.map((da) => Number(SIZE.exec(da ?? '')?.[1] ?? 0)));
  if (stated > 0 && isSeen(stated)) return true;
  if (field.isCombed()) return true;
  const from = stated > 0 ? Math.min(stated, OPEN_SIZE) : OPEN_SIZE;
  let size = from;
  while (size > LEAST_SIZE && !isSeen(size)) size = Math.max(LEAST_SIZE, size - 0.5);
  for (const x of parts) {
    const da = x.getDefaultAppearance();
    if (da !== undefined) x.setDefaultAppearance(da.replace(SIZE, `${size}$2`));
  }
  return isSeen(size);
}
/** The field and what it shows on pages. */
function partsOf(form: PDFForm, name: string): (PDFAcroField | PDFWidgetAnnotation)[] {
  const { acroField } = form.getField(name);
  return [acroField, ...acroField.getWidgets()];
}
/** Each object as text, to see which ones a change has touched. */
const objectsOf = (l: Library, pdf: PDFDocument): Map<PDFRef, string> =>
  new Map(
    pdf.context
      .enumerateIndirectObjects()
      .map(([ref, o]) => [ref, o instanceof l.PDFStream ? o.dict.toString() : o.toString()]),
  );
/** The letters of a text that a font does not have. The library writes a question mark for them, without a word. */
function lackingIn(font: PDFFont, text: string): string[] {
  const letters = new Set(font.getCharacterSet());
  return [...text].filter((c) => !letters.has(c.codePointAt(0) ?? 0) && !/\s/.test(c));
}

/** The words in a field. What the owner has called blank may stay in it as it is. */
export function stoodIn(l: Library, form: PDFForm, name: string): string {
  const field = form.getFieldMaybe(name);
  return field instanceof l.PDFTextField ? (textIn(l, field) ?? '') : '';
}

/** `held`: the bare number, where the field has the look of one. `after` is then what it shows. */
function set(
  l: Library,
  form: PDFForm,
  name: string,
  value: string | boolean,
): FilledField & { held?: string } {
  const field = form.getField(name);
  const at = `"${short(name, 80)}"`;
  if (field.isReadOnly()) throw needsApp(`${at} is closed by whoever made the form`);
  const chosen = (
    options: readonly string[],
    before: readonly string[],
    select: (v: string) => void,
  ): FilledField => {
    if (typeof value !== 'string' || !options.includes(value))
      throw wrong(
        `${at} takes one of: ${options
          .slice(0, MOST_NAMES)
          .map((o) => `"${short(o, 60)}"`)
          .join(', ')}`,
      );
    select(value);
    return { name, before: before.join(', '), after: value };
  };
  if (field instanceof l.PDFTextField) {
    if (typeof value !== 'string') throw wrong(`${at} takes a text`);
    const most = field.getMaxLength();
    if (most !== undefined && value.length > most) throw wrong(`${at} takes at most ${most} signs`);
    if (value.includes('\n') && !field.isMultiline()) throw wrong(`${at} takes one line`);
    if (field.isRichFormatted()) throw needsApp(`${at} holds a text with looks of its own`);
    const look = lookOf(scriptOf(l, field, 'F'));
    const stood = textIn(l, field) ?? '';
    const before = seenFor(stood, look) ?? stood;
    const number = look == null ? null : givenTo(value, look);
    if (look == null || number === null) {
      field.setText(value);
      return { name, before, after: value };
    }
    if ('why' in number) throw wrong(`${at} ${number.why}`);
    const [held, after] = [format(number.value), shownAs(number.value, look)];
    if (most !== undefined && Math.max(held.length, field.isCombed() ? after.length : 0) > most)
      throw wrong(`${at} takes at most ${most} signs, and would hold ${held} and show ${after}`);
    return { name, before, after, held };
  }
  if (field instanceof l.PDFCheckBox) {
    if (typeof value !== 'boolean') throw wrong(`${at} is a box to tick: give true or false`);
    const before = field.isChecked() ? 'yes' : 'no';
    if (value) field.check();
    else field.uncheck();
    return { name, before, after: value ? 'yes' : 'no' };
  }
  if (field instanceof l.PDFRadioGroup)
    return chosen(field.getOptions(), [field.getSelected() ?? ''], (v) => field.select(v));
  if (field instanceof l.PDFDropdown || field instanceof l.PDFOptionList)
    return chosen(field.getOptions(), field.getSelected(), (v) => field.select(v));
  if (field instanceof l.PDFSignature) throw needsApp(isOwners(name, 'signature'));
  throw wrong(`${at} is a button and takes no value`);
}
