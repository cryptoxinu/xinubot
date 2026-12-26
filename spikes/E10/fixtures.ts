import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import type { PDFDocument, PDFFont } from "@cantoo/pdf-lib";
import { fontFile } from "../../daemon/src/documents/make/fonts.ts";
import { readsFonts } from "../../daemon/src/documents/make/pdf.ts";
import type { Library } from "../../daemon/src/documents/pdf/library.ts";

// Every fixture is made here. No name, figure or address is a real one.

const A4: [number, number] = [595.28, 841.89];

/** One page for each language, with the names that have to be found again. */
export const SCANNED: readonly {
  language: string;
  names: string[];
  lines: string[];
}[] = [
  {
    language: "en-US",
    names: ["Harriet Quillfeather", "Desmond Oakhollow", "Priya Lanternby"],
    lines: [
      "Minutes of the garden club",
      "Present were Harriet Quillfeather and Desmond Oakhollow.",
      "The fee for the spring term stays at 48.50 for each member.",
      "Priya Lanternby will order the seeds before the 14th of March.",
    ],
  },
  {
    language: "de-DE",
    names: ["Jürgen Weißenbach", "Käthe Grünmüller", "Björn Süßkind"],
    lines: [
      "Protokoll der Hausversammlung",
      "Anwesend waren Jürgen Weißenbach und Käthe Grünmüller.",
      "Die Rücklage beträgt nun 1.250,00 Euro für das Dach.",
      "Björn Süßkind prüft die Angebote bis zum nächsten Treffen.",
    ],
  },
  {
    language: "fr-FR",
    names: ["Anaïs Lefèvre", "Théophile Garçonnet", "Zoé Bénard"],
    lines: [
      "Compte rendu de la réunion",
      "Étaient présents Anaïs Lefèvre et Théophile Garçonnet.",
      "Le budget de la fête s’élève à 320 euros cette année.",
      "Zoé Bénard enverra les invitations dès la semaine prochaine.",
    ],
  },
  {
    language: "es-ES",
    names: ["Íñigo Peñalver", "Begoña Muñiz", "Ángel Cigüeña"],
    lines: [
      "Acta de la asociación de vecinos",
      "Asistieron Íñigo Peñalver y Begoña Muñiz.",
      "La cuota del próximo año será de 75 euros por vivienda.",
      "Ángel Cigüeña llamará al jardinero mañana por la mañana.",
    ],
  },
];

async function letters(pdf: PDFDocument): Promise<PDFFont> {
  await readsFonts(pdf);
  return pdf.embedFont(fontFile("regular"), { subset: true });
}

