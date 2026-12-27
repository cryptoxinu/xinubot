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

/** A file with whatever `draw` puts into it, written so that its parts can be read in its bytes. */
export async function made(draw: (pdf: PDFDocument, l: Library) => Promise<void> | void): Promise<Buffer> {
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

/** A page that shows one picture: how large it is in points, and its dots as three bytes each. */
export interface Dots {
  size: readonly [number, number];
  wide: number;
  high: number;
  dots: Buffer;
}
export interface Extra {
  /** Behind the entries of a dictionary. */
  catalog?: string;
  info?: string;
  page?: string;
  picture?: string;
  steps?: string;
  /** Objects of their own, by their number from 90. */
  objects?: readonly string[];
  /** Behind the packed dots, inside their stream. */
  behind?: Buffer;
  after?: Buffer;
}
/** The file that the Mac makes of painted pictures: written by hand, so that a test can put anything into it. */
export function picturePdf(pages: readonly Dots[], extra: Extra = {}): Buffer {
  const parts: Buffer[] = [];
  const places = new Map<number, number>();
  let at = 0;
  const put = (part: Buffer | string): void => {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    parts.push(bytes);
    at += bytes.length;
  };
  const object = (n: number, body: string, stream?: Buffer): void => {
    places.set(n, at);
    put(`${n} 0 obj\n${body}\n`);
    if (stream !== undefined) for (const p of ['stream\n', stream, '\nendstream\n']) put(p);
    put('endobj\n');
  };
  const { catalog = '', info = '', page: ofPage = '', picture = '', steps = '', objects = [] } = extra;
  put('%PDF-1.3\n%\xc4\xe5\xf2\xe5\n');
  object(1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`);
  const kids = pages.map((_, i) => `${10 + i * 3} 0 R`).join(' ');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [ ${kids} ] >>`);
  object(
    3,
    `<< /Producer (macOS Version 27.3 \\(Build 27D100\\) Quartz PDFContext) /CreationDate (D:20261227120000Z00'00') ${info} >>`,
  );
  for (const [i, { size, wide, high, dots }] of pages.entries()) {
    const [page, contents, image] = [10 + i * 3, 11 + i * 3, 12 + i * 3];
    object(
      page,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.join(' ')}] /Contents ${contents} 0 R /Resources << /ProcSet [ /PDF /ImageC ] /XObject << /Im1 ${image} 0 R >> >> ${ofPage} >>`,
    );
    const own = deflateSync(Buffer.from(`q ${size[0]} 0 0 ${size[1]} 0 0 cm /Im1 Do Q ${steps}`, 'latin1'));
    object(contents, `<< /Filter /FlateDecode /Length ${own.length} >>`, own);
    const packed = Buffer.concat([deflateSync(dots, { level: 1 }), extra.behind ?? Buffer.alloc(0)]);
    object(
      image,
      `<< /Type /XObject /Subtype /Image /Width ${wide} /Height ${high} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${packed.length} ${picture} >>`,
      packed,
    );
  }
  for (const [i, body] of objects.entries()) object(90 + i, body);
  const start = at;
  const numbers = [...places.keys()].sort((a, b) => a - b);
  put(`xref\n0 1\n0000000000 65535 f \n`);
  for (const n of numbers) put(`${n} 1\n${String(places.get(n)).padStart(10, '0')} 00000 n \n`);
  put(
    `trailer\n<< /Size ${(numbers.at(-1) ?? 0) + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  );
  if (extra.after !== undefined) put(extra.after);
  return Buffer.concat(parts);
}
