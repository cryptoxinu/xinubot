import type { PDFDict, PDFDocument, PDFPage, PDFRef, PDFString } from '@cantoo/pdf-lib';
import { needsApp } from '../limits.ts';
import { type Library, library, loaded } from './library.ts';
import { signaturesIn } from './signatures.ts';

/** A line that was recognised: its corners from the upper left one clockwise, from 0 to 1 of the page as it is seen. */
export interface WordsLine {
  text: string;
  corners: [number, number][];
}
/** The lines of one page, from 0. */
export interface WordsOnPage {
  page: number;
  lines: WordsLine[];
}

/** The name of the letters. A reader knows by it that a program has read the words off a picture. */
export const RECOGNISED = 'XinuWords';
/** Every letter is as wide, in thousandths of its height, and a line is stretched to the width that it has on the page. */
const WIDTH = 500;
/** The letters of one font, each with a code of two bytes. */
const EACH = 65_000;
const hex = (n: number): string => n.toString(16).padStart(4, '0');
const utf16 = (letter: string): string => Buffer.from(letter, 'utf16le').swap16().toString('hex');

/**
 * Letters that nothing draws, and whose meaning a reader finds in the file. They stand in a font of the kind Type0 without
 * a file: the readers of the Mac find no word at all in one of the kind Type3 (E10).
 */
class Letters {
  readonly #pdf: PDFDocument;
  readonly #l: Library;
  readonly #codes = new Map<string, number>();
  readonly #refs: PDFRef[] = [];