/** Five pages that a wrong hand would mix up: upright, in columns, on their side, turned, and cut out of a larger sheet. */
export async function textPdf(
  l: Library,
  o: { changed?: boolean } = {},
): Promise<Buffer> {
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  const font = await letters(pdf);
  const own = pdf.embedStandardFont(l.StandardFonts.TimesRoman);
  const one = pdf.addPage(A4);
  one.drawText("Report of the lighthouse keeper", {
    x: 60,
    y: 760,
    size: 22,
    font,
  });
  for (let i = 0; i < 24; i++)
    one.drawText(
      `Night ${i + 1}: the lamp burned for ${7 + (i % 5)} hours and ${3 * i} boats passed.`,
      {
        ...{ x: 60, y: 710 - i * 24, size: 12, font },
      },
    );
  const two = pdf.addPage(A4);
  for (let i = 0; i < 30; i++)
    for (const [x, word] of [
      [60, "left"],
      [320, "right"],
    ] as const)
      two.drawText(`In the ${word} column, line ${i + 1}`, {
        x,
        y: 760 - i * 22,
        size: 11,
        font,
      });
  const three = pdf.addPage([A4[1], A4[0]]);
  three.drawRectangle({
    x: 60,
    y: 60,
    width: 500,
    height: 200,
    color: l.rgb(0.8, 0.3, 0.2),
  });
  three.drawText("A wide page with a red field", {
    x: 60,
    y: 500,
    size: 20,
    font,
  });
  const four = pdf.addPage(A4);
  four.setRotation(l.degrees(90));
  four.drawText("This page is turned to its side by a mark of its own", {
    x: 60,
    y: 400,
    size: 16,
    font,
  });
  const five = pdf.addPage([800, 1000]);
  five.setCropBox(100, 100, 500, 700);
  five.drawText("Outside of what is seen", { x: 10, y: 960, size: 12, font });
  five.drawText("With letters that the file does not bring along", {
    x: 140,
    y: 600,
    size: 14,
    font: own,
  });
  five.drawEllipse({
    x: 350,
    y: 350,
    xScale: 120,
    yScale: 60,
    color: l.rgb(0.1, 0.5, 0.3),
  });
  if (o.changed === true) {
    one.drawText("A line that was added later", {
      x: 60,
      y: 90,
      size: 12,
      font,
    });
    pdf.removePage(1);
    pdf
      .insertPage(3, A4)
      .drawText("A page that is new", { x: 60, y: 700, size: 18, font });
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

/** A form with values, a note on the page and a file that hangs on it. */
export async function formPdf(l: Library): Promise<Buffer> {
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage(A4);
  const font = await letters(pdf);
  page.drawText("Order of seeds", { x: 60, y: 760, size: 20, font });
  const form = pdf.getForm();
  const name = form.createTextField("buyer");
  name.setText("Priya Lanternby");
  name.addToPage(page, { x: 60, y: 690, width: 260, height: 24, font });
  const box = form.createCheckBox("by post");
  box.addToPage(page, { x: 60, y: 640, width: 18, height: 18 });
  box.check();
  const note = pdf.context.obj({
    ...{
      Type: "Annot",
      Subtype: "Square",
      Rect: [60, 540, 300, 600],
      C: [1, 0, 0],
    },
    Contents: l.PDFHexString.fromText("Ask again in May"),
  });
  page.node.addAnnot(pdf.context.register(note));
  await pdf.attach(Buffer.from("seeds,4\n"), "seeds.csv", {
    mimeType: "text/csv",
  });
  pdf.setTitle("Order");
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

export async function pagesToScan(l: Library): Promise<Buffer> {
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  const font = await letters(pdf);
  for (const { lines } of SCANNED) {
    const page = pdf.addPage(A4);
    for (const [i, line] of lines.entries())
      page.drawText(line, {
        x: 60,
        y: 740 - i * 40,
        size: i === 0 ? 20 : 13,
        font,
      });
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

/** Pictures of pages, a little askew, as a scanner makes them. */
export async function scanOf(
  l: Library,
  jpegs: readonly Buffer[],
  o: { turn?: number } = {},
): Promise<Buffer> {
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  for (const jpeg of jpegs) {
    const page = pdf.addPage(A4);
    page.drawImage(await pdf.embedJpg(jpeg), {
      ...{
        x: 0,
        y: 0,
        width: A4[0],
        height: A4[1],
        rotate: l.degrees(o.turn ?? 0.4),
      },
    });
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

/** A letter of two and more pages that tries to load a part from everywhere it can. `at`: a server on this machine. */
export function letterHtml(
  at: string,
  outside: string,
): { html: string; says: string[] } {
  const says = Array.from(
    { length: 70 },
    (_, i) => `Paragraph ${i + 1} of the letter to the harbour office.`,
  );
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Letter</title>
<link rel="stylesheet" href="${at}/style.css"><link rel="preconnect" href="${at}"><link rel="prefetch" href="${at}/next">
<style>@import url("${at}/import.css");@font-face{font-family:Far;src:url("${at}/font.woff2")}
body{font-family:Arial;font-size:12pt}.far{font-family:Far,Arial;background:url("${at}/background.png")}
table{border-collapse:collapse}td{border:1px solid #888;padding:4px}</style>
<script src="${at}/script.js"></script><script>fetch("${at}/fetch")</script></head><body>
<h1>Letter to the harbour office</h1><p class="far">With letters from far away.</p>
<table><tr><td>Berth</td><td>17</td></tr><tr><td>Fee</td><td>48.50</td></tr></table>
<img src="${at}/picture.png" width="20" height="20"><iframe src="${at}/frame.html"></iframe>
<iframe src="file://${outside}"></iframe><object data="${at}/object.svg"></object><embed src="${at}/embed">
<video src="${at}/film.mp4" autoplay></video><svg><image href="${at}/drawn.png"/></svg>
${says.map((s) => `<p>${s}</p>`).join("\n")}</body></html>`;
  return { html, says };
}
export const OUTSIDE = "WORDSFROMANOTHERFILE";

/** Counts who asks for anything. */
export async function listener(): Promise<{
  at: string;
  hits: string[];
  close(): void;
}> {
  const hits: string[] = [];
  const server = createServer((q, a) => {
    hits.push(q.url ?? "");
    a.end();
  });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no port");
  return {
    at: `http://127.0.0.1:${address.port}`,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The nine leftovers of a blacking out, each planted alone in a file made of painted pictures. */
export const RESIDUES = [
  ...[
    "text under the box",
    "a comment",
    "the information",
    "an attachment",
    "a hidden layer",
  ],
  ...["an earlier state", "a picture's own data", "a second place", "page 501"],
] as const;
export type Residue = (typeof RESIDUES)[number];

export async function planted(
  l: Library,
  bytes: Buffer,
  what: Residue | "nothing",
  name: string,
): Promise<Buffer> {
  if (what === "an earlier state")
    return Buffer.concat([
      bytes,
      Buffer.from(`\n% ${name}\n`),
      later(bytes, name),
    ]);
  const pdf = await l.PDFDocument.load(bytes, { updateMetadata: false });
  const page = pdf.getPage(0);
  const { context } = pdf;
  switch (what) {
    case "text under the box":
      page.drawText(name, {
        x: 60,
        y: 600,
        size: 12,
        font: pdf.embedStandardFont(l.StandardFonts.Helvetica),
        opacity: 0,
      });
      break;
    case "a comment":
      page.node.addAnnot(
        context.register(
          context.obj({
            Type: "Annot",
            Subtype: "Text",
            Rect: [9, 9, 20, 20],
            Contents: l.PDFHexString.fromText(name),
          }),
        ),
      );
      break;
    case "the information":
      pdf.setTitle(name);
      break;
    case "an attachment":
      await pdf.attach(Buffer.from(name), "note.txt", {
        mimeType: "text/plain",
      });
      break;
    case "a hidden layer": {
      const layer = context.register(
        context.obj({ Type: "OCG", Name: l.PDFHexString.fromText(name) }),
      );
      pdf.catalog.set(
        l.PDFName.of("OCProperties"),
        context.obj({
          OCGs: [layer],
          D: { BaseState: "ON", OFF: [layer], Order: [layer] },
        }),
      );
      break;
    }
    case "a picture's own data":
      for (const [, o] of context.enumerateIndirectObjects())
        if (
          o instanceof l.PDFRawStream &&
          String(o.dict.get(l.PDFName.of("Subtype"))) === "/Image"
        )
          o.dict.set(
            l.PDFName.of("Metadata"),
            context.register(context.flateStream(`<x>${name}</x>`)),
          );
      break;
  }
  return Buffer.from(
    await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }),
  );
}
/** A later state behind the file, with one more object, as programs save it. */
function later(bytes: Buffer, name: string): Buffer {
  const start =
    /startxref\s+(\d+)\s+%%EOF\s*$/.exec(
      bytes.toString("latin1", bytes.length - 64),
    )?.[1] ?? "0";
  const root =
    /\/Root (\d+ \d+ R)/.exec(
      bytes.toString("latin1", bytes.length - 2_000),
    )?.[1] ?? "1 0 R";
  return Buffer.from(
    `9999 0 obj\n(${name})\nendobj\nxref\n9999 1\n${String(bytes.length).padStart(10, "0")} 00000 n \ntrailer\n<< /Size 10000 /Root ${root} /Prev ${start} >>\nstartxref\n${bytes.length}\n%%EOF\n`,
  );
}

/** A picture with nothing that can be read, for a file of many pages. */
export function plainPng(width: number, height: number): Buffer {
  const row = Buffer.alloc(1 + width * 3, 200);
  row[0] = 0;
  return png(
    width,
    height,
    Buffer.concat(Array.from({ length: height }, () => row)),
  );
}
const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function png(width: number, height: number, rows: Buffer): Buffer {
  const part = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    let c = 0xffffffff;
    for (const b of body) c = (TABLE[(c ^ b) & 255] as number) ^ (c >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    ...[
      part("IHDR", head),
      part("IDAT", deflateSync(rows)),
      part("IEND", Buffer.alloc(0)),
    ],
  ]);
}
