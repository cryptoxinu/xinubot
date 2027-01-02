import type { PDFDocument, PDFFont, PDFPage } from '@cantoo/pdf-lib';
import { wrong } from '../limits.ts';
import { FACES, type Face, fontFile } from './fonts.ts';
import { checkLetters, drawnAlone, hasFromRight } from './letters.ts';
import { type Block, type Piece, blocksOf, textOf, textsOf } from './markdown.ts';
import { hasTitle, shares } from './word.ts';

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

/** What stands without a blank inside, in one or more faces: a line never ends within it unless it is too long. */
type Unit = { text: string; face: Face }[];
interface Word {
  text: string;
  face: Face;
  width: number;
  /** A blank stands before it. */
  apart: boolean;
}
const faceOf = (p: Piece): Face =>
  p.bold === true ? (p.italic === true ? 'both' : 'bold') : p.italic === true ? 'italic' : 'regular';

/** A blank at which no line ends: between a figure and its unit, and in code, where the blanks count. */
const HARD = '\u00a0';
const BLANKS = /([^\S\u00a0]+)/;
/** On the page it is a common one, so that code that is copied out runs. */
const asDrawn = (text: string): string => text.replaceAll(HARD, ' ');

/** Null for the end of a line that the text states. */
function unitsOf(pieces: readonly Piece[]): (Unit | null)[] {
  const units: (Unit | null)[] = [];
  let isOpen = false;
  for (const p of pieces)
    for (const text of p.text.split(BLANKS)) {
      if (text === '') continue;
      if (/^\s+$/.test(text) && !text.includes(HARD)) {
        isOpen = false;
        for (let n = text.split('\n').length - 1; n > 0; n--) units.push(null);
        continue;
      }
      const last = units.at(-1);
      if (isOpen && last != null) last.push({ text, face: faceOf(p) });
      else units.push([{ text, face: faceOf(p) }]);
      isOpen = true;
    }
  return units;
}

/** The most of a page that a picture takes: one that stands where it fits, and one with a width of its own. */
const TALLEST = [0.45, 0.85] as const;
/**
 * A PDF of headings, texts, lists, tables and pictures, with the letters inside the file (L45, rule 24). `pictures`: each a
 * JPEG, upright and without what the camera wrote into it.
 */
