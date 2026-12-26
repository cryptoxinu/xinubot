import { isInSpanish } from '../pdf/owners-fields.ts';
import { momentOf } from '../dates.ts';
import { formatsIn, is1904 } from '../patch/styles.ts';
import { type Parts, attribute, plain, utf8 } from '../patch/zip.ts';
import { parseRef, refOf } from '../refs.ts';
import type { Signed } from '../signed.ts';
import {
  type Kind,
  captionOf,
  isDayOfSigning,
  isEnd,
  isNameNear,
  isParty,
  judge,
  marksIn,
} from '../signing.ts';
import type { Found } from './office.ts';
import { drawingsIn } from './pictures.ts';
import {
  type Asked,
  askedIn,
  behind,
  dayAt,
  drawnAt,
  isLabel,
  nameIn,
  ofCell,
  ofMark,
  typedBy,
} from './places.ts';

interface Cell {
  row: number;
  column: number;
  ref: string;
  text: string;
  hasFormula: boolean;
  /** Of a number: the name of its look, which says whether it is a day. */
  style?: string | undefined;
  /** Its place in the list of texts that all sheets share. */
  shared?: number;
}
/** The begin of a row, or a cell. */
const CELL = /<(?:[\w.-]+:)?(?:row(?=[\s/>])([^>]*)>|c(?=[\s/>])([^>]*?)(?:\/>|>([^]*?)<\/(?:[\w.-]+:)?c>))/g;
const ITEMS = /<(?:[\w.-]+:)?si(?:\s[^>]*)?(?:\/>|>([^]*?)<\/(?:[\w.-]+:)?si>)/g;
const TEXTS = /<(?:[\w.-]+:)?t(?:\s[^>]*)?>([^<]*)</g;
const PHONETIC = /<(?:[\w.-]+:)?rPh[\s>][^]*?<\/(?:[\w.-]+:)?rPh>/g;
const said = (xml: string): string =>
  plain(utf8([...xml.replaceAll(PHONETIC, '').matchAll(TEXTS)].map(([, t = '']) => t).join('')));
/** A longer text is no caption, no name and no day. What says of itself that it is a signature is one in any. */
const LONGEST = 140;
/** Cells between a caption and what belongs to it, to its right, and rows of a picture above its caption. */
const [RIGHT, ABOVE] = [4, 4];
/** A picture over more rows than that is no signature. */
const TALLEST = 15;
/** A caption without a colon is no sentence. */
const MOST_WORDS = 5;
/** Rows between a signature and its day. */
const AROUND = 2;

/**
 * The signatures in the cells of a workbook and over them: a name typed behind a caption that asks for one, a picture
 * there, and the days beside them. What may be one and may be something else is told and stays. A column of a table that is
 * called `Signed by` holds data.
 */
