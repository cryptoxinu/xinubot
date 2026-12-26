import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFObject,
  type PDFRef,
} from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import type { FieldValues } from '../../../src/documents/pdf/change.ts';
import { type Change, carryOut } from '../../../src/documents/work.ts';
import { TODAY, tagOf } from './books.ts';
import { madeForm } from './made.ts';

/** The change by one step and its check by the other one, as two processes do it. */
export async function carried(
  old: Buffer,
  change: Change,
  other?: Buffer,
): Promise<{ next: Buffer; answer: JsonObject }> {
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const second = other === undefined ? {} : { other: { name: 'b.pdf', tag: tagOf(other) } };
  const from = (name: string): Buffer => (name === 'other' && other !== undefined ? other : old);
  const was = Buffer.from(old);
  const work = { is: 'write', change } as const;
  const { made, stated, answer } = await carryOut(
    { files: { input: given, ...second }, today: TODAY, work },
    from,
  );
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut(
    { files: { input: given, next: given, ...second }, today: TODAY, work: { is: 'check', change }, stated },
    (name) => (name === 'next' ? made : from(name)),
  );
  assert.ok(old.equals(was), 'the original is what it was');
  return { next: made, answer };
}
export const fill = (old: Buffer, fields: FieldValues): ReturnType<typeof carried> =>
  carried(old, { op: 'fill', fields });
/** As the owner has told the bot to change exactly this form (R-548). */
export const fillSigned = (old: Buffer, fields: FieldValues): ReturnType<typeof carried> =>
  carried(old, { op: 'fill', fields, onSigned: 'take_out' });

/** A form with these captions, each above its field, which are named `q0`, `q1` and so on. */
export const asks = (
  captions: readonly string[],
  typed: Record<string, string> = {},
  more: (pdf: PDFDocument) => void = () => undefined,
): Promise<Buffer> =>
  madeForm((pdf) => {
    const [page, form] = [pdf.getPage(0), pdf.getForm()];
    captions.forEach((words, i) => {
      const [x = 0, y = 0] = placeOf(i);
      page.drawText(words, { x, y: y + 20, size: 8 });
      form.createTextField(`q${i}`).addToPage(page, { x, y, width: 120, height: 16 });
    });
    for (const [name, text] of Object.entries(typed)) form.getTextField(name).setText(text);
    form.updateFieldAppearances();
    more(pdf);
  });
/** The place of the field `q<i>`, 120 by 16 points. */
export const placeOf = (i: number): number[] => [
  ...[50 + (i % 3) * 180, 440 - Math.floor(i / 3) * 48],
  ...[170 + (i % 3) * 180, 456 - Math.floor(i / 3) * 48],
];

/** What somebody has drawn or typed over a page in a viewer. */
export function over(pdf: PDFDocument, subtype: string, rect: readonly number[], text?: string): PDFRef {
  const { context } = pdf;
  const [left = 0, bottom = 0, right = 0, top = 0] = rect;
  const stroke = `1 w ${left} ${bottom} m ${left + 20} ${top} ${right - 20} ${bottom} ${right} ${top} c S`;
  const picture = context.register(
    context.flateStream(stroke, { Type: 'XObject', Subtype: 'Form', BBox: [...rect] }),
  );
  const ref = context.register(
    context.obj({
      ...{ Type: 'Annot', Subtype: subtype, Rect: [...rect], F: 4 },
      ...(text === undefined
        ? { AP: { N: picture } }
        : { Contents: PDFHexString.fromText(text), DA: PDFHexString.fromText('/Helv 10 Tf 0 g') }),
      ...(subtype === 'Ink' ? { InkList: [[left, bottom, right, top]] } : {}),
    }),
  );
  pdf.getPage(0).node.addAnnot(ref);
  return ref;
}

/** A picture that is part of the page: white, with ink where `ink` says so. */
export function painted(
  pdf: PDFDocument,
  [left = 0, bottom = 0, right = 0, top = 0]: readonly number[],
  ink: (x: number, y: number) => boolean,
): void {
  const { context } = pdf;
  const [width, height] = [Math.round(right - left), Math.round(top - bottom)];
  const dots = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (ink(left + x, top - y)) dots.fill(20, (y * width + x) * 3, (y * width + x) * 3 + 3);
  const kind = { Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', BitsPerComponent: 8 };
  const image = context.stream(deflateSync(dots), {
    ...{ ...kind, Width: width, Height: height, Filter: 'FlateDecode' },
  });
  const { node } = pdf.getPage(0);
  node.setXObject(PDFName.of('Scan'), context.register(image));
  draws(pdf, `q ${width} 0 0 ${height} ${left} ${bottom} cm /Scan Do Q`);
}
export const draws = (pdf: PDFDocument, content: string): void =>
  pdf.getPage(0).node.addContentStream(pdf.context.register(pdf.context.flateStream(content)));
/** A line as a hand draws it, between these corners. */
export const scrawl = ([left = 0, bottom = 0, right = 0, top = 0]: readonly number[]): string => {
  const [wide, high] = [(right - left) / 8, top - bottom];
  const waves = Array.from({ length: 8 }, (_, i) => {
    const x = left + i * wide;
    return `${x + 2} ${bottom + high} ${x + 4} ${bottom} ${x + wide} ${bottom + high / 2} c`;
  });
  return `q 1 w ${left} ${bottom} m ${waves.join(' ')} S Q`;
};

/** Everything that the file holds, as text, with what its pictures draw. */
export async function wholeOf(bytes: Buffer): Promise<string> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true });
  const said = (o: PDFObject): string => {
    if (o instanceof PDFHexString) return JSON.stringify(o.decodeText());
    if (o instanceof PDFArray) return `[${o.asArray().map(said).join(' ')}]`;
    if (o instanceof PDFDict)
      return `<<${o
        .entries()
        .map(([k, v]) => `${String(k)} ${said(v)}`)
        .join(' ')}>>`;
    return o.toString();
  };
  return pdf.context
    .enumerateIndirectObjects()
    .map(([, o]) => said(o))
    .join('\n');
}
