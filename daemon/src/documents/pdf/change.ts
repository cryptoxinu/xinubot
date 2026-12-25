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
import { DocFault, needsApp, wrong } from '../limits.ts';
import { fontFile } from '../make/fonts.ts';
import { hasFromRight } from '../make/letters.ts';
import { readsFonts } from '../make/pdf.ts';
import type { StatedSpan } from '../verify.ts';
import { type Calculated, type Pictures, workOut } from './calculate.ts';
import { givenTo, seenFor, shownAs } from './held.ts';
import { leaveOut } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import { type OwnersPart, isInvitation, isSignedAs } from './owners-fields.ts';
import { lookOf, scriptOf, setsInXfa, textIn } from './scripts.ts';
import { type Signatures, holds, isSigned, signaturesIn } from './signatures.ts';

const SIGNED =
  'somebody has signed this PDF, and any change would break the signature. Ask for a copy without it, or let the owner do it where they signed';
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
}

const MOST_NAMES = 40;
/**
 * Whether what is new can stand behind the old bytes, so that the old file is whole at its front (rule 26). A signature
 * of the publisher stays only where that is proven to leave it whole; else the copy is written anew without it.
 */
function staysWhole(l: Library, pdf: PDFDocument, bytes: Buffer, s: Signatures): boolean {
  // A form that is described twice would show its fields empty in Adobe's programs, which look at the older one (XFA).
  if (pdf.catalog.getAcroForm()?.dict.has(l.PDFName.of('XFA')) === true) return false;
  if (s.isOpened) return false;
  return s.certified === null || (!s.certified.locks && holds(l, bytes, bytes.length, s.certified.signature));
}
function requireOpen({ others, certified }: Signatures): void {
  if (others > 0) throw needsApp(SIGNED);
  if (certified !== null && certified.allows < 2)
    throw needsApp('whoever has published this PDF has closed it with their signature: it allows no change');
}

/**
 * Fills fields of a form. All is added behind the last byte, or written as a file of its own where the form comes with a
 * signature of its publisher or with its older description (XFA). `owners`: fields that take nothing from a bot.
 * `pictures`: what each field shows on its page.
 */
