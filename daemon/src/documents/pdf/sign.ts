import type {
  PDFDict,
  PDFDocument,
  PDFField,
  PDFFont,
  PDFImage,
  PDFObject,
  PDFWidgetAnnotation,
} from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { failed, needsApp, wrong } from '../limits.ts';
import { fontFile, signsFile } from '../make/fonts.ts';
import { readsFonts } from '../make/pdf.ts';
import type { Library } from './library.ts';

/**
 * What the owner has ordered to be signed (R-710): their name, their initials and the day go into the fields for them, and
 * `picture`, which they gave, onto its field. None of it is a digital signature with a key.
 */
export interface Signing {
  picture?: { field: string; bytes: Buffer };
}
/** What a field for a signature shows, which holds no text of its own. */
type Shown = { text: string; font: PDFFont } | { image: PDFImage; turn: number };

/** The letters of a name in a field for a signature, at most, and the space beside them, in points. */
const [LETTERS, LEAST, ASIDE] = [14, 4, 2];
/** The height of a capital in parts of the size of its letters. */
const CAPITAL = 0.7;

/** A picture without the notes that a camera puts into it, as where it was taken, and how far it has to be turned to stand upright. */
function bare(jpeg: Buffer): { bytes: Buffer; turn: number } {
  const kept = [jpeg.subarray(0, 2)];
  let [at, turn] = [2, 0];
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const [mark = 0, next] = [jpeg[at + 1], at + 2 + jpeg.readUInt16BE(at + 2)];
    const isNote = mark === 0xfe || (mark > 0xe0 && mark < 0xf0 && mark !== 0xee);
    if (mark === 0xe1) turn = turnIn(jpeg.subarray(at + 4, next)) ?? turn;
    if (!isNote) kept.push(jpeg.subarray(at, next));
    at = next;
  }
  return { bytes: Buffer.concat([...kept, jpeg.subarray(at)]), turn };
}
/** Clockwise, out of the notes of a camera (Exif, tag 274). */
const TURNS: Readonly<Record<number, number>> = { 3: 180, 6: 90, 8: 270 };
function turnIn(notes: Buffer): number | null {
  if (notes.length < 14 || notes.toString('latin1', 0, 6) !== 'Exif\0\0') return null;
  const tiff = notes.subarray(6);
  const isLittle = tiff.toString('latin1', 0, 2) === 'II';
  const two = (at: number): number => (isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const from = isLittle ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (from + 2 > tiff.length) return null;
  for (let i = 0, at = from + 2; i < two(from) && at + 12 <= tiff.length; i++, at += 12)
    if (two(at) === 274) return TURNS[two(at + 8)] ?? 0;
  return null;
}
async function imageOf(pdf: PDFDocument, bytes: Buffer): Promise<{ image: PDFImage; turn: number }> {
  if (bytes.subarray(1, 4).toString('latin1') === 'PNG') return { image: await pdf.embedPng(bytes), turn: 0 };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8)
    throw wrong('the picture of a signature is a PNG or a JPEG, and this is neither');
  const { bytes: own, turn } = bare(bytes);
  return { image: await pdf.embedJpg(own), turn };
}

/** How far a viewer turns what stands in the field, against the clock. */
function sideOf(l: Library, widget: PDFWidgetAnnotation): number {
  const looks = widget.dict.lookup(l.PDFName.of('MK'));
  const by = looks instanceof l.PDFDict ? looks.lookup(l.PDFName.of('R')) : undefined;
  return by instanceof l.PDFNumber ? ((by.asNumber() % 360) + 360) % 360 : 0;
}
const MATRIX: Readonly<Record<number, readonly number[]>> = {
  ...{ 90: [0, 1, -1, 0, 0, 0], 180: [-1, 0, 0, -1, 0, 0], 270: [0, -1, 1, 0, 0, 0] },
};

const said = (all: readonly number[]): string => all.map((n) => Number(n.toFixed(3))).join(' ');
/** As large as the place allows, in its middle. */
function pictured(wide: number, high: number, { image, turn }: Extract<Shown, { image: PDFImage }>): string {
  const [own, tall] = turn % 180 === 0 ? [image.width, image.height] : [image.height, image.width];
  const by = Math.min(wide / own, high / tall);
  const [w, h] = [own * by, tall * by];
  const [x, y] = [(wide - w) / 2, (high - h) / 2];
  const place = {
    ...{ 0: [w, 0, 0, h, x, y], 90: [0, -h, w, 0, x, y + h] },
    ...{ 180: [-w, 0, 0, -h, x + w, y + h], 270: [0, h, -w, 0, x + w, y] },
  }[turn as 0 | 90 | 180 | 270];
  return `q ${said(place)} cm /Im0 Do Q`;
}
function lettered(wide: number, high: number, { text, font }: Extract<Shown, { text: string }>): string {
  const across = (wide - 2 * ASIDE) / Math.max(font.widthOfTextAtSize(text, 1), 0.01);
  const size = Math.max(LEAST, Math.min(LETTERS, high * CAPITAL, across));
  const at = [ASIDE, (high - size * CAPITAL) / 2];
  return `q BT 0 g /F0 ${said([size])} Tf ${said(at)} Td ${String(font.encodeText(text))} Tj ET Q`;
}

