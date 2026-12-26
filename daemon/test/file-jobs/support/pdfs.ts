import { crc32, deflateSync } from 'node:zlib';
import type { PDFDocument } from '@cantoo/pdf-lib';
import { type Library, library } from '../../../src/documents/pdf/library.ts';

export const A4: [number, number] = [595, 842];

/** A PNG in which every dot has this colour. */
export function png(width: number, height: number, colour: readonly [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + width * 3);
  for (let i = 1; i < row.length; i += 3) row.set(colour, i);
  const part = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)), { level: 1 });
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    ...[part('IHDR', head), part('IDAT', rows), part('IEND', Buffer.alloc(0))],
  ]);
}

async function made(draw: (pdf: PDFDocument, l: Library) => Promise<void> | void): Promise<Buffer> {
  const l = await library();
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  await draw(pdf, l);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
/** A page for each text, with its lines. */
export const textPdf = (pages: readonly string[]): Promise<Buffer> =>
  made((pdf) => {
    for (const text of pages) pdf.addPage(A4).drawText(text, { x: 50, y: 780, size: 11, lineHeight: 14 });
  });
/** Pages that are pictures alone, each with a number of its own in the picture. A text is a page with words. */
export const scanPdf = (pages: readonly (number | string)[], turn = 0): Promise<Buffer> =>
  made(async (pdf, l) => {
    for (const one of pages) {
      const page = pdf.addPage(A4);
      if (typeof one === 'string') {
        page.drawText(one, { x: 50, y: 780, size: 11 });
        continue;
      }
      const picture = await pdf.embedPng(png(20, 28, [one, 200, 100]));
      page.drawImage(picture, { x: 0, y: 0, width: A4[0], height: A4[1] });
      page.setRotation(l.degrees(turn));
    }
  });
/** The same, and whoever opens it starts something that leads out of it. */
export async function reachingOut(bytes: Buffer, to: string): Promise<Buffer> {
  const l = await library();
  const pdf = await l.PDFDocument.load(bytes, { updateMetadata: false });
  const F = { FS: 'URL', F: l.PDFString.of(to) };
  pdf.catalog.set(l.PDFName.of('OpenAction'), pdf.context.obj({ S: 'SubmitForm', F }));
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
/** The same, encrypted. Without a password it opens for everybody, and only its maker may change what may be done with it. */
export async function encrypted(bytes: Buffer, userPassword = ''): Promise<Buffer> {
  const pdf = await (await library()).PDFDocument.load(bytes, { updateMetadata: false });
  pdf.encrypt({ userPassword, ownerPassword: 'of its maker', permissions: { modifying: false } });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