export async function fillPdf(
  bytes: Buffer,
  values: FieldValues,
  owners: ReadonlyMap<string, OwnersPart> = new Map(),
  pictures: Pictures = new Map(),
): Promise<ChangedPdf> {
  const l = await library();
  let pdf = await loaded(l, bytes, true);
  const signatures = signaturesIn(l, pdf, bytes);
  requireOpen(signatures);
  if (pdf.catalog.getAcroForm() === undefined)
    throw new DocFault(
      'unsupported',
      'the PDF has no form to fill. It only looks like one; the owner has to write on it in a viewer',
    );
  const isAdded = staysWhole(l, pdf, bytes, signatures);
  if (!isAdded && signatures.certified?.isSeen === true) throw needsApp(SIGNED);
  const hasOlder = !isAdded && setsInXfa(l, pdf);
  if (!isAdded) {
    pdf = await loaded(l, bytes, false);
    if (pdf.getForm().getFields().length === 0)
      throw new DocFault(
        'unsupported',
        'the form is one of the old kind (XFA), which only Adobe’s own programs fill',
      );
    leaveOut(l, pdf, signaturesIn(l, pdf, bytes));
  }
  const form = pdf.getForm();
  const known = form.getFields().map((f) => f.getName());
  for (const field of form.getFields()) {
    const typed = field instanceof l.PDFTextField ? (textIn(l, field) ?? '').trim() : '';
    const isOwners = owners.has(field.getName()) && !isInvitation(typed);
    if (typed !== '' && (isOwners || isSignedAs(typed))) throw needsApp(isTyped(field.getName()));
  }
  const unknown = Object.keys(values).filter((name) => !known.includes(name));
  if (unknown.length > 0)
    throw new DocFault(
      'not_found',
      `the form has no field ${unknown.map((n) => `"${short(n, 80)}"`).join(', ')}. It has: ${known
        .slice(0, MOST_NAMES)
        .map((n) => `"${short(n, 80)}"`)
        .join(', ')}${known.length > MOST_NAMES ? ` and ${known.length - MOST_NAMES} more` : ''}`,
    );
  const snapshot = pdf.takeSnapshot();
  const before = objectsOf(l, pdf);
  const latin = pdf.embedStandardFont(l.StandardFonts.Helvetica);
  let wide: PDFFont | null = null;
  const fields: FilledField[] = [];
  const notes = isSigned(signatures) ? [isAdded ? KEPT : LEFT_OUT] : [];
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
  const hold = (name: string, value: string, shown: string): string => {
    const field = form.getTextField(name);
    // A currency without a letter here is left out, and the signs of the number stay as the form has them.
    const seen = canWrite(latin, shown) ? shown : shown.replaceAll(/\p{L}+\.?|[^\d.,'()%-]/gu, '');
    field.acroField.setValue(l.PDFHexString.fromText(seen));
    if (!fits(l, form, name, seen, latin)) notes.push(tooLong(name));
    if (!isKept) keep(name, 'DA');
    field.updateAppearances(latin);
    field.acroField.setValue(l.PDFHexString.fromText(value));
    return seen;
  };
  for (const [name, value] of Object.entries(values)) {
    const part = owners.get(name);
    if (part !== undefined) throw needsApp(isOwners(name, part));
    keep(name, 'DA');
    keep(name, 'Ff');
    const { held, ...filled } = set(l, form, name, value);
    if (held !== undefined) {
      fields.push({ ...filled, after: hold(name, held, filled.after) });
      continue;
    }
    fields.push(filled);
    if (filled.after === '' || typeof value === 'boolean') continue;
    if (hasFromRight(filled.after))
      throw needsApp(
        `the text for "${short(name, 80)}" runs from right to left, and its letters cannot be set in a form here. The owner can type it in a program for PDF. Fill in the others without it`,
      );
    const isLatin = canWrite(latin, filled.after);
    if (isLatin) {
      if (!fits(l, form, name, filled.after, latin)) notes.push(tooLong(name));
      if (!isKept) keep(name, 'DA');
      continue;
    }
    if (wide === null) {
      await readsFonts(pdf);
      // The whole font: whoever fills on needs letters that are not there yet.
      wide = await pdf.embedFont(fontFile('regular'), { subset: false });
    }
    const letters = new Set(wide.getCharacterSet());
    const lacks = [...filled.after].filter((c) => !letters.has(c.codePointAt(0) ?? 0) && !/\s/.test(c));
    if (lacks.length > 0)
      throw wrong(
        `"${short(name, 80)}": there is no letter here for ${[...new Set(lacks)].slice(0, 10).join(' ')}`,
      );
    if (!fits(l, form, name, filled.after, wide)) notes.push(tooLong(name));
    if (!isKept) keep(name, 'DA');
    const field = form.getField(name);
    if (field instanceof l.PDFTextField || field instanceof l.PDFDropdown || field instanceof l.PDFOptionList)
      field.updateAppearances(wide);
  }
  const calculated = workOut(l, pdf, values, pictures);
  for (const { name, value, shown, before } of calculated.worked) {
    keep(name, 'DA');
    keep(name, 'Ff');
    fields.push({ name, before, after: hold(name, value, shown) });
  }
  notes.push(...saysOf(calculated, hasOlder));
  const told = { fields, notes, named: [...calculated.not.keys()], apart: calculated.apart };
  for (const { name } of fields) {
    const field = form.getField(name);
    if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances(latin);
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
const HOW = { SUM: 'the sum', PRD: 'the product', AVG: 'the average', MIN: 'the least', MAX: 'the greatest' };
const named = (names: readonly string[]): string =>
  `${names
    .slice(0, MOST_NAMES)
    .map((n) => `"${short(n, 80)}"`)
    .join(', ')}${names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : ''}`;
/** What became of the fields that the form works out itself. */
function saysOf({ worked, not, set: given, apart, mayReach }: Calculated, hasOlder: boolean): string[] {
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
    ...(hasOlder
      ? [
          'The form had scripts that set or check fields in Adobe\u2019s programs. They are not in the copy, so look at its totals.',
        ]
      : []),
  ];
}
const isOwners = (name: string, part: OwnersPart): string =>
  `"${short(name, 80)}" is for ${part === 'date' ? 'the day of the signature' : 'a signature'}, which only the owner fills in. Fill in the others without it`;
const isTyped = (name: string): string =>
  `"${short(name, 80)}" is filled in already, and it is for a signature or its day, so whatever is changed now would stand above a signature whose writer never saw it. Ask for the blank form, or let the owner change it`;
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
function canWrite(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text.replaceAll(/\s/g, ' '));
    return true;
  } catch {
    return false;
  }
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
