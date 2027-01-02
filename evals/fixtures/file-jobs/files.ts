import { type Library, library } from '../../../daemon/src/documents/pdf/library.ts';
import type { WordsLine } from '../../../daemon/src/documents/pdf/words.ts';

type PDFDocument = Awaited<ReturnType<Library['PDFDocument']['create']>>;
type PDFFont = ReturnType<PDFDocument['embedStandardFont']>;

const A4: [number, number] = [595.28, 841.89];

/** Invented people, one sheet for each language. */
export const SHEETS: readonly { names: readonly string[]; lines: readonly string[] }[] = [
  {
    names: ['Harriet Quillfeather', 'Desmond Oakhollow'],
    lines: [
      'Minutes of the garden club',
      'Present were Harriet Quillfeather and Desmond Oakhollow.',
      'The fee for the spring term stays at 48.50 for each member.',
    ],
  },
  {
    names: ['Jürgen Weißenbach', 'Käthe Grünmüller'],
    lines: [
      'Protokoll der Hausversammlung',
      'Anwesend waren Jürgen Weißenbach und Käthe Grünmüller.',
      'Die Rücklage beträgt nun 1.250,00 Euro für das Dach.',
    ],
  },
  {
    names: ['Anaïs Lefèvre', 'Théophile Garçonnet'],
    lines: [
      'Compte rendu de la réunion',
      'Étaient présents Anaïs Lefèvre et Théophile Garçonnet.',
      'Le budget de la fête reste à 320 euros cette année.',
    ],
  },
];

async function made(draw: (pdf: PDFDocument, l: Library, font: PDFFont) => Promise<void> | void) {
  const l = await library();
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  await draw(pdf, l, pdf.embedStandardFont(l.StandardFonts.Helvetica));
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

export const sheets = (): Promise<Buffer> =>
  made((pdf, _, font) => {
    for (const { lines } of SHEETS) {
      const page = pdf.addPage(A4);
      for (const [i, line] of lines.entries()) page.drawText(line, { ...placeOf(i), font });
    }
  });
const placeOf = (i: number): { x: number; y: number; size: number } => ({
  ...{ x: 60, y: 740 - i * 40, size: i === 0 ? 20 : 13 },
});
/** Where each line of a sheet stands, as somebody who reads its picture would say. */
export const linesOf = (): WordsLine[][] =>
  SHEETS.map(({ lines }) =>
    lines.map((text, i) => {
      const { x, y, size } = placeOf(i);
      const [left, right] = [x / A4[0], Math.min(0.98, (x + text.length * size * 0.5) / A4[0])];
      const [top, low] = [1 - (y + size * 0.8) / A4[1], 1 - (y - size * 0.2) / A4[1]];
      return {
        text,
        corners: [
          [left, top],
          [right, top],
          [right, low],
          [left, low],
        ],
      };
    }),
  );

/** Pictures of pages alone, as a scanner makes them. */
export const scanOf = (pictures: readonly Buffer[]): Promise<Buffer> =>
  made(async (pdf) => {
    for (const bytes of pictures) {
      const [width, height] = A4;
      pdf.addPage(A4).drawImage(await pdf.embedPng(bytes), { x: 0, y: 0, width, height });
    }
  });

/** Pages that a wrong hand would mix up: full, wide with a field, turned by a mark of its own, and cut out of a larger sheet. */
export const report = (isLater = false): Promise<Buffer> =>
  made((pdf, l, font) => {
    const one = pdf.addPage(A4);
    one.drawText('Report of the lighthouse keeper', { x: 60, y: 760, size: 22, font });
    for (let i = 0; i < 24; i++) {
      const line = `Night ${i + 1}: the lamp burned for ${7 + (i % 5)} hours and ${3 * i} boats passed.`;
      one.drawText(line, { x: 60, y: 710 - i * 24, size: 12, font });
    }
    if (isLater) one.drawText('A line that was added later', { x: 60, y: 90, size: 12, font });
    const wide = pdf.addPage([A4[1], A4[0]]);
    wide.drawRectangle({ x: 60, y: 60, width: 500, height: 200, color: l.rgb(0.8, 0.3, 0.2) });
    wide.drawText('A wide page with a red field', { x: 60, y: 500, size: 20, font });
    const turned = pdf.addPage(A4);
    turned.setRotation(l.degrees(90));
    turned.drawText('This page is turned by a mark of its own', { x: 60, y: 400, size: 16, font });
    const cut = pdf.addPage([800, 1000]);
    cut.setCropBox(100, 100, 500, 700);
    cut.drawText('Outside of what is seen', { x: 10, y: 960, size: 12, font });
    cut.drawText('Inside of what is seen', { x: 140, y: 600, size: 14, font });
    cut.drawEllipse({ x: 350, y: 350, xScale: 120, yScale: 60, color: l.rgb(0.1, 0.5, 0.3) });
    if (isLater) pdf.removePage(1);
  });

/** A form with a value, and a note of somebody on its page. */
export const form = (): Promise<Buffer> =>
  made((pdf, l, font) => {
    const page = pdf.addPage(A4);
    page.drawText('Order of seeds', { x: 60, y: 760, size: 20, font });
    const field = pdf.getForm().createTextField('buyer');
    field.setText('Priya Lanternby');
    field.addToPage(page, { x: 60, y: 690, width: 260, height: 24, font });
    const note = { Type: 'Annot', Subtype: 'Square', Rect: [60, 540, 300, 600], C: [1, 0, 0] };
    const says = l.PDFHexString.fromText('Ask again in May');
    page.node.addAnnot(pdf.context.register(pdf.context.obj({ ...note, Contents: says })));
  });
