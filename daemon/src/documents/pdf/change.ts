import type { PDFDocument, PDFFont, PDFForm, PDFRef } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { DocFault, broken, needsApp, wrong } from '../limits.ts';
import { fontFile } from '../make/fonts.ts';
import { readsFonts } from '../make/pdf.ts';
import type { StatedSpan } from '../verify.ts';

type Library = typeof import('@cantoo/pdf-lib');
const library = (): Promise<Library> => import('@cantoo/pdf-lib');

const SIGNED =
  'the PDF is signed, and any change would break the signature. Ask for a copy without it, or let the owner do it where they signed';
async function load(l: Library, bytes: Buffer, isAdded: boolean): Promise<PDFDocument> {
  let pdf: PDFDocument;
  try {
    pdf = await l.PDFDocument.load(bytes, {
      ...{
        updateMetadata: false,
        throwOnInvalidObject: true,
        preserveXFA: true,
        forIncrementalUpdate: isAdded,
      },
    });
  } catch {
    throw new DocFault('unsupported', 'the PDF is locked or not sound, so it is only read and not changed');
  }
  // A signature names the bytes that it covers, also one that stands in no field.
  if (/\/ByteRange\s*\[/.test(bytes.toString('latin1')) || isSigned(l, pdf)) throw needsApp(SIGNED);
  return pdf;
}
function isSigned(l: Library, pdf: PDFDocument): boolean {
  const form = pdf.catalog.getAcroForm();
  if (form === undefined) return false;
  return form
    .getAllFields()
    .some(([field]) => field instanceof l.PDFAcroSignature && field.V() !== undefined);
}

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
/** Fills fields of a form. All is added behind the last byte, so that the old file stands whole at the front (rule 26). */
export async function fillPdf(bytes: Buffer, values: FieldValues): Promise<ChangedPdf> {
  const l = await library();
  const pdf = await load(l, bytes, true);
  if (pdf.catalog.getAcroForm() === undefined)
    throw new DocFault(
      'unsupported',
      'the PDF has no form to fill. It only looks like one; the owner has to write on it in a viewer',
    );
  const form = pdf.getForm();
  if (form.hasXFA())
    throw new DocFault(
      'unsupported',
      'the form is one of the old kind (XFA), which only Adobe’s own programs fill',
    );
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
  const notes: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    const filled = set(l, form, name, value);
    fields.push(filled);
    if (filled.after === '' || typeof value === 'boolean') continue;
    const isLatin = canWrite(latin, filled.after);
    if (isLatin) {
      if (!fits(l, form, name, filled.after, latin)) notes.push(tooLong(name));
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
    const field = form.getField(name);
    if (field instanceof l.PDFTextField || field instanceof l.PDFDropdown || field instanceof l.PDFOptionList)
      field.updateAppearances(wide);
  }
  form.updateFieldAppearances(latin);
  // The library adds what is new; what has changed has to be named.
  await pdf.flush();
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
  const widgets = field.acroField.getWidgets();
  const SIZE = /([\d.]+)(\s+Tf)/;
  const looks = [field.acroField, ...widgets].map((x) => x.getDefaultAppearance());
  const stated = Math.max(0, ...looks.map((da) => Number(SIZE.exec(da ?? '')?.[1] ?? 0)));
  if (stated > 0 && isSeen(stated)) return true;
  if (field.isCombed()) return true;
  const from = stated > 0 ? Math.min(stated, OPEN_SIZE) : OPEN_SIZE;
  let size = from;
  while (size > LEAST_SIZE && !isSeen(size)) size = Math.max(LEAST_SIZE, size - 0.5);
  for (const x of [field.acroField, ...widgets]) {
    const da = x.getDefaultAppearance();
    if (da !== undefined) x.setDefaultAppearance(da.replace(SIZE, `${size}$2`));
  }
  return isSeen(size);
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
  if (field instanceof l.PDFSignature) throw needsApp(`${at} is for a signature, which is the owner's alone`);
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
    const from = await load(l, file, false);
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