export function signedCells(parts: Parts, main: string): Found {
  const found: Found = {
    ...{ standing: [], doubts: [], left: [], spans: new Map(), cells: [], texts: [], stuck: null },
  };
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
  const isSpanish = isInSpanish(shared.slice(0, 2_000));
  const mayAsk = (text: string): boolean =>
    text.length > LONGEST
      ? marksIn(text).some((m) => m.is === 'signed')
      : marksIn(text).length > 0 ||
        askedIn(text, isSpanish).some((a) => captionOf(a.caption, isSpanish) !== null);
  let formats: ReturnType<typeof formatsIn> | undefined;
  const from1904 = is1904(parts.text(main));
  /** The day or the text that a cell shows. A number without the look of a day is an amount, and nothing for this. */
  const dayOf = ({ text, style }: Cell): string => {
    if (style === undefined) return text;
    const { kind } = (formats ??= formatsIn(parts, main))(style);
    const moment = kind === 'date' || kind === 'datetime' ? momentOf(text, from1904) : null;
    return moment === null ? '' : 'date' in moment ? moment.date : moment.datetime.slice(0, 10);
  };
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
    for (const d of over) if (d.bottom - d.top <= TALLEST) for (const row of [d.top, d.bottom]) isNear(row);
    // Most sheets ask for nothing, and are not taken apart.
    if (asking.size > 0 || /\st\s*=\s*["'](?:inlineStr|str)["']/.test(xml))
      for (const c of cellsIn(xml, shared))
        if (!c.hasFormula && (c.shared === undefined ? mayAsk(c.text) : asking.has(c.shared))) isNear(c.row);
    const cells = near.size === 0 ? [] : [...cellsIn(xml, shared)].filter((c) => near.has(c.row));
    for (const i of search(name, cells, over, { isSpanish, mayAsk, dayOf }, found)) taken.add(i);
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
/** The cells of a sheet that hold something, one after the other. One that does not say its place stands behind the last. */
function* cellsIn(xml: string, shared: readonly string[]): Generator<Cell> {
  let [row, column] = [0, 0];
  for (const [, ofRow, b = '', body = ''] of xml.matchAll(CELL)) {
    if (ofRow !== undefined) {
      [row, column] = [Number(attribute(ofRow, 'r') ?? row + 1), 0];
      continue;
    }
    const given = attribute(b, 'r');
    const at = given === undefined ? { row, column: column + 1 } : parseRef(given);
    if (at === null) continue;
    ({ column } = at);
    if (body === '') continue;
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
    const isNumber = type === undefined || type === 'n';
    yield {
      ...{ ...at, ref: given ?? refOf(at.row, at.column), text, hasFormula },
      ...(isNumber ? { style: attribute(b, 's') ?? '0' } : {}),
      ...(isShared ? { shared: Number(value) } : {}),
    };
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
type Piece = Pick<Asked, 'value' | 'from'>;
function search(
  sheet: string,
  cells: readonly Cell[],
  over: readonly Over[],
  {
    isSpanish,
    mayAsk,
    dayOf,
  }: { isSpanish: boolean; mayAsk: (text: string) => boolean; dayOf: (c: Cell) => string },
  found: Found,
): number[] {
  const rows = Map.groupBy(cells, (c) => c.row);
  /** What goes from each cell. */
  const taken = new Map<Cell, { from: number; to: number }[]>();
  const signed: { row: number; column: number }[] = [];
  const doubts: { c?: Cell; d?: Over; at: string; text: string }[] = [];
  const asked = (c: Cell): Asked[] => askedIn(c.text, isSpanish);
  const kindOf = (a: Asked): Kind | null => captionOf(a.caption, isSpanish);
  const isCaption = (c: Cell): boolean => mayAsk(c.text);
  const text = (c: Cell, { value, from }: Piece, s: Signed): void => {
    const all = taken.get(c) ?? [];
    const to = from + value.length;
    if (all.some((x) => x.from < to && from < x.to)) return;
    taken.set(c, [...all, { from, to }]);
    found.standing.push({ ...s, name: `${sheet}!${c.ref}` });
    if (s.part === 'signature') signed.push(c);
  };
  /** The name that stands there. What follows it says what somebody is, and stays. */
  const name = (c: Cell, { value, from }: Piece, caption: string): void => {
    const { to, who, day } = nameIn(value);
    text(c, { value: value.slice(0, to), from }, typedBy(caption, value.slice(0, to), who));
    if (day === null) return;
    const when = value.slice(day.from, day.to);
    text(c, { value: when, from: from + day.from }, { ...typedBy(caption, when, null), part: 'date' });
  };
  const picture = (d: Over, at: string, { row, column }: Cell): void => {
    if (d.isTaken) return;
    d.isTaken = true;
    found.standing.push(drawnAt(at, `${sheet}, over row ${d.top}`));
    found.spans.set(d.part, [...(found.spans.get(d.part) ?? []), { from: d.from, to: d.to }]);
    signed.push({ row, column });
  };
  /** The next cell to the right that holds something, if it is near. */
  const next = (c: Cell): Cell | undefined =>
    rows
      .get(c.row)
      ?.filter((x) => x.column > c.column && x.column <= c.column + RIGHT)
      .sort((a, b) => a.column - b.column)[0];
  const inColumn = (c: Cell, by: number): Cell | undefined =>
    rows.get(c.row + by)?.find((x) => x.column === c.column);
  /** The name of a column in a table: more of them stand beside it, and what is below it is no caption. */
  const isHead = (c: Cell): boolean => {
    const below = inColumn(c, 1);
    return (
      (rows.get(c.row)?.length ?? 0) > 2 && below !== undefined && !isLabel(below.text) && !mayAsk(below.text)
    );
  };
  /** A name that stands alone near a caption, which may be printed there as well. */
  const near = (x: Cell | undefined, a: Asked): boolean => {
    if (x === undefined || x.hasFormula || taken.has(x) || isCaption(x) || !isNameNear(x.text)) return false;
    doubts.push({ c: x, at: a.caption, text: x.text });
    return true;
  };
  const small = over.filter((d) => d.bottom - d.top <= TALLEST);
  /** The pictures at an empty caption. Where another cell stands between, or a line, they may be for something else. */
  const seen = (c: Cell, a: Asked, isSure: boolean): boolean => {
    const isOver = (d: Over): boolean => d.left <= c.column + 1 && d.right >= c.column;
    const at = small.flatMap((d) => {
      const isBeside =
        d.top <= c.row && d.bottom >= c.row && d.right >= c.column && d.left <= c.column + RIGHT + 2;
      const isBetween = rows.get(c.row)?.some((x) => x.column > c.column && x.column < d.left) === true;
      if (isBeside) return [{ d, isIts: !isBetween }];
      if (!isOver(d)) return [];
      if (d.top === c.row + 1) return [{ d, isIts: !a.isEmptyLine && inColumn(c, 1) === undefined }];
      const isAbove = d.bottom < c.row && d.bottom >= c.row - (a.mark === null ? ABOVE : 1);
      return isAbove ? [{ d, isIts: a.mark === null && d.bottom === c.row - 1 }] : [];
    });
    for (const { d, isIts } of at)
      if (isIts && isSure && !d.isOther) picture(d, a.caption, c);
      else doubts.push({ d, at: a.caption, text: '' });
    return at.length > 0;
  };

  for (const c of cells) {
    if (c.hasFormula || !mayAsk(c.text)) continue;
    const marks = marksIn(c.text);
    for (const m of marks)
      if (m.is !== 'signed') doubts.push({ c, at: '', text: m.text });
      else {
        text(c, { value: m.text, from: m.from }, ofMark(m));
        if (m.day !== undefined)
          text(
            c,
            { value: m.day.text, from: m.day.from },
            { ...typedBy('', m.day.text, null), part: 'date' },
          );
      }
    for (const a of c.text.length > LONGEST ? [] : asked(c)) {
      const kind = kindOf(a);
      const to = a.from + a.value.length;
      if (kind === null) continue;
      const isMarked = marks.some(
        (m) => m.from < Math.max(to, a.from + 1) && a.from - a.caption.length < m.to,
      );
      if (a.value !== '') {
        const is = isMarked ? null : behind(a, isSpanish);
        if (is === 'signed') name(c, a, a.caption);
        else if (is !== null) doubts.push({ c, at: a.caption, text: a.value });
        // The caption stands empty in the copy, so a picture at it is judged as it will be then.
        const isGone = taken.get(c)?.some((x) => x.from <= a.from && x.to >= to) === true;
        if (isGone) seen(c, a, kind !== 'weak');
        continue;
      }
      if (isMarked) continue;
      // A sentence that speaks of a signature is no caption of one.
      if (a.mark === null && a.caption.split(/\s+/).length > MOST_WORDS) continue;
      if (seen(c, a, kind !== 'weak')) continue;
      if (a.isEmptyLine) continue;
      const beside = next(c);
      if (isHead(c)) {
        if (!ofCell(a.caption) && !near(beside, a)) near(inColumn(c, 1), a);
        continue;
      }
      if (beside !== undefined && !beside.hasFormula && !isCaption(beside)) {
        const is = judge(beside.text, ofCell(a.caption) ? 'weak' : kind, 'beside');
        if (is === 'signed') name(beside, whole(beside.text), a.caption);
        else if (is !== null) doubts.push({ c: beside, at: a.caption, text: beside.text });
        if (is !== null) continue;
      }
      if (!near(inColumn(c, 1), a) && a.mark === null) near(inColumn(c, -1), a);
    }
  }
  const mayBeSignature = (d: Over): boolean =>
    d.isInk ||
    d.isNamed ||
    (!d.isOther &&
      cells.some((x) => {
        const isUnder =
          x.row >= d.bottom && x.row <= d.bottom + 1 && x.column >= d.left - 1 && x.column <= d.right;
        const isLeft = x.row >= d.top && x.row <= d.bottom && x.column < d.left && x.column >= d.left - 2;
        const isAbove = x.row >= d.top - 2 && x.row < d.top && x.column <= d.right && x.column >= d.left - 2;
        return isParty(x.text) ? isUnder || isLeft : isAbove && isEnd(x.text);
      }));
  for (const d of small) if (!d.isTaken && mayBeSignature(d)) doubts.push({ d, at: '', text: '' });

  /** The days of this row that stand at a caption for one, with the cell of each and how far it is. */
  const daysOf = (row: number, column: number) =>
    (rows.get(row) ?? [])
      .flatMap((c) => (c.hasFormula ? [] : asked(c).map((a) => ({ c, a }))))
      .filter(({ a }) => isDayOfSigning(a.caption))
      .sort((x, y) => Math.abs(x.c.column - column) - Math.abs(y.c.column - column));
  const takeDay = (row: number, at: { row: number; column: number }): boolean => {
    const [first] = daysOf(row, at.column);
    if (first === undefined) return false;
    const { c, a } = first;
    if (a.value !== '') {
      const day = dayAt(a);
      if (day !== null)
        text(c, { value: a.value.slice(day.from, day.to), from: a.from + day.from }, day.signed);
      return day !== null;
    }
    const beside = next(c);
    if (beside === undefined || beside.hasFormula || (at.row !== row && isHead(c))) return false;
    const said = dayOf(beside);
    const day = dayAt({ ...a, value: said });
    if (day === null) return false;
    // What is only a number in its cell goes as a whole.
    const own = said === beside.text ? day : { from: 0, to: beside.text.length };
    text(beside, { value: beside.text.slice(own.from, own.to), from: own.from }, day.signed);
    return true;
  };
  /** From the signature on up or down, as far as the next place for another one. */
  const walk = (row: number, step: 1 | -1): number[] => {
    const out: number[] = [];
    for (let n = 1; n <= AROUND; n++) {
      if (rows.get(row + n * step)?.some(isCaption) === true) break;
      out.push(row + n * step);
    }
    return out;
  };
  for (const at of [...signed]) {
    const [below, above] = [walk(at.row, 1), walk(at.row, -1)];
    // Above it the day may be that of whoever has signed further up.
    const isOthers = above.length < AROUND && rows.get(at.row - above.length - 1)?.some(isCaption) === true;
    const own = [at.row, ...below, ...(isOthers ? [] : above)];
    if (own.some((row) => takeDay(row, at))) continue;
    for (const row of [...below, ...above])
      for (const { c, a } of daysOf(row, at.column)) {
        const beside = a.value === '' ? next(c) : undefined;
        const day = dayAt({ caption: 'Date', value: beside === undefined ? a.value : dayOf(beside) });
        if (day !== null && !taken.has(c)) found.left.push(`"${day.signed.text}" in ${sheet}!${c.ref}`);
      }
  }

  const told = new Set<unknown>();
  for (const { c, d, at, text } of doubts) {
    if (told.has(c ?? d) || d?.isTaken === true || (c !== undefined && taken.has(c))) continue;
    told.add(c ?? d);
    const place = c === undefined ? `${sheet}, over row ${d?.top ?? 0}` : `${sheet}!${c.ref}`;
    found.doubts.push({ place, at, text: text.trim(), why: c === undefined ? 'drawn' : 'letters' });
  }
  for (const [c, all] of taken) {
    let left = c.text;
    for (const { from, to } of all.sort((a, b) => b.from - a.from))
      left = left.slice(0, from) + left.slice(to);
    found.cells.push({ sheet, ref: c.ref, value: left.trim() === '' ? null : left });
  }
  return [...taken.keys()].flatMap((c) => (c.shared === undefined ? [] : [c.shared]));
}
const whole = (text: string): Piece => ({ value: text.trim(), from: text.length - text.trimStart().length });
