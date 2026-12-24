import type {
  PDFAcroField,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFForm,
  PDFName,
  PDFObject,
  PDFRef,
  PDFWidgetAnnotation,
} from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { DocFault, broken, needsApp, wrong } from '../limits.ts';
import { fontFile } from '../make/fonts.ts';
import { readsFonts } from '../make/pdf.ts';
import type { StatedSpan } from '../verify.ts';
import { type Calculated, calculatesInXfa, workOut } from './calculate.ts';
import { leaveOut } from './leave-out.ts';
import { type Library, library, loaded } from './library.ts';
import type { OwnersPart } from './owners-fields.ts';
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
}
export interface ChangedPdf {
  bytes: Buffer;
  manifest: StatedSpan[];
  fields: FilledField[];
  notes: string[];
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
 */
export async function fillPdf(
  bytes: Buffer,
  values: FieldValues,
  owners: ReadonlyMap<string, OwnersPart> = new Map(),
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
  const hasOlder = !isAdded && calculatesInXfa(l, pdf);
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
  for (const [name, value] of Object.entries(values)) {
    const part = owners.get(name);
    if (part !== undefined) throw needsApp(isOwners(name, part));
    keep(name, 'DA');
    keep(name, 'Ff');
    const filled = set(l, form, name, value);
    fields.push(filled);
    if (filled.after === '' || typeof value === 'boolean') continue;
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
  const calculated = workOut(l, pdf, values);
  for (const { name, value, shown } of calculated.worked) {
    keep(name, 'DA');
    keep(name, 'Ff');
    const field = form.getTextField(name);
    const before = field.getText() ?? '';
    // Drawn as the form shows it, and held as the bare number that a viewer calculates with.
    const isShown = canWrite(latin, shown) && shown.length <= (field.getMaxLength() ?? Infinity);
    const seen = isShown ? shown : value;
    field.setText(seen);
    if (!fits(l, form, name, seen, latin)) notes.push(tooLong(name));
    if (!isKept) keep(name, 'DA');
    field.updateAppearances(latin);
    field.acroField.setValue(l.PDFHexString.fromText(value));
    fields.push({ name, before, after: value });
  }
  notes.push(...saysOf(calculated, hasOlder));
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
    return { bytes: made, ...{ manifest: [], fields, notes } };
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
    ...{ fields, notes },
  };
}
const HOW = { SUM: 'the sum', PRD: 'the product', AVG: 'the average', MIN: 'the least', MAX: 'the greatest' };
const named = (names: readonly string[]): string =>
  `${names
    .slice(0, MOST_NAMES)
    .map((n) => `"${short(n, 80)}"`)
    .join(', ')}${names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : ''}`;
/** What became of the fields that the form works out itself. */
function saysOf({ worked, not, set: given }: Calculated, hasOlder: boolean): string[] {
  return [
    ...worked.map(
      ({ name, how, count }) => `Worked out again: "${short(name, 80)}", ${HOW[how]} of ${count} fields.`,
    ),
    ...(not.length === 0
      ? []
      : [
          `Not worked out again: ${named(not)}. A script of the form does that, and none is run here, so what stands there may be old. A program for PDF works it out, or give the value here.`,
        ]),
    ...(given.length === 0
      ? []
      : [`The form works out ${named(given)} itself, so a program for PDF may put its own value there.`]),
    ...(hasOlder
      ? [
          'The form had scripts that work out fields in Adobe\u2019s programs. They are not in the copy, so look at its totals.',
        ]
      : []),
  ];
}
const isOwners = (name: string, part: OwnersPart): string =>
  `"${short(name, 80)}" is for ${part === 'date' ? 'the day of the signature' : 'a signature'}, which only the owner fills in. Fill in the others without it`;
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

function set(l: Library, form: PDFForm, name: string, value: string | boolean): FilledField {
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
    const before = field.getText() ?? '';
    field.setText(value);
    return { name, before, after: value };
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

/** A new file of pages of one PDF, and of another one behind them if asked. */
export async function pagesOf(
  bytes: Buffer,
  o: { keep?: string; add?: string },
  other?: Buffer,
): Promise<ChangedPdf> {
  const l = await library();
  const next = await l.PDFDocument.create({ updateMetadata: false });
  const notes: string[] = [];
  for (const [file, wanted] of [
    [bytes, o.keep],
    ...(other === undefined ? [] : ([[other, o.add]] as const)),
  ] as const) {
    const from = await loaded(l, file, false);
    const signatures = signaturesIn(l, from, file);
    if (isSigned(signatures)) {
      dropSignatures(l, from);
      notes.push(
        signatures.others > 0 ? 'The file is signed. The signature is not in the new file.' : NOT_IN_PAGES,
      );
    }
    const count = from.getPageCount();
    if (count === 0) throw broken('it has no page');
    for (const page of await next.copyPages(from, pagesIn(wanted ?? '1-', count))) next.addPage(page);
    if ((from.catalog.getAcroForm()?.getAllFields().length ?? 0) > 0)
      notes.push('Fields of a form are only seen in the new file and cannot be filled there.');
  }
  return {
    bytes: Buffer.from(await next.save({ useObjectStreams: false })),
    ...{ manifest: [], fields: [], notes: [...new Set(notes)] },
  };
}