/** Draws it onto every place of the field. What the field holds stays as it is. */
function drawInto(l: Library, pdf: PDFDocument, field: PDFField, what: Shown): void {
  const { context } = pdf;
  for (const widget of field.acroField.getWidgets()) {
    const { width, height } = widget.getRectangle();
    const side = sideOf(l, widget);
    const [wide, high] = side % 180 === 0 ? [width, height] : [height, width];
    const look = context.register(
      context.flateStream('image' in what ? pictured(wide, high, what) : lettered(wide, high, what), {
        ...{ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, wide, high] },
        ...(MATRIX[side] === undefined ? {} : { Matrix: [...MATRIX[side]] }),
        Resources: 'image' in what ? { XObject: { Im0: what.image.ref } } : { Font: { F0: what.font.ref } },
      }),
    );
    widget.dict.set(l.PDFName.of('AP'), context.obj({ N: look }));
    widget.dict.delete(l.PDFName.of('AS'));
  }
}
const atField = (name: string): string => `"${short(name, 80)}"`;
/** Puts a name into a field that is made for a signature with a key. It gets no key: it is the name as it is written. */
export function signWithName(l: Library, pdf: PDFDocument, name: string, text: string, font: PDFFont): void {
  drawInto(l, pdf, pdf.getForm().getField(name), { text, font });
}
export async function signWithPicture(
  l: Library,
  pdf: PDFDocument,
  { field: name, bytes }: NonNullable<Signing['picture']>,
): Promise<void> {
  const field = pdf.getForm().getField(name);
  if (!(field instanceof l.PDFTextField || field instanceof l.PDFSignature))
    throw wrong(`${atField(name)} is no field that shows a picture`);
  if (field.isReadOnly()) throw needsApp(`${atField(name)} is closed by whoever made the form`);
  drawInto(l, pdf, field, await imageOf(pdf, bytes));
}

const NUMBER = String.raw`(-?[\d.]+)`;
const OF_PICTURE = new RegExp(String.raw`^q ${Array(6).fill(NUMBER).join(' ')} cm /Im0 Do Q$`);
const OF_NAME = new RegExp(
  String.raw`^q BT 0 g /F0 ${NUMBER} Tf ${NUMBER} ${NUMBER} Td (<[0-9A-Fa-f]*>) Tj ET Q$`,
);
/**
 * Whether each place of the field shows this and nothing else. The checker makes the picture and the letters anew from what
 * was given, and holds them against what lies in the file.
 */
export async function checkSigned(
  l: Library,
  pdf: PDFDocument,
  name: string,
  what: { text: string } | { picture: Buffer },
): Promise<void> {
  const no = failed(`the field ${atField(name)} does not show what was given for it`);
  const own = await l.PDFDocument.create({ updateMetadata: false });
  const at = (d: PDFObject | undefined, ...path: string[]): PDFObject | undefined => {
    let now = d;
    for (const key of path) {
      const dict: PDFDict | undefined =
        now instanceof l.PDFDict ? now : now instanceof l.PDFRawStream ? now.dict : undefined;
      now = dict?.lookup(l.PDFName.of(key));
    }
    return now;
  };
  const widgets = pdf.getForm().getField(name).acroField.getWidgets();
  if (widgets.length === 0) throw no;
  for (const { dict } of widgets) {
    const look = at(dict, 'AP', 'N');
    if (!(look instanceof l.PDFRawStream)) throw no;
    const steps = Buffer.from(l.decodePDFRawStream(look).decode()).toString('latin1');
    if ('text' in what) {
      const letters = OF_NAME.exec(steps)?.[4]?.toUpperCase();
      if (letters === undefined || !(await writtenAs(l, own, what.text)).includes(letters)) throw no;
      continue;
    }
    const [, ...numbers] = OF_PICTURE.exec(steps) ?? [];
    const [a = 0, b = 0, c = 0, d = 0] = numbers.map(Number);
    if (Math.abs(a * d - b * c) < 1) throw no;
    const { image } = await imageOf(own, what.picture);
    await own.flush();
    const [given, stands] = [own.context.lookup(image.ref), at(look, 'Resources', 'XObject', 'Im0')];
    if (!isSamePicture(l, given, stands) || !isSamePicture(l, at(given, 'SMask'), at(stands, 'SMask')))
      throw no;
  }
}
function isSamePicture(l: Library, a: PDFObject | undefined, b: PDFObject | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (!(a instanceof l.PDFStream) || !(b instanceof l.PDFStream)) return false;
  const [width, height] = ['Width', 'Height'].map((key) => l.PDFName.of(key));
  return (
    [width, height].every(
      (key) => key !== undefined && String(a.dict.get(key)) === String(b.dict.get(key)),
    ) && Buffer.from(a.getContents()).equals(Buffer.from(b.getContents()))
  );
}
/** The text as each font here writes it. */
async function writtenAs(l: Library, pdf: PDFDocument, text: string): Promise<string[]> {
  const fonts = [pdf.embedStandardFont(l.StandardFonts.Helvetica)];
  for (const from of [fontFile, signsFile]) {
    const file = from('regular');
    if (file === null) continue;
    await readsFonts(pdf);
    fonts.push(await pdf.embedFont(file, { subset: false }));
  }
  return fonts.flatMap((font) => {
    try {
      return [String(font.encodeText(text)).toUpperCase()];
    } catch {
      return []; // this font has not all of its letters
    }
  });
}
