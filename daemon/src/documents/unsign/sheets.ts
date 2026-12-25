import {
  isBareCaption,
  isInSpanish,
  isLabel,
  isPlaceToSign,
  isSignedAs,
  whoIn,
} from '../pdf/owners-fields.ts';
import { type Parts, attribute, plain, utf8 } from '../patch/zip.ts';
import { parseRef } from '../refs.ts';
import type { Signed } from '../signed.ts';
import type { Found } from './office.ts';
import { drawingsIn } from './pictures.ts';
import { type Asked, askedIn, dayAt, drawnAt, typedAt } from './places.ts';

interface Cell {
  row: number;
  column: number;
  ref: string;
  text: string;
  hasFormula: boolean;
  /** Its place in the list of texts that all sheets share. */
  shared?: number;
}
const CELL = /<(?:[\w.-]+:)?c\s([^>]*?)(?:\/>|>([^]*?)<\/(?:[\w.-]+:)?c>)/g;
const ITEMS = /<(?:[\w.-]+:)?si(?:\s[^>]*)?(?:\/>|>([^]*?)<\/(?:[\w.-]+:)?si>)/g;
const TEXTS = /<(?:[\w.-]+:)?t(?:\s[^>]*)?>([^<]*)</g;
const PHONETIC = /<(?:[\w.-]+:)?rPh[\s>][^]*?<\/(?:[\w.-]+:)?rPh>/g;
const said = (xml: string): string =>
  plain(utf8([...xml.replaceAll(PHONETIC, '').matchAll(TEXTS)].map(([, t = '']) => t).join('')));
/** A longer text is no caption, no name and no day. */
const LONGEST = 140;
/** Cells between a caption and what belongs to it, to its right, and rows of a picture above its caption. */
const [RIGHT, ABOVE] = [4, 4];
/** A picture over more rows than that is no signature. */
const TALLEST = 15;
/** Rows between a signature and its day. */
const AROUND = 2;

/**
 * The signatures in the cells of a workbook and over them: a name typed behind a caption that asks for one, a picture or
 * a drawing by hand there, and the days beside them. A column of a table that is called `Signed by` holds data.
 */
