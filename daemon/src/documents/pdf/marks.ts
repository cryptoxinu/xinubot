/** What the library draws on a page, one step after the other. */
export interface Steps {
  fnArray: number[];
  argsArray: unknown[];
}
export type StepNames = Readonly<Record<string, number>>;
export interface Picture {
  width: number;
  height: number;
  /** 1 a bit for each dot, 2 red, green and blue, 3 with how much of it is seen. */
  kind: number;
  data: Uint8Array | Uint8ClampedArray;
}
export type Matrix = readonly [number, number, number, number, number, number];
/** Left, bottom, right and top, in points from the lower left corner. */
export type Rect = readonly [number, number, number, number];

/** One line of a path, with its bends as short straight steps: `x, y, x, y, …`. */
export interface Course {
  points: number[];
  isClosed: boolean;
}
interface Mark {
  rect: Rect;
  /** The field or the remark whose look it belongs to. Null: the page itself. */
  on: string | null;
}
export interface PathMark extends Mark {
  is: 'path';
  courses: Course[];
  /** How light it is filled and drawn, 0 black to 255 white. Null: not at all. */
  fill: number | null;
  stroke: number | null;
  width: number;
}
export interface PictureMark extends Mark {
  is: 'picture';
  matrix: Matrix;
  /** For `pictureOf`. Null: its dots are not known. */
  given: unknown;
  /** The ink of a mask, which has no colours of its own. */
  ink: number;
}
export interface LettersMark extends Mark {
  is: 'letters';
  text: string;
  glyphs: { font: string; letter: string; matrix: Matrix }[];
  ink: number;
}
export type PageMark = PathMark | PictureMark | LettersMark;

export const SAME: Matrix = [1, 0, 0, 1, 0, 0];
export const times = (m: Matrix, [a, b, c, d, e, f]: Matrix): Matrix => [
  ...([m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d] as const),
  ...([m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]] as const),
];
export const apply = (m: Matrix, x: number, y: number): [number, number] => [
  ...([m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const),
];
export const rectOf = (points: readonly number[]): Rect => {
  let [left, bottom, right, top] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [points[i] ?? 0, points[i + 1] ?? 0];
    [left, right] = [Math.min(left, x), Math.max(right, x)];
    [bottom, top] = [Math.min(bottom, y), Math.max(top, y)];
  }
  return [left, bottom, right, top];
};
export const around = (all: readonly Rect[]): Rect => rectOf(all.flat());

/** Straight steps that stand for one bend. */
const STEPS_OF_BEND = 8;
/** The lines of a path. Its numbers are 0 a jump, 1 a line, 2 and 3 a bend, 4 back to the start, each with its points. */
export function coursesOf(path: ArrayLike<number>, m: Matrix): Course[] {
  const all: Course[] = [];
  let points: number[] = [];
  let [x, y, i] = [0, 0, 0];
  const next = (): [number, number] => {
    const to: [number, number] = [path[i] ?? 0, path[i + 1] ?? 0];
    i += 2;
    return to;
  };
  const add = (px: number, py: number): void => void points.push(...apply(m, px, py));
  const end = (isClosed: boolean): void => {
    if (points.length > 2) all.push({ points, isClosed });
    points = [];
  };
  let start: [number, number] = [0, 0];
  while (i < path.length) {
    const op = path[i++];
    if (op === 4) {
      end(true);
      [x, y] = start;
      continue;
    }
    if (op === 0) {
      end(false);
      [x, y] = start = next();
      add(x, y);
      continue;
    }
    // After a line that was closed the next one goes on from its start.
    if (points.length === 0) add(x, y);
    if (op === 1) {
      [x, y] = next();
      add(x, y);
    } else if (op === 2 || op === 3) {
      const [first, second] = [next(), next()];
      const to = op === 2 ? next() : second;
      const third = (from: number, by: number): number => from + ((by - from) * 2) / 3;
      const [a, b] =
        op === 2
          ? [first, second]
          : [
              [third(x, first[0]), third(y, first[1])],
              [third(to[0], first[0]), third(to[1], first[1])],
            ];
      for (let n = 1; n <= STEPS_OF_BEND; n++) {
        const t = n / STEPS_OF_BEND;
        const [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        add(
          p * x + q * (a[0] ?? 0) + r * (b[0] ?? 0) + s * to[0],
          p * y + q * (a[1] ?? 0) + r * (b[1] ?? 0) + s * to[1],
        );
      }
      [x, y] = to;
    } else break;
  }
  end(false);
  return all;
}

interface State {
  m: Matrix;
  fill: number;
  stroke: number;
  width: number;
  /** Nothing of it is seen. */
  isClear: { fill: boolean; stroke: boolean };
  font: string;
  size: number;
  space: number;
  wordSpace: number;
  wide: number;
  rise: number;
  leading: number;
  isUnseen: boolean;
}
const FIRST: State = {
  ...{ m: SAME, fill: 0, stroke: 0, width: 1, isClear: { fill: false, stroke: false } },
  ...{ font: '', size: 0, space: 0, wordSpace: 0, wide: 1, rise: 0, leading: 0, isUnseen: false },
};
const lightOfColour = (given: unknown): number => {
  const [, r = '80', g = '80', b = '80'] =
    /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(given)) ?? [];
  return Math.round((parseInt(r, 16) * 3 + parseInt(g, 16) * 6 + parseInt(b, 16)) / 10);
};
interface Glyph {
  fontChar: string;
  unicode: string;
  width: number;
  isSpace: boolean;
}
/** A gap in a word that is as wide as a blank, in thousandths of the size. */
const BLANK = 200;
/** The most points of all paths of a page that are looked at, so that a map does not fill the memory. */
const MOST_POINTS = 4_000_000;

