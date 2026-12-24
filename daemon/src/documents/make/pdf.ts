import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { PDFDocument, PDFFont, PDFPage } from '@cantoo/pdf-lib';
import { wrong } from '../limits.ts';
import { type Block, type Piece, blocksOf, textOf, textsOf } from './markdown.ts';
import { checkLetters, hasTitle, shares } from './word.ts';

/** The fonts that go into a PDF, out of the package that reads them. In the app the folder lies beside the program. */
export const FONTS = {
  regular: 'LiberationSans-Regular.ttf',
  bold: 'LiberationSans-Bold.ttf',
  italic: 'LiberationSans-Italic.ttf',
  both: 'LiberationSans-BoldItalic.ttf',
} as const;
type Face = keyof typeof FONTS;
export function fontFile(face: Face): Buffer {
  const beside = join(import.meta.dirname, 'fonts');
  const folder = existsSync(beside)
    ? beside
    : join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts');
  return readFileSync(join(folder, FONTS[face]));
}

type Reader = Parameters<PDFDocument['registerFontkit']>[0];
type Font = Extract<Awaited<ReturnType<Reader['create']>>, { createSubset: unknown }>;
/** Gives a PDF the way to read fonts. */
export async function readsFonts(pdf: PDFDocument): Promise<void> {
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  pdf.registerFontkit({
    create(bytes, name) {
      const font = fontkit.create(bytes, name) as unknown as Font;
      const subsetOf = font.createSubset.bind(font);
      // What this reader calls `encode` is an inner step, and the writer would take it for the whole.
      font.createSubset = () => {
        const all = subsetOf();
        const { cff } = all as { cff?: boolean };
        return {
          ...(cff === undefined ? {} : { cff }),
          includeGlyph: (glyph: never) => all.includeGlyph(glyph),
          encodeStream: () => all.encodeStream?.(),
        } as unknown as ReturnType<Font['createSubset']>;
      };
      return font;
    },
  });
}

/** A4 in points. */
const PAGE = { width: 595.28, height: 841.89, edge: 68 };
const INSIDE = PAGE.width - 2 * PAGE.edge;
const [INK, ACCENT, SOFT, LINE, FILL] = [
  [0.122, 0.161, 0.2],
  [0.141, 0.231, 0.325],
  [0.322, 0.376, 0.427],
  [0.737, 0.8, 0.863],
  [0.91, 0.929, 0.953],
] as const;
type Tone = readonly [number, number, number];
const HEADINGS = [
  { size: 23, before: 0, after: 14 },
  { size: 16, before: 20, after: 7 },
  { size: 13, before: 15, after: 5 },
  { size: 11.5, before: 12, after: 4 },
] as const;

interface Word {
  text: string;
  face: Face;
  width: number;
  /** A blank stands before it. */
  apart: boolean;
}
const faceOf = (p: Piece): Face =>
  p.bold === true ? (p.italic === true ? 'both' : 'bold') : p.italic === true ? 'italic' : 'regular';