export async function makePdf(markdown: string, pictures: readonly Uint8Array[] = []): Promise<Buffer> {
  checkLetters(markdown);
  if (hasFromRight(markdown))
    throw wrong(
      'a text that runs from right to left, as Hebrew and Arabic do, is not written into a PDF here. It can be made as a Word file (.docx), where it stands as it should',
    );
  const blocks = blocksOf(drawnAlone(markdown));
  if (blocks.length === 0) throw wrong('there is no text to write');
  const { PDFDocument, rgb } = await import('@cantoo/pdf-lib');
  const pdf = await PDFDocument.create({ updateMetadata: false });
  await readsFonts(pdf);
  const fonts = {} as Record<Face, PDFFont>;
  for (const face of FACES) fonts[face] = await pdf.embedFont(fontFile(face), { subset: true });
  const known = new Set(fonts.regular.getCharacterSet());
  const lacks = [...new Set(textsOf(blocks).join(''))].filter(
    (c) => !known.has(c.codePointAt(0) ?? 0) && !/\s/.test(c),
  );
  if (lacks.length > 0)
    throw wrong(
      `the letters of a PDF made here have no sign for ${lacks.slice(0, 10).join(' ')}. Write the text without them, or make a .docx, where the app brings its own letters`,
    );

  const drawn = await Promise.all(pictures.map((p) => pdf.embedJpg(p)));
  const sizeOf = ({ n, width }: Extract<Block, { is: 'picture' }>) => {
    const image = drawn[n - 1];
    if (image === undefined) throw wrong(`there is no picture ${n} for this text`);
    const most = (PAGE.height - 2 * PAGE.edge) * (width === 0 ? TALLEST[0] : TALLEST[1]);
    const wide = INSIDE * (width === 0 ? 1 : Math.min(width, 100) / 100);
    const by = Math.min(wide / image.width, most / image.height);
    return { image, width: image.width * by, height: image.height * by };
  };

  const tone = ([r, g, b]: Tone): ReturnType<typeof rgb> => rgb(r, g, b);
  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.edge;
  const bottom = PAGE.edge;
  const turn = (): void => {
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.edge;
  };
  const isFresh = (): boolean => y === PAGE.height - PAGE.edge;

  /** The words of a text in lines of a width. One that is wider than a line is cut, behind a sign of an address if it can. */
  const linesOf = (pieces: readonly Piece[], size: number, width: number): Word[][] => {
    const wide = (text: string, face: Face): number => fonts[face].widthOfTextAtSize(asDrawn(text), size);
    const lines: Word[][] = [[]];
    let used = 0;
    const turnLine = (): void => {
      lines.push([]);
      used = 0;
    };
    const put = (text: string, face: Face, apart: boolean): void => {
      const own = wide(text, face);
      const blank = apart && used > 0 ? wide(' ', face) : 0;
      lines.at(-1)?.push({ text: asDrawn(text), face, width: own, apart: blank > 0 });
      used += blank + own;
    };
    /** Puts as much of it into this line as fits, and gives the rest. */
    const cut = (text: string, face: Face, apart: boolean): string => {
      const room = width - used - (apart && used > 0 ? wide(' ', face) : 0);
      const signs = [...text];
      let n = signs.length;
      while (n > 0 && wide(signs.slice(0, n).join(''), face) > room) n--;
      if (n === signs.length) {
        put(text, face, apart);
        return '';
      }
      const nice = signs.slice(0, n).findLastIndex((c) => `/?&=-_.,#${HARD}`.includes(c)) + 1;
      if (nice > n / 2) n = nice;
      if (n === 0 && used === 0) n = 1;
      if (n > 0) put(signs.slice(0, n).join(''), face, apart);
      return signs.slice(n).join('');
    };
    for (const unit of unitsOf(pieces)) {
      if (unit === null) {
        turnLine();
        continue;
      }
      const own = unit.reduce((n, p) => n + wide(p.text, p.face), 0);
      const blank = used > 0 ? wide(' ', unit[0]?.face ?? 'regular') : 0;
      const isTooLong = own > width;
      // A long one begins in the line where it stands only when a good part of it fits there.
      if (used > 0 && used + blank + own > width + 0.01 && (!isTooLong || used > width / 2)) turnLine();
      unit.forEach(({ text, face }, i) => {
        if (!isTooLong) return put(text, face, i === 0);
        for (let rest = cut(text, face, i === 0); rest !== ''; rest = cut(rest, face, false)) turnLine();
      });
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
    const most = PAGE.height - 2 * PAGE.edge;
    let ofHeader = 0;
    const row = (cells: readonly (readonly Piece[])[], isHeader: boolean): void => {
      const lines = cells.map((c, i) =>
        linesOf(
          isHeader ? c.map((p) => ({ ...p, bold: true as const })) : c,
          size,
          (widths[i] ?? 0) - 2 * pad,
        ),
      );
      const needs = Math.max(1, ...lines.map((l) => l.length)) * height + 2 * pad;
      if (needs > most - 40)
        throw wrong('one row of a table is longer than a page. Write its text below the table');
      if (y - needs - (isHeader ? 2 * height : 0) < bottom) {
        turn();
        // Above a row that needs the page for itself the names are not said again.
        if (!isHeader && ofHeader + needs <= most) row(b.header, true);
      }
      if (isHeader) ofHeader = needs;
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
        // With at least two lines of what follows it, or the whole of a picture.
        const next = blocks[i + 1];
        const follows = next?.is === 'picture' ? sizeOf(next).height + look.after : 34;
        if (y - look.size * 1.3 - follows < bottom && !isFresh()) turn();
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
          flow([{ text: line.replaceAll(' ', HARD) }], { size: 9, left: 8, after: 0, bar: true });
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
      case 'picture': {
        const { image, width, height } = sizeOf(b);
        if (y - height < bottom && !isFresh()) turn();
        y -= height;
        page.drawImage(image, { x: (PAGE.width - width) / 2, y, width, height });
        y -= 14;
        return;
      }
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