  constructor(l: Library, pdf: PDFDocument) {
    [this.#l, this.#pdf] = [l, pdf];
  }
  /** The number of the font, and the code of the letter in it. */
  codeOf(letter: string): { font: number; code: number } {
    const n = this.#codes.get(letter) ?? this.#codes.size;
    this.#codes.set(letter, n);
    return { font: Math.floor(n / EACH), code: (n % EACH) + 1 };
  }
  ref(font: number): PDFRef {
    while (this.#refs.length <= font) this.#refs.push(this.#pdf.context.nextRef());
    return this.#refs[font] as PDFRef;
  }
  settle(): void {
    const { context } = this.#pdf;
    const all = [...this.#codes.keys()];
    for (const [i, ref] of this.#refs.entries()) {
      const letters = all.slice(i * EACH, (i + 1) * EACH);
      const FontDescriptor = context.register(
        context.obj({
          ...{ Type: 'FontDescriptor', FontName: RECOGNISED, Flags: 4, FontBBox: [0, -200, WIDTH, 800] },
          ...{ ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 },
        }),
      );
      const said = (text: string): PDFString => this.#l.PDFString.of(text);
      const below = context.register(
        context.obj({
          ...{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: RECOGNISED, DW: WIDTH, FontDescriptor },
          ...{
            CIDSystemInfo: { Registry: said('Adobe'), Ordering: said('Identity'), Supplement: 0 },
            CIDToGIDMap: 'Identity',
          },
        }),
      );
      const font = {
        ...{ Type: 'Font', Subtype: 'Type0', BaseFont: RECOGNISED, Encoding: 'Identity-H' },
        DescendantFonts: [below],
        ToUnicode: context.register(context.flateStream(meaningOf(letters))),
      };
      context.assign(ref, context.obj(font));
    }
  }
}
function meaningOf(letters: readonly string[]): string {
  const maps: string[] = [];
  for (let n = 0; n < letters.length; n += 100) {
    const part = letters.slice(n, n + 100);
    maps.push(`${part.length} beginbfchar`);
    maps.push(...part.map((x, k) => `<${hex(n + k + 1)}> <${utf16(x)}>`), 'endbfchar');
  }
  return [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <0000> <ffff> endcodespacerange',
    ...maps,
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
}

/** Where a point of the page as it is seen lies in the page itself. */
function placed(page: PDFPage, [u, v]: [number, number]): [number, number] {
  const { x, y, width, height } = page.getCropBox();
  switch (((page.getRotation().angle % 360) + 360) % 360) {
    case 90:
      return [x + v * width, y + u * height];
    case 180:
      return [x + (1 - u) * width, y + v * height];
    case 270:
      return [x + (1 - v) * width, y + (1 - u) * height];
    default:
      return [x + u * width, y + (1 - v) * height];
  }
}
/** The other way round: where a place in the page stands as it is seen, as left, top, right and bottom from 0 to 1. */
export function areaOf(page: PDFPage, rect: readonly number[]): Area {
  const { x, y, width, height } = page.getCropBox();
  const [a = 0, b = 0, c = 0, d = 0] = rect;
  const [left, right] = [(Math.min(a, c) - x) / width, (Math.max(a, c) - x) / width];
  const [low, high] = [(Math.min(b, d) - y) / height, (Math.max(b, d) - y) / height];
  switch (((page.getRotation().angle % 360) + 360) % 360) {
    case 90:
      return [low, left, high, right];
    case 180:
      return [1 - right, low, 1 - left, high];
    case 270:
      return [1 - high, 1 - right, 1 - low, 1 - left];
    default:
      return [left, 1 - high, right, 1 - low];
  }
}
export type Area = [number, number, number, number];
const n3 = (x: number): string => String(Math.round(x * 1000) / 1000);

/** Puts recognised words behind the pictures of a scan. All that was in the file stays as it was, byte for byte. */
export async function withWords(bytes: Buffer, pages: readonly WordsOnPage[]): Promise<Buffer> {
  const l = await library();
  const pdf = await loaded(l, bytes, true);
  if (signaturesIn(l, pdf, bytes).others > 0)
    throw needsApp(
      'the file is digitally signed, and words put into it would be a change of what was signed. The owner can use the file as it is, or give the scan from before it was signed',
    );
  const snapshot = pdf.takeSnapshot();
  const letters = new Letters(l, pdf);
  for (const { page: number, lines } of pages) {
    const page = pdf.getPage(number);
    snapshot.markObjForSave(page.node);
    const steps = stepsOf(page, lines, letters);
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(steps)));
    // Resources that stand in objects of their own have changed as well.
    const resources: PDFDict | undefined = page.node.Resources();
    for (const o of [resources, resources?.lookup(l.PDFName.of('Font'))])
      if (o !== undefined) snapshot.markObjForSave(o);
  }
  letters.settle();
  const added = Buffer.from(await pdf.saveIncremental(snapshot, { useObjectStreams: false }));
  // Some versions of the library give the whole file, and some what comes behind the old bytes.
  return added.subarray(0, bytes.length).equals(bytes) ? added : Buffer.concat([bytes, added]);
}

/** What a page has to do for its words: nothing that is seen, with each line as long as it is in the picture. */
function stepsOf(page: PDFPage, lines: readonly WordsLine[], letters: Letters): string {
  const fonts = new Map<number, string>();
  const steps = ['q', 'BT', '3 Tr'];
  for (const { text, corners } of lines) {
    const [upper, , right, left] = corners.map((c) => placed(page, c));
    if (upper === undefined || right === undefined || left === undefined || text === '') continue;
    const [dx, dy] = [right[0] - left[0], right[1] - left[1]];
    const [long, high] = [Math.hypot(dx, dy), Math.hypot(upper[0] - left[0], upper[1] - left[1])];
    if (long < 0.1 || high < 0.1) continue;
    const all = [...text];
    const [c, s, up] = [dx / long, dy / long, 0.2 * high];
    const place = [c, s, -s, c, left[0] - s * up, left[1] + c * up].map(n3).join(' ');
    steps.push(`${n3((100_000 * long) / (all.length * WIDTH * high))} Tz`, `${place} Tm`);
    let [open, run] = [-1, ''];
    const close = (): void => {
      if (run !== '') steps.push(`<${run}> Tj`);
      run = '';
    };
    for (const { font, code } of all.map((x) => letters.codeOf(x))) {
      if (font !== open) {
        close();
        const name = fonts.get(font) ?? page.node.newFontDictionary(RECOGNISED, letters.ref(font)).toString();
        fonts.set(font, name);
        steps.push(`${name} ${n3(high)} Tf`);
        open = font;
      }
      run += hex(code);
    }
    close();
  }
  return [...steps, 'ET', 'Q'].join('\n');
}

/** The pages, from 0, whose words a program has read off a picture. Nothing of a file without the name is looked at. */
export async function recognisedIn(bytes: Buffer): Promise<number[]> {
  if (!bytes.includes(RECOGNISED)) return [];
  const l = await library();
  const pdf = await loaded(l, bytes, false).catch(() => null);
  const isOurs = (font: unknown): boolean =>
    font instanceof l.PDFDict && String(font.lookup(l.PDFName.of('BaseFont'))) === `/${RECOGNISED}`;
  return (pdf?.getPages() ?? []).flatMap(({ node }, i) => {
    const fonts = node.Resources()?.lookup(l.PDFName.of('Font'));
    return fonts instanceof l.PDFDict && fonts.keys().some((k) => isOurs(fonts.lookup(k))) ? [i] : [];
  });
}