/** A PDF of headings, texts, lists and tables, with the letters inside the file (L45, rule 24). */
export async function makePdf(markdown: string): Promise<Buffer> {
  checkLetters(markdown);
  const blocks = blocksOf(markdown);
  if (blocks.length === 0) throw wrong('there is no text to write');
  const { PDFDocument, rgb } = await import('@cantoo/pdf-lib');
  const pdf = await PDFDocument.create({ updateMetadata: false });
  await readsFonts(pdf);
  const fonts = {} as Record<Face, PDFFont>;
  for (const face of Object.keys(FONTS) as Face[])
    fonts[face] = await pdf.embedFont(fontFile(face), { subset: true });
  const known = new Set(fonts.regular.getCharacterSet());
  const lacks = [...new Set(textsOf(blocks).join(''))].filter(
    (c) => !known.has(c.codePointAt(0) ?? 0) && !/\s/.test(c),
  );
  if (lacks.length > 0)
    throw wrong(
      `the letters of a PDF made here have no sign for ${lacks.slice(0, 10).join(' ')}. Write the text without them, or make a .docx, where the app brings its own letters`,
    );

  const tone = ([r, g, b]: Tone): ReturnType<typeof rgb> => rgb(r, g, b);
  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.edge;
  const bottom = PAGE.edge;
  const turn = (): void => {
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.edge;
  };
  const isFresh = (): boolean => y === PAGE.height - PAGE.edge;

  /** The words of a text in lines of a width. A word that is wider than a line is cut. */
  const linesOf = (pieces: readonly Piece[], size: number, width: number): Word[][] => {
    const lines: Word[][] = [[]];
    let used = 0;
    let apart = false;
    const put = (text: string, face: Face): void => {
      const w = fonts[face].widthOfTextAtSize(text, size);
      const blank = apart && used > 0 ? fonts[face].widthOfTextAtSize(' ', size) : 0;
      if (w > width && text.length > 1) {
        let n = text.length - 1;
        while (
          n > 1 &&
          fonts[face].widthOfTextAtSize(text.slice(0, n), size) > width - (used > 0 ? used + blank : 0)
        )
          n--;
        if (n > 1 || used === 0) {
          put(text.slice(0, n), face);
          apart = false;
          lines.push([]);
          used = 0;
          return put(text.slice(n), face);
        }
      }
      // Pieces of one word stay together where the line begins with it.
      if (used + blank + w > width + 0.01 && used > 0) {
        lines.push([]);
        used = 0;
      }
      const isApart = used > 0 && apart;
      lines.at(-1)?.push({ text, face, width: w, apart: isApart });
      used += w + (isApart ? blank : 0);
      apart = false;
    };
    for (const p of pieces)
      for (const part of p.text.split(/(\s+)/)) {
        if (part === '') continue;
        if (!/^\s+$/.test(part)) put(part, faceOf(p));
        else if (part.includes('\n')) {
          for (let n = part.split('\n').length - 1; n > 0; n--) lines.push([]);
          [used, apart] = [0, false];
        } else apart = true;
      }
    return lines;
  };
  const widthOf = (line: readonly Word[], size: number): number =>
    line.reduce((n, w) => n + w.width + (w.apart ? fonts[w.face].widthOfTextAtSize(' ', size) : 0), 0);
  /** Neighbours of one face are drawn as one text, so that they are copied out as one. */
  const draw = (line: readonly Word[], x: number, at: number, size: number, color: Tone): void => {
    let left = x;
    for (let i = 0; i < line.length;) {
      const { face, apart } = line[i] as Word;
      if (apart) left += fonts[face].widthOfTextAtSize(' ', size);
      let text = line[i]?.text ?? '';
      while (line[++i]?.face === face) text += `${line[i]?.apart === true ? ' ' : ''}${line[i]?.text ?? ''}`;
      page.drawText(text, { x: left, y: at, size, font: fonts[face], color: tone(color) });
      left += fonts[face].widthOfTextAtSize(text, size);
    }
  };
  const flow = (
    pieces: readonly Piece[],
    o: {
      size?: number;
      left?: number;
      color?: Tone;
      after?: number;
      leading?: number;
      mark?: string;
      bar?: boolean;
    },
  ): void => {
    const { size = 10.5, left = 0, color = INK, after = 7, leading = 1.42 } = o;
    const height = size * leading;
    const lines = linesOf(pieces, size, INSIDE - left);
    lines.forEach((line, i) => {
      // One line alone at the foot of a page, with the rest on the next, reads badly.
      const needs = i === 0 && lines.length > 1 ? 2 * height : height;
      if (y - needs < bottom) turn();
      y -= height;
      const at = y + (height - size) / 2 + size * 0.18;
      if (i === 0 && o.mark !== undefined)
        page.drawText(o.mark, {
          x: PAGE.edge + left - 14,
          y: at,
          size,
          font: fonts.regular,
          color: tone(SOFT),
        });
      if (o.bar === true) page.drawRectangle({ x: PAGE.edge, y, width: 2.5, height, color: tone(LINE) });
      draw(line, PAGE.edge + left, at, size, color);
    });
    y -= after;
  };
  const table = (b: Extract<Block, { is: 'table' }>): void => {
    const size = b.header.length > 6 ? 8.5 : 9.5;
    const [height, pad] = [size * 1.35, 5];
    const widths = shares(
      [b.header, ...b.rows].map((r) => r.map(textOf)),
      INSIDE,
    );
    const row = (cells: readonly (readonly Piece[])[], isHeader: boolean): void => {
      const lines = cells.map((c, i) =>
        linesOf(
          isHeader ? c.map((p) => ({ ...p, bold: true as const })) : c,
          size,
          (widths[i] ?? 0) - 2 * pad,
        ),
      );
      const most = Math.max(1, ...lines.map((l) => l.length));
      const needs = most * height + 2 * pad;
      if (needs > PAGE.height - 2 * PAGE.edge - 40)
        throw wrong('one row of a table is longer than a page. Write its text below the table');
      if (y - needs - (isHeader ? 2 * height : 0) < bottom) {
        turn();
        if (!isHeader) row(b.header, true);
      }
      y -= needs;
      if (isHeader) page.drawRectangle({ x: PAGE.edge, y, width: INSIDE, height: needs, color: tone(FILL) });
      page.drawLine({
        ...{ start: { x: PAGE.edge, y }, end: { x: PAGE.edge + INSIDE, y } },
        ...{ thickness: isHeader ? 1 : 0.5, color: tone(isHeader ? SOFT : LINE) },
      });
      let left = PAGE.edge;
      lines.forEach((cell, i) => {
        const width = widths[i] ?? 0;
        cell.forEach((line, n) => {
          const x = b.right[i] === true ? left + width - pad - widthOf(line, size) : left + pad;
          draw(line, x, y + needs - pad - (n + 1) * height + size * 0.3, size, INK);
        });
        left += width;
      });
    };
    row(b.header, true);
    for (const r of b.rows) row(r, false);
    y -= 14;
  };

  const isTitled = hasTitle(blocks);
  blocks.forEach((b, i) => {
    switch (b.is) {
      case 'heading': {
        const look = HEADINGS[Math.min(3, isTitled ? b.level - 1 : b.level)] ?? HEADINGS[3];
        if (!isFresh()) y -= look.before;
        // With at least two lines of what follows it.
        if (y - look.size * 1.3 - 34 < bottom) turn();
        flow(
          b.pieces.map((p) => ({ ...p, bold: true })),
          { ...look, color: ACCENT, leading: 1.25 },
        );
        return;
      }
      case 'paragraph':
        return flow(b.pieces, {});
      case 'item': {
        const next = blocks[i + 1];
        const goesOn = next?.is === 'item' && (next.number === null) === (b.number === null);
        return flow(b.pieces, {
          left: 18 + 16 * b.level,
          mark: b.number === null ? (b.level % 2 === 0 ? '•' : '–') : `${b.number}.`,
          after: goesOn || (next?.is === 'item' && next.level !== b.level) ? 2.5 : 8,
        });
      }
      case 'quote':
        return flow(b.pieces, { left: 14, color: SOFT, bar: true });
      case 'code':
        for (const line of b.lines)
          flow([{ text: line.replaceAll(' ', '\u00a0') }], { size: 9, left: 8, after: 0, bar: true });
        y -= 8;
        return;
      case 'table':
        return table(b);
      case 'rule':
        y -= 6;
        page.drawLine({
          ...{ start: { x: PAGE.edge, y }, end: { x: PAGE.edge + INSIDE, y } },
          ...{ thickness: 0.7, color: tone(LINE) },
        });
        y -= 10;
        return;
      case 'page':
        return turn();
    }
  });
  const pages = pdf.getPages();
  if (pages.length > 1)
    pages.forEach((p, i) => {
      const text = `${i + 1} / ${pages.length}`;
      const x = (PAGE.width - fonts.regular.widthOfTextAtSize(text, 8.5)) / 2;
      p.drawText(text, { x, y: 34, size: 8.5, font: fonts.regular, color: tone(SOFT) });
    });
  const [first] = blocks;
  if (isTitled && first?.is === 'heading') pdf.setTitle(textOf(first.pieces));
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
