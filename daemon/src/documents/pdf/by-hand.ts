import type { Annotation, Any } from './fields.ts';
import { type Printed, printed } from './captions.ts';
import {
  type OwnersPart,
  type OwnersPlace,
  askingTexts,
  isInvitation,
  isSignedAs,
  meet,
  placeUnder,
  whoIn,
} from './owners-fields.ts';

/** A signature, or its day, that somebody has drawn, stamped or typed over a page (R-548). It can be taken out. */
export interface DrawnOver {
  page: number;
  subtype: string;
  rect: number[];
  part: OwnersPart;
  /** The caption of the place, and what was typed. Both may be empty. */
  at: string;
  text: string;
  /** It stands at no place for a signature, or it may be another day. */
  isUnsure: boolean;
}
/** One that is part of the page itself, or of a picture on it. */
export interface PartOfPage {
  page: number;
  at: string;
}

/** Kinds that draw or stamp by hand. Wherever they stand they may be a signature, from this size on, in points. */
const BY_HAND = ['Ink', 'Stamp'];
const [WIDE, HIGH] = [40, 8];
/** What is laid over a page for another reason than to write on it. */
const OTHER = ['Widget', 'Popup', 'Link', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Caret'];
const SHAPES = [
  'Square',
  'Circle',
  'Line',
  'Redact',
  'FileAttachment',
  'TrapNet',
  'PrinterMark',
  'Watermark',
];

export function drawnOver(
  page: number,
  items: readonly Any[],
  all: readonly Annotation[],
  owners: ReadonlyMap<string, OwnersPlace>,
): DrawnOver[] {
  const widgets = all.filter((a) => a.subtype === 'Widget');
  // Many fields for a signature are known by their name alone.
  const onField = (rect: readonly number[]): OwnersPlace | undefined =>
    widgets.flatMap((w) => {
      const place = owners.get(w.fieldName ?? '');
      return place !== undefined && covers(rect, w.rect) ? [place] : [];
    })[0];
  return all.flatMap((a) => {
    const { subtype, rect } = a;
    if (OTHER.includes(subtype) || SHAPES.includes(subtype)) return [];
    const text = subtype === 'FreeText' ? (a.contentsObj?.str.trim() ?? '') : '';
    if (subtype === 'FreeText' && isInvitation(text)) return [];
    const place = onField(rect) ?? placeUnder(rect, items, widgets);
    const [left = 0, bottom = 0, right = 0, top = 0] = rect;
    const mayBeOne =
      isSignedAs(text) || (BY_HAND.includes(subtype) && right - left >= WIDE && top - bottom >= HIGH);
    if (place === undefined && !mayBeOne) return [];
    const isUnsure = place?.isUnsure ?? true;
    return [{ page, subtype, rect, part: place?.part ?? 'signature', at: place?.at ?? '', text, isUnsure }];
  });
}

/** Whether one lies on the other for a good part of the smaller one. */
function covers(a: readonly number[], b: readonly number[]): boolean {
  const [[l1 = 0, b1 = 0, r1 = 0, t1 = 0], [l2 = 0, b2 = 0, r2 = 0, t2 = 0]] = [a, b];
  const both =
    Math.max(0, Math.min(r1, r2) - Math.max(l1, l2)) * Math.max(0, Math.min(t1, t2) - Math.max(b1, b2));
  return both > 0.3 * Math.min((r1 - l1) * (t1 - b1), (r2 - l2) * (t2 - b2));
}

/** What the library draws on a page, one step after the other. */
export interface Steps {
  fnArray: number[];
  argsArray: unknown[];
}
export interface Picture {
  width: number;
  height: number;
  /** 1 a bit for each dot, 2 red, green and blue, 3 with how much of it is seen. */
  kind: number;
  data: Uint8Array | Uint8ClampedArray;
}
export type StepNames = Readonly<Record<string, number>>;
type Matrix = readonly [number, number, number, number, number, number];
const SAME: Matrix = [1, 0, 0, 1, 0, 0];
const times = (m: Matrix, [a, b, c, d, e, f]: Matrix): Matrix => [
  ...([m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d] as const),
  ...([m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]] as const),
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [
  ...([m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const),
];
interface Box {
  at: string;
  isField: boolean;
  rect: readonly number[];
}

/** The places of a page where a name is signed: fields for it, and what is right of the words that ask for it or above them. */
function placesOf(
  items: readonly Any[],
  owners: ReadonlyMap<string, OwnersPlace>,
  over: readonly Annotation[],
): Box[] {
  const fields = over.flatMap((a) => {
    const place = a.subtype === 'Widget' ? owners.get(a.fieldName ?? '') : undefined;
    const [left = 0, bottom = 0, right = 0, top = 0] = a.rect;
    return place?.part === 'signature'
      ? [{ at: place.at, isField: true, rect: [left + EDGE, bottom + EDGE, right - EDGE, top - EDGE] }]
      : [];
  });
  const texts = printed(items);
  const onPaper = askingTexts(items).flatMap((t) => {
    // A line of its own signs belongs to the place and not to the words.
    const words = t.text.search(/_{3}/);
    const end = words < 0 ? t.right : t.left + ((t.right - t.left) * words) / t.text.length;
    const next = Math.min(
      ...texts.filter((x) => x !== t && Math.abs(x.y - t.y) < t.height && x.left > end).map((x) => x.left),
      end + LONG,
    );
    const top = t.y + t.height;
    return [
      { at: t.text, isField: false, rect: [end + EDGE, t.y - EDGE, next - EDGE, t.y + TALL] },
      {
        at: t.text,
        isField: false,
        rect: [t.left, top + EDGE, Math.max(t.right, t.left + LONG), top + TALL],
      },
    ];
  });
  return [...fields, ...onPaper];
}
/** How far a signature reaches from the words that ask for it, and what the edge of a field takes, in points. */
const [LONG, TALL, EDGE] = [180, 26, 2];

/** Whether these dots are writing: as wide and as high as a mark by hand, and no line of the form. */
const isWriting = (dots: readonly (readonly [number, number])[], least: number): boolean => {
  const [xs, ys] = [dots.map(([x]) => x), dots.map(([, y]) => y)];
  const span = (all: number[]): number => all.reduce((a, b) => Math.max(a, b), -Infinity) - Math.min(...all);
  return dots.length >= least && span(xs) >= 12 && span(ys) >= 4;
};
/** Points of bends and slanting lines that a hand has drawn. */
const LEAST_POINTS = 12;
const SIZES = [2, 2, 6, 4, 0];
const [MOVE, TO] = [0, 1];

/** The points of all bends and slanting lines of one path. A frame, also one with round corners, has none. */
function bendsOf(path: ArrayLike<number>, m: Matrix): [number, number][] {
  const out: [number, number][] = [];
  let [bends, straight] = [0, 0];
  let from: [number, number] = [0, 0];
  for (let i = 0; i < path.length;) {
    const op = path[i++] ?? MOVE;
    const points: [number, number][] = [];
    for (const end = i + (SIZES[op] ?? 0); i < end; i += 2)
      points.push(apply(m, path[i] ?? 0, path[i + 1] ?? 0));
    const to = points.at(-1);
    if (to === undefined) continue;
    const isAlong = op === TO && (Math.abs(to[0] - from[0]) < 0.3 || Math.abs(to[1] - from[1]) < 0.3);
    if (isAlong) straight++;
    else if (op !== MOVE) {
      bends++;
      out.push(...points);
    }
    from = to;
  }
  return bends > straight ? out : [];
}

const STEP = 0.5;
/** Whether a picture shows writing in this part of the page. One whose dots are not known may do so. */
function showsWriting(picture: Picture | null, m: Matrix, { rect }: Box, texts: readonly Printed[]): boolean {
  const size = m[0] * m[3] - m[1] * m[2];
  if (size === 0) return false;
  const [left = 0, bottom = 0, right = 0, top = 0] = rect;
  const seen = new Map<number, [number, number, number][]>();
  const all: number[] = [];
  for (let y = bottom; y < top; y += STEP)
    for (let x = left; x < right; x += STEP) {
      if (
        texts.some((t) => meet([x, y, x, y], [t.left - 1, t.y - t.height / 3, t.right + 1, t.y + t.height]))
      )
        continue;
      const [dx, dy] = [x - m[4], y - m[5]];
      const [u, v] = [(m[3] * dx - m[2] * dy) / size, (m[0] * dy - m[1] * dx) / size];
      if (u < 0 || u >= 1 || v <= 0 || v > 1) continue;
      if (picture === null) return true;
      const light = lightOf(picture, Math.floor(u * picture.width), Math.floor((1 - v) * picture.height));
      all.push(light);
      seen.set(y, [...(seen.get(y) ?? []), [x, y, light]]);
    }
  if (all.length === 0) return false;
  const paper = all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 255;
  const rows = [...seen.values()];
  const isDark = ([, , light]: [number, number, number]): boolean => light < paper * 0.7;
  // Lines of the form run through most of a row or of a column.
  const columns = new Map<number, number>();
  for (const [x] of rows.flat().filter(isDark)) columns.set(x, (columns.get(x) ?? 0) + 1);
  const dots = rows.flatMap((row) => {
    const dark = row.filter(isDark);
    return dark.length > row.length / 2
      ? []
      : dark.filter(([x]) => (columns.get(x) ?? 0) <= rows.length * 0.7);
  });
  return isWriting(
    dots.map(([x, y]) => [x, y]),
    all.length / 200,
  );
}
/** How light one dot is, 0 to 255. What is not seen is as light as paper. */
function lightOf({ width, kind, data }: Picture, x: number, y: number): number {
  if (kind === 1) return ((data[y * ((width + 7) >> 3) + (x >> 3)] ?? 0xff) >> (7 - (x & 7))) & 1 ? 255 : 0;
  const i = (y * width + x) * (kind === 2 ? 3 : 4);
  if (kind !== 2 && (data[i + 3] ?? 0) < 128) return 255;
  return ((data[i] ?? 255) * 3 + (data[i + 1] ?? 255) * 6 + (data[i + 2] ?? 255)) / 10;
}

/** The places of a page at which a signature is part of the page itself. `pictureOf`: null for one that cannot be read. */
export async function partOfPage(
  o: {
    page: number;
    items: readonly Any[];
    over: readonly Annotation[];
    owners: ReadonlyMap<string, OwnersPlace>;
  },
  draw: () => Promise<{
    steps: Steps;
    names: StepNames;
    pictureOf: (given: unknown) => Promise<Picture | null>;
  }>,
): Promise<PartOfPage[]> {
  const { page, items, over, owners } = o;
  const texts = printed(items);
  const said = texts.find((t) => /^\s*(\/s\/|\p{L}*[\s-]?signed by)/iu.test(t.text) && isProof(t.text));
  if (said !== undefined) return [{ page, at: said.text }];
  const places = placesOf(items, owners, over);
  if (places.length === 0) return [];
  const isIn = ({ rect }: Box, x: number, y: number): boolean => meet([x, y, x, y], rect);
  // Letters of the page in a field for a signature: a name of two words, as captions stand there as well.
  const name = places.find(
    (p) =>
      p.isField &&
      texts.some((t) => / /.test(t.text) && whoIn(t.text) !== null && isIn(p, t.left, t.y + t.height / 3)),
  );
  if (name !== undefined) return [{ page, at: name.at }];
  const { steps, names, pictureOf } = await draw();
  let m = SAME;
  const kept: Matrix[] = [];
  const bends = new Map<Box, [number, number][]>();
  for (const [i, step] of steps.fnArray.entries()) {
    const args = (steps.argsArray[i] ?? []) as unknown[];
    if (step === names['save']) kept.push(m);
    else if (step === names['restore'] || step === names['paintFormXObjectEnd']) m = kept.pop() ?? SAME;
    else if (step === names['transform']) m = times(m, args as unknown as Matrix);
    else if (step === names['paintFormXObjectBegin']) {
      kept.push(m);
      if (Array.isArray(args[0]) || ArrayBuffer.isView(args[0])) m = times(m, args[0] as unknown as Matrix);
    } else if (step === names['constructPath']) {
      const [how, paths] = args as [number, ArrayLike<number>[] | undefined];
      if (how === names['endPath'] || paths?.[0] == null) continue;
      for (const [x, y] of bendsOf(paths[0], m))
        for (const p of places)
          if (meet([x - 2 * EDGE, y - 2 * EDGE, x + 2 * EDGE, y + 2 * EDGE], p.rect))
            bends.set(p, [...(bends.get(p) ?? []), [x, y]]);
    } else if (PICTURES.some((n) => step === names[n])) {
      const corners = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
      const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
      const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const under = places.filter((p) => meet(rect, p.rect));
      if (under.length === 0) continue;
      const picture = await pictureOf(args[0]);
      const found = under.find((p) => showsWriting(picture, m, p, texts));
      if (found !== undefined) return [{ page, at: found.at }];
    }
  }
  const drawn = [...bends].find(([, all]) => isWriting(all, LEAST_POINTS));
  return drawn === undefined ? [] : [{ page, at: drawn[0].at }];
}
const PICTURES = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject'];
/** Words that only a program for signing prints. `Signed by the parties` names nobody. */
const isProof = (text: string): boolean =>
  /^\s*(\/s\/|(digitally|electronically|docu|e)[\s-]?signed by)/i.test(text) && whoIn(text) !== null;