/** Everything that the steps draw, at its place on the page. */
export function marksOf({ fnArray, argsArray }: Steps, names: StepNames): PageMark[] {
  const out: PageMark[] = [];
  let state = FIRST;
  let on: string | null = null;
  const kept: State[] = [];
  let [text, line]: [Matrix, [number, number]] = [SAME, [0, 0]];
  let at: [number, number] = [0, 0];
  let points = 0;
  const known = new Map(Object.entries(names).map(([name, n]) => [n, name]));
  const set = (change: Partial<State>): void => {
    state = { ...state, ...change };
  };
  const goTo = (x: number, y: number): void => {
    line = [line[0] + x, line[1] + y];
    at = [...line];
  };
  const write = (glyphs: readonly (Glyph | number | null)[]): void => {
    const { font, size, space, wordSpace, wide, rise, fill, isClear, isUnseen } = state;
    const base = times(state.m, times(text, [wide, 0, 0, 1, at[0], at[1] + rise]));
    const made: LettersMark['glyphs'] = [];
    const corners: number[] = [];
    let [x, said] = [0, ''];
    for (const g of glyphs) {
      if (g === null) continue;
      if (typeof g === 'number') {
        if (g < -BLANK && !said.endsWith(' ')) said += ' ';
        x -= (g * size) / 1000;
        continue;
      }
      const wideness = (g.width * size) / 1000;
      if (g.isSpace) said += ' ';
      else {
        said += g.unicode;
        made.push({ font, letter: g.fontChar, matrix: times(base, [size, 0, 0, size, x, 0]) });
        corners.push(...apply(base, x, 0), ...apply(base, x + wideness, size * 0.75));
      }
      x += wideness + space + (g.isSpace ? wordSpace : 0);
    }
    at = [at[0] + x * wide, at[1]];
    if (made.length > 0 && !isUnseen && !isClear.fill)
      out.push({ is: 'letters', on, rect: rectOf(corners), text: said.trim(), glyphs: made, ink: fill });
  };
  const paint = (matrix: Matrix, given: unknown): void => {
    const corners = [apply(matrix, 0, 0), apply(matrix, 1, 0), apply(matrix, 0, 1), apply(matrix, 1, 1)];
    out.push({ is: 'picture', on, rect: rectOf(corners.flat()), matrix, given, ink: state.fill });
  };
  for (const [i, fn] of fnArray.entries()) {
    const args = (argsArray[i] ?? []) as unknown[];
    const n = (k: number): number => Number(args[k] ?? 0);
    switch (known.get(fn) ?? '') {
      case 'save':
      case 'beginGroup':
        kept.push(state);
        break;
      case 'restore':
      case 'endGroup':
      case 'paintFormXObjectEnd':
        state = kept.pop() ?? FIRST;
        break;
      case 'transform':
        set({ m: times(state.m, args as unknown as Matrix) });
        break;
      case 'paintFormXObjectBegin':
        kept.push(state);
        if (Array.isArray(args[0]) || ArrayBuffer.isView(args[0]))
          set({ m: times(state.m, args[0] as unknown as Matrix) });
        break;
      case 'beginAnnotation':
        kept.push(state);
        state = { ...FIRST, m: times(args[2] as Matrix, args[3] as Matrix) };
        on = String(args[0]);
        break;
      case 'endAnnotation':
        state = kept.pop() ?? FIRST;
        on = null;
        break;
      case 'setFillRGBColor':
      case 'setFillColorN':
        set({ fill: lightOfColour(args[0]), isClear: { ...state.isClear, fill: false } });
        break;
      case 'setStrokeRGBColor':
      case 'setStrokeColorN':
        set({ stroke: lightOfColour(args[0]), isClear: { ...state.isClear, stroke: false } });
        break;
      case 'setFillTransparent':
        set({ isClear: { ...state.isClear, fill: true } });
        break;
      case 'setStrokeTransparent':
        set({ isClear: { ...state.isClear, stroke: true } });
        break;
      case 'setLineWidth':
        set({ width: n(0) });
        break;
      case 'setGState':
        for (const [key, value] of (args[0] ?? []) as [string, unknown][])
          if (key === 'LW') set({ width: Number(value) });
          else if (key === 'ca') set({ isClear: { ...state.isClear, fill: value === 0 } });
          else if (key === 'CA') set({ isClear: { ...state.isClear, stroke: value === 0 } });
        break;
      case 'constructPath': {
        const [how, paths] = args as [number, (ArrayLike<number> | null)[] | undefined];
        const kind = known.get(how) ?? '';
        const path = paths?.[0];
        if (path == null || kind === 'endPath' || points > MOST_POINTS) break;
        const [isFilled, isDrawn] = [/fill/i.test(kind), /stroke/i.test(kind)];
        const courses = coursesOf(path, state.m).map((c) => ({
          ...c,
          isClosed: c.isClosed || (isFilled && !isDrawn) || /^close/.test(kind),
        }));
        points += courses.reduce((sum, c) => sum + c.points.length / 2, 0);
        const [fill, stroke] = [
          isFilled && !state.isClear.fill ? state.fill : null,
          isDrawn && !state.isClear.stroke ? state.stroke : null,
        ];
        if (courses.length === 0 || (fill === null && stroke === null)) break;
        const scale = Math.sqrt(Math.abs(state.m[0] * state.m[3] - state.m[1] * state.m[2]));
        const rect = around(courses.map((c) => rectOf(c.points)));
        out.push({ is: 'path', on, rect, courses, fill, stroke, width: state.width * scale });
        break;
      }
      case 'paintImageXObject':
      case 'paintInlineImageXObject':
      case 'paintImageMaskXObject':
        paint(state.m, args[0]);
        break;
      case 'paintImageXObjectRepeat':
      case 'paintImageMaskXObjectRepeat': {
        // The place of each stands at the end, behind how large all of them are.
        const places = args.at(-1) as ArrayLike<number>;
        const isMask = known.get(fn) === 'paintImageMaskXObjectRepeat';
        const [a, b, c, d] = isMask ? [n(1), n(2), n(3), n(4)] : [n(1), 0, 0, n(2)];
        for (let k = 0; k + 1 < places.length; k += 2)
          paint(times(state.m, [a, b, c, d, places[k] ?? 0, places[k + 1] ?? 0]), args[0]);
        break;
      }
      case 'paintImageMaskXObjectGroup':
        for (const image of args[0] as { transform: Matrix }[]) paint(times(state.m, image.transform), image);
        break;
      case 'paintInlineImageXObjectGroup':
        // Many small ones within one large one, of which each part would have to be cut out.
        for (const part of args[1] as { transform: Matrix }[]) paint(times(state.m, part.transform), null);
        break;
      case 'beginText':
        [text, line, at] = [SAME, [0, 0], [0, 0]];
        break;
      case 'setFont':
        set({ font: String(args[0]), size: n(1) });
        break;
      case 'setCharSpacing':
        set({ space: n(0) });
        break;
      case 'setWordSpacing':
        set({ wordSpace: n(0) });
        break;
      case 'setHScale':
        set({ wide: n(0) / 100 });
        break;
      case 'setTextRise':
        set({ rise: n(0) });
        break;
      case 'setTextRenderingMode':
        set({ isUnseen: n(0) === 3 || n(0) === 7 });
        break;
      case 'setLeading':
        set({ leading: -n(0) });
        break;
      case 'setLeadingMoveText':
        set({ leading: n(1) });
        goTo(n(0), n(1));
        break;
      case 'moveText':
        goTo(n(0), n(1));
        break;
      case 'nextLine':
        goTo(0, state.leading);
        break;
      case 'setTextMatrix':
        text = (Array.isArray(args[0]) || ArrayBuffer.isView(args[0]) ? args[0] : args) as unknown as Matrix;
        [line, at] = [
          [0, 0],
          [0, 0],
        ];
        break;
      case 'showText':
        write(args[0] as (Glyph | number | null)[]);
        break;
      default:
        // Clips, shades and the marks of a text draw nothing that a hand could have.
        break;
    }
  }
  return out;
}

/** How light one dot is, 0 to 255. What is not seen is as light as paper. */
export function lightOf({ width, kind, data }: Picture, x: number, y: number): number {
  if (kind === 1) return ((data[y * ((width + 7) >> 3) + (x >> 3)] ?? 0xff) >> (7 - (x & 7))) & 1 ? 255 : 0;
  const i = (y * width + x) * (kind === 2 ? 3 : 4);
  if (kind !== 2 && (data[i + 3] ?? 0) < 128) return 255;
  return ((data[i] ?? 255) * 3 + (data[i + 1] ?? 255) * 6 + (data[i + 2] ?? 255)) / 10;
}
/** How light a picture is at this point of the page. Null: it does not reach there. */
export function lightAt(picture: Picture, m: Matrix, x: number, y: number): number | null {
  const size = m[0] * m[3] - m[1] * m[2];
  if (size === 0) return null;
  const [dx, dy] = [x - m[4], y - m[5]];
  const [u, v] = [(m[3] * dx - m[2] * dy) / size, (m[0] * dy - m[1] * dx) / size];
  if (u < 0 || u >= 1 || v <= 0 || v > 1) return null;
  return lightOf(picture, Math.floor(u * picture.width), Math.floor((1 - v) * picture.height));
}