export function signedCells(parts: Parts, main: string): Found {
  const found: Found = { standing: [], spans: new Map(), cells: [], texts: [], stuck: null };
  const links = parts.links(main).filter((l) => parts.names.includes(l.part));
  const strings = links.find((l) => l.type === 'sharedStrings');
  const shared =
    strings === undefined
      ? []
      : [
          ...parts
            .text(strings.part)
            .matchAll(/<(?:[\w.-]+:)?si(?:\s[^>]*)?(?:\/>|>([^]*?)<\/(?:[\w.-]+:)?si>)/g),
        ].map(([, xml = '']) => said(xml));
  const isSpanish = shared.slice(0, 2_000).some((s) => isInSpanish(s));
  const mayAsk = (text: string): boolean =>
    text.length <= LONGEST &&
    (isSignedAs(text) || askedIn(text).some((a) => isPlaceToSign(a.caption, isSpanish)));
  const asking = new Set(shared.flatMap((s, i) => (mayAsk(s) ? [i] : [])));
  const taken = new Set<number>();
  const sheets = [...parts.text(main).matchAll(/<(?:[\w.-]+:)?sheet\s([^>]*)>/g)].flatMap(([, a = '']) => {
    const id = attribute(a, '[\\w.-]+:id');
    const part = links.find((l) => l.id === id && l.type === 'worksheet')?.part;
    return part === undefined ? [] : [{ part, name: plain(utf8(attribute(a, 'name') ?? '')) }];
  });
  for (const { name, part } of sheets) {
    const over = parts
      .links(part)
      .filter((l) => l.type === 'drawing' && parts.names.includes(l.part))
      .flatMap(({ part }) => {
        const xml = parts.text(part);
        return drawingsIn(xml, 'twoCellAnchor|oneCellAnchor|absoluteAnchor').map((d): Over => ({
          ...d,
          part,
          isTaken: false,
          ...cornersIn(xml.slice(d.from, d.to)),
        }));
      });
    const xml = parts.text(part);
    const near = new Set<number>();
    const isNear = (row: number): void => {
      for (let n = row - AROUND; n <= row + AROUND; n++) near.add(n);
    };
    for (const d of over) if (d.isInk || d.isNamed) isNear(d.top);
    // Most sheets ask for nothing, and are not taken apart.
    if (asking.size > 0 || /\st\s*=\s*["'](?:inlineStr|str)["']/.test(xml))
      for (const c of cellsIn(xml, shared))
        if (!c.hasFormula && (c.shared === undefined ? mayAsk(c.text) : asking.has(c.shared))) isNear(c.row);
    const cells = near.size === 0 ? [] : [...cellsIn(xml, shared)].filter((c) => near.has(c.row));
    for (const i of search(name, cells, over, isSpanish, mayAsk, found)) taken.add(i);
  }
  // A text that no cell shows any more would still be in the file.
  if (taken.size > 0 && strings !== undefined) {
    for (const { part, name } of sheets)
      for (const c of cellsIn(parts.text(part), shared))
        if (c.shared !== undefined && !found.cells.some((x) => x.sheet === name && x.ref === c.ref))
          taken.delete(c.shared);
    let i = 0;
    const gone = [...parts.text(strings.part).matchAll(ITEMS)].flatMap((m) => {
      const [all, xml] = m;
      if (!taken.has(i++) || xml === undefined) return [];
      const from = m.index + all.indexOf('>') + 1;
      return [{ from, to: from + xml.length }];
    });
    if (gone.length > 0) found.spans.set(strings.part, gone);
  }
  return found;
}
/** The cells of a sheet that hold something, one after the other. */
function* cellsIn(xml: string, shared: readonly string[]): Generator<Cell> {
  for (const [, b = '', body = ''] of xml.matchAll(CELL)) {
    const ref = attribute(b, 'r') ?? '';
    const at = parseRef(ref);
    if (at === null || body === '') continue;
    const type = attribute(b, 't');
    const [, value = ''] = /<(?:[\w.-]+:)?v(?:\s[^>]*)?>([^<]*)</.exec(body) ?? [];
    const isShared = type === 's';
    const text = isShared
      ? (shared[Number(value)] ?? '')
      : type === 'inlineStr'
        ? said(body)
        : plain(utf8(value));
    if (text.trim() === '') continue;
    const hasFormula = /<(?:[\w.-]+:)?f[\s/>]/.test(body);
    yield { ...at, ref, text, hasFormula, ...(isShared ? { shared: Number(value) } : {}) };
  }
}

interface Corners {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
/** The cells that a picture lies over, counted from 1. One without an end lies over some rows and columns. */
function cornersIn(xml: string): Corners {
  const at = (tag: string): [number, number] | null => {
    const m = new RegExp(
      `<(?:\\w+:)?${tag}>[^]*?<(?:\\w+:)?col>\\s*(\\d+)[^]*?<(?:\\w+:)?row>\\s*(\\d+)`,
    ).exec(xml);
    return m === null ? null : [Number(m[2]) + 1, Number(m[1]) + 1];
  };
  const [top, left] = at('from') ?? [0, 0];
  const [bottom, right] = at('to') ?? [top + 2, left + 1];
  return { top, left, bottom, right };
}

type Over = ReturnType<typeof drawingsIn>[number] & Corners & { part: string; isTaken: boolean };
function search(
  sheet: string,
  cells: readonly Cell[],
  over: readonly Over[],
  isSpanish: boolean,
  mayAsk: (text: string) => boolean,
  found: Found,
): number[] {
  const rows = Map.groupBy(cells, (c) => c.row);
  /** What goes from each cell. */
  const taken = new Map<Cell, { from: number; to: number }[]>();
  const signed: { row: number; column: number }[] = [];
  const text = (c: Cell, { value, from }: Pick<Asked, 'value' | 'from'>, s: Signed): void => {
    const all = taken.get(c) ?? [];
    const to = from + value.length;
    if (all.some((x) => x.from < to && from < x.to)) return;
    taken.set(c, [...all, { from, to }]);
    found.standing.push({ ...s, name: `${sheet}!${c.ref}` });
    if (s.part === 'signature') signed.push(c);
  };
  const picture = (d: Over, at: string, isUnsure: boolean): void => {
    if (d.isTaken || d.bottom - d.top > TALLEST) return;
    d.isTaken = true;
    found.standing.push(drawnAt(at, `${sheet}, over row ${d.top}`, isUnsure));
    found.spans.set(d.part, [...(found.spans.get(d.part) ?? []), { from: d.from, to: d.to }]);
    signed.push({ row: d.top, column: d.left });
  };
  /** The next cell to the right that holds something, if it is near. */
  const next = (c: Cell): Cell | undefined =>
    rows
      .get(c.row)
      ?.filter((x) => x.column > c.column && x.column <= c.column + RIGHT)
      .sort((a, b) => a.column - b.column)[0];

  const above = (c: Cell): Cell | undefined => rows.get(c.row - 1)?.find((x) => x.column === c.column);
  /** The name of a column in a table: more of them stand beside it, and what is below it is no caption. */
  const isHead = (c: Cell): boolean => {
    const below = rows.get(c.row + 1)?.find((x) => x.column === c.column);
    return (rows.get(c.row)?.length ?? 0) > 2 && below !== undefined && !isLabel(below.text);
  };

  for (const c of cells) {
    if (c.hasFormula || !mayAsk(c.text)) continue;
    const whole = c.text.trim();
    if (isSignedAs(whole)) {
      const s: Signed = {
        as: 'typed',
        part: 'signature',
        at: '',
        text: whole,
        who: whoIn(whole),
        isUnsure: false,
      };
      text(c, { value: c.text, from: 0 }, s);
      continue;
    }
    for (const a of askedIn(c.text)) {
      const own = a.value === '' ? null : typedAt(a, isSpanish);
      if (own !== null) text(c, a, own);
      const isCaption = a.isMarked ? isPlaceToSign : isBareCaption;
      if (a.value !== '' || !isCaption(a.caption, isSpanish)) continue;
      const there = over.filter(
        (d) =>
          (d.top <= c.row + 1 &&
            d.bottom >= c.row &&
            d.right >= c.column &&
            d.left <= c.column + RIGHT + 2) ||
          (!a.isMarked &&
            d.bottom >= c.row - ABOVE &&
            d.top <= c.row &&
            d.left <= c.column + 1 &&
            d.right >= c.column),
      );
      for (const d of there) picture(d, a.caption, false);
      if (there.length > 0) continue;
      const take = (x: Cell | undefined, isUnsure = false): boolean => {
        const s = x === undefined || x.hasFormula ? null : typedAt({ ...a, value: x.text }, isSpanish);
        if (x === undefined || s === null) return false;
        text(x, { value: x.text, from: 0 }, { ...s, isUnsure: s.isUnsure || isUnsure });
        return true;
      };
      if (!a.isMarked && isHead(c)) continue;
      // A name right above `(Signature)` may be printed there for whoever is to sign.
      if (!take(next(c)) && !a.isMarked) take(above(c), true);
    }
  }
  for (const d of over) if (d.isInk || d.isNamed) picture(d, '', !d.isNamed);
  for (const at of [...signed])
    for (let row = at.row - AROUND; row <= at.row + AROUND; row++)
      for (const c of rows.get(row) ?? [])
        for (const a of askedIn(c.text)) {
          if (c.hasFormula) continue;
          if (a.value !== '') {
            const day = dayAt(a);
            if (day !== null) text(c, a, day);
            continue;
          }
          const beside = next(c);
          if (beside === undefined || beside.hasFormula || (at.row !== c.row && isHead(c))) continue;
          const day = dayAt({ ...a, value: dayOf(beside.text) });
          if (day !== null) text(beside, { value: beside.text, from: 0 }, day);
        }
  for (const [c, all] of taken) {
    let left = c.text;
    for (const { from, to } of all.sort((a, b) => b.from - a.from))
      left = left.slice(0, from) + left.slice(to);
    found.cells.push({ sheet, ref: c.ref, value: left.trim() === '' ? null : left.trimEnd() });
  }
  return [...taken.keys()].flatMap((c) => (c.shared === undefined ? [] : [c.shared]));
}
/** A day in a cell is a number of days, which says nothing to whoever reads of it. */
function dayOf(text: string): string {
  const n = Number(text);
  const [first, last] = [20_000, 80_000];
  if (!(n >= first && n <= last)) return text;
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000).toISOString().slice(0, 10);
}
