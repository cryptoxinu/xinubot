import type { PDFDict, PDFDocument, PDFPage, PDFRef } from "@cantoo/pdf-lib";
import type { Library } from "../../daemon/src/documents/pdf/library.ts";

/** A line as it was recognised: its corners from the upper left one clockwise, from 0 to 1, with 0 at the top. */
export interface Line {
  text: string;
  corners: [number, number][];
  sure: number;
}
export type Way = "type3" | "type0";

const WIDTH = 500;
const hex = (n: number, digits: number): string =>
  n.toString(16).padStart(digits, "0");
const utf16 = (letter: string): string =>
  Buffer.from(letter, "utf16le").swap16().toString("hex");

/** Letters that nothing draws, but whose meaning a reader finds in the file. */
class Letters {
  readonly #l: Library;
  readonly #pdf: PDFDocument;
  readonly #way: Way;
  readonly #codes = new Map<string, number>();
  readonly #refs: PDFRef[] = [];
  constructor(l: Library, pdf: PDFDocument, way: Way) {
    [this.#l, this.#pdf, this.#way] = [l, pdf, way];
  }
  get #each(): number {
    return this.#way === "type3" ? 255 : 65_000;
  }
  /** The number of the font, and the code of the letter in it. */
  codeOf(letter: string): { font: number; code: number } {
    const n = this.#codes.get(letter) ?? this.#codes.size;
    this.#codes.set(letter, n);
    return { font: Math.floor(n / this.#each), code: (n % this.#each) + 1 };
  }
  written(code: number): string {
    return hex(code, this.#way === "type3" ? 2 : 4);
  }
  ref(font: number): PDFRef {
    while (this.#refs.length <= font)
      this.#refs.push(this.#pdf.context.nextRef());
    return this.#refs[font] as PDFRef;
  }
  settle(): void {
    const { context } = this.#pdf;
    const all = [...this.#codes.keys()];
    for (const [i, ref] of this.#refs.entries()) {
      const letters = all.slice(i * this.#each, (i + 1) * this.#each);
      const digits = this.#way === "type3" ? 2 : 4;
      const maps: string[] = [];
      for (let n = 0; n < letters.length; n += 100) {
        const part = letters.slice(n, n + 100);
        const lines = part.map(
          (x, k) => `<${hex(n + k + 1, digits)}> <${utf16(x)}>`,
        );
        maps.push(`${part.length} beginbfchar`, ...lines, "endbfchar");
      }
      const map = [
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
        `1 begincodespacerange <${"0".repeat(digits)}> <${"f".repeat(digits)}> endcodespacerange`,
        ...maps,
        "endcmap CMapName currentdict /CMap defineresource pop end end",
      ].join("\n");
      const toUnicode = context.register(context.flateStream(map));
      if (this.#way === "type3") {
        const nothing = context.register(context.stream(`${WIDTH} 0 d0`));
        const names = letters.map((_, k) => `g${k + 1}`);
        context.assign(
          ref,
          context.obj({
            ...{
              Type: "Font",
              Subtype: "Type3",
              FontBBox: [0, -200, WIDTH, 800],
            },
            FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
            CharProcs: Object.fromEntries(names.map((n) => [n, nothing])),
            Encoding: {
              Type: "Encoding",
              Differences: [1, ...names.map((n) => this.#l.PDFName.of(n))],
            },
            ...{
              FirstChar: 1,
              LastChar: letters.length,
              Widths: letters.map(() => WIDTH),
            },
            ...{ ToUnicode: toUnicode, Resources: {} },
          }),
        );
        continue;
      }
      const descriptor = context.register(
        context.obj({
          ...{
            Type: "FontDescriptor",
            FontName: "XinuWords",
            Flags: 4,
            FontBBox: [0, -200, WIDTH, 800],
          },
          ...{
            ItalicAngle: 0,
            Ascent: 800,
            Descent: -200,
            CapHeight: 700,
            StemV: 80,
          },
        }),
      );
      const below = context.register(
        context.obj({
          ...{
            Type: "Font",
            Subtype: "CIDFontType2",
            BaseFont: "XinuWords",
            DW: WIDTH,
          },
          CIDSystemInfo: {
            Registry: this.#l.PDFString.of("Adobe"),
            Ordering: this.#l.PDFString.of("Identity"),
            Supplement: 0,
          },
          ...{ FontDescriptor: descriptor, CIDToGIDMap: "Identity" },
        }),
      );
      context.assign(
        ref,
        context.obj({
          ...{
            Type: "Font",
            Subtype: "Type0",
            BaseFont: "XinuWords",
            Encoding: "Identity-H",
          },
          ...{ DescendantFonts: [below], ToUnicode: toUnicode },
        }),
      );
    }
  }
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

/** Puts recognised lines behind the pictures of a scan. All that was in the file stays, byte for byte. */
export async function withWords(
  l: Library,
  bytes: Buffer,
  pages: ReadonlyMap<number, readonly Line[]>,
  way: Way,
): Promise<Buffer> {
  const pdf = await l.PDFDocument.load(bytes, {
    updateMetadata: false,
    forIncrementalUpdate: true,
  });
  const snapshot = pdf.takeSnapshot();
  const letters = new Letters(l, pdf, way);
  const n = (x: number): string => String(Math.round(x * 1000) / 1000);
  for (const [i, lines] of pages) {
    const page = pdf.getPage(i);
    snapshot.markObjForSave(page.node);
    const fonts = new Map<number, string>();
    const steps = ["q", "BT", "3 Tr"];
    for (const { text, corners } of lines) {
      const [upper, , right, left] = corners.map((c) => placed(page, c)) as [
        number,
        number,
      ][];
      if (
        upper === undefined ||
        right === undefined ||
        left === undefined ||
        text === ""
      )
        continue;
      const [dx, dy] = [right[0] - left[0], right[1] - left[1]];
      const long = Math.hypot(dx, dy);
      const high = Math.hypot(upper[0] - left[0], upper[1] - left[1]);
      if (long < 0.1 || high < 0.1) continue;
      const all = [...text];
      const wide = (100 * long) / ((all.length * WIDTH * high) / 1000);
      const [c, s] = [dx / long, dy / long];
      const up = 0.2 * high;
      steps.push(
        `${n(wide)} Tz`,
        `${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(left[0] - s * up)} ${n(left[1] + c * up)} Tm`,
      );
      let [open, run] = [-1, ""];
      const close = (): void => {
        if (run !== "") steps.push(`<${run}> Tj`);
        run = "";
      };
      for (const { font, code } of all.map((x) => letters.codeOf(x))) {
        if (font !== open) {
          close();
          const name =
            fonts.get(font) ??
            page.node
              .newFontDictionary(`Words${font}`, letters.ref(font))
              .toString();
          fonts.set(font, name);
          steps.push(`${name} ${n(high)} Tf`);
          open = font;
        }
        run += letters.written(code);
      }
      close();
    }
    steps.push("ET", "Q");
    page.node.addContentStream(
      pdf.context.register(pdf.context.flateStream(steps.join("\n"))),
    );
    // Resources that stand in objects of their own have changed as well.
    const resources: PDFDict | undefined = page.node.Resources();
    for (const o of [resources, resources?.lookup(l.PDFName.of("Font"))])
      if (o !== undefined) snapshot.markObjForSave(o);
  }
  letters.settle();
  const added = Buffer.from(
    await pdf.saveIncremental(snapshot, { useObjectStreams: false }),
  );
  return added.subarray(0, 5).toString("latin1") === "%PDF-"
    ? added
    : Buffer.concat([bytes, added]);
}
