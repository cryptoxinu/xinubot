import {
  type Course,
  type Matrix,
  type PathMark,
  type Picture,
  type Rect,
  lightAt,
  rectOf,
} from './marks.ts';

/**
 * What something drawn looks like. `writing`: a hand has drawn it. `unclear`: it may be a mark by hand, and may as well be
 * a sign or a letter that is printed. Null: a line, a frame, a circle for a seal or a speck.
 */
export type Looks = 'writing' | 'unclear' | null;

/** Lines whose ends lie so near to each other belong together, in points. Pens write many short ones in a row. */
const JOINT = 0.6;
/** One look at a line for each point of its way. Finer steps say nothing about its course but how a pen trembles. */
const STEP = 1;
/** Turns of a line in all, from which on it is writing: one and a half times around. A frame turns once. */
const TURNS = 3 * Math.PI;
/** Each stroke beside the first counts as so much of a turn. */
const OF_STROKE = Math.PI / 2;
/** The least size of a mark by hand, and the largest one of a printed letter, in points. */
const [WIDE, HIGH, LETTER] = [6, 3, 14];
/** How far a step may lean and still run along or upright. */
const LEAN = 0.09;
/** The outline of a stroke of a pen is thin. */
const THIN = 3;

/** Lines whose pieces were written one after the other, each from where the last one has ended. */
export function chained(all: readonly Course[]): Course[] {
  const out: Course[] = [];
  for (const { points, isClosed } of all) {
    const last = out.at(-1);
    const [x = 0, y = 0] = last?.points.slice(-2) ?? [];
    const isNext =
      last !== undefined && !last.isClosed && Math.hypot((points[0] ?? 0) - x, (points[1] ?? 0) - y) <= JOINT;
    if (!isNext) out.push({ points: [...points], isClosed });
    else {
      for (const n of points) last.points.push(n);
      last.isClosed = isClosed;
    }
  }
  return out;
}
/** The same line with a point after each step of its way, and with its end. */
function evenly({ points, isClosed }: Course): number[] {
  const all = isClosed ? [...points, points[0] ?? 0, points[1] ?? 0] : points;
  let [x, y] = [all[0] ?? 0, all[1] ?? 0];
  const out = [x, y];
  for (let i = 2; i + 1 < all.length; i += 2) {
    const [tx, ty] = [all[i] ?? 0, all[i + 1] ?? 0];
    for (let far = Math.hypot(tx - x, ty - y); far >= STEP; far = Math.hypot(tx - x, ty - y)) {
      x += ((tx - x) * STEP) / far;
      y += ((ty - y) * STEP) / far;
      out.push(x, y);
    }
  }
  const [tx, ty] = [all.at(-2) ?? 0, all.at(-1) ?? 0];
  if (Math.hypot(tx - x, ty - y) > STEP / 4) out.push(tx, ty);
  return out;
}
interface Shape {
  rect: Rect;
  /** All its turns, whichever way they go, and what they add up to. */
  turned: number;
  sum: number;
  /** The share of its way that runs along or upright. */
  straight: number;
  isRound: boolean;
}
function shapeOf(course: Course): Shape {
  const points = evenly(course);
  const steps: number[] = [];
  let straight = 0;
  for (let i = 2; i + 1 < points.length; i += 2) {
    const [dx, dy] = [(points[i] ?? 0) - (points[i - 2] ?? 0), (points[i + 1] ?? 0) - (points[i - 1] ?? 0)];
    steps.push(Math.atan2(dy, dx));
    if (Math.min(Math.abs(dx), Math.abs(dy)) <= LEAN * Math.hypot(dx, dy)) straight++;
  }
  const isBack =
    course.isClosed ||
    Math.hypot((points[0] ?? 0) - (points.at(-2) ?? 0), (points[1] ?? 0) - (points.at(-1) ?? 0)) < 2 * STEP;
  let [turned, sum] = [0, 0];
  for (let i = 1; i < steps.length + (isBack ? 1 : 0); i++) {
    const by = (steps[i % steps.length] ?? 0) - (steps[i - 1] ?? 0);
    const turn = Math.atan2(Math.sin(by), Math.cos(by));
    turned += Math.abs(turn);
    sum += turn;
  }
  // Around once and never the other way: a circle, or a frame, also one with round corners.
  const isRound = isBack && Math.abs(Math.abs(sum) - 2 * Math.PI) < 0.5 && turned < 2 * Math.PI + 1.2;
  return {
    ...{ rect: rectOf(course.points), turned, sum, isRound },
    straight: steps.length === 0 ? 1 : straight / steps.length,
  };
}
/** Whether it is a rule, a frame or a circle of the form. */
const isPrint = ({ straight, isRound }: Shape): boolean => straight > 0.92 || isRound;

const areaOf = ({ points }: Course): number => {
  let sum = 0;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const j = (i + 2) % points.length;
    sum += (points[i] ?? 0) * (points[j + 1] ?? 0) - (points[j] ?? 0) * (points[i + 1] ?? 0);
  }
  return Math.abs(sum) / 2;
};
const wayOf = ({ points }: Course): number => {
  let way = 0;
  for (let i = 2; i + 1 < points.length; i += 2)
    way += Math.hypot((points[i] ?? 0) - (points[i - 2] ?? 0), (points[i + 1] ?? 0) - (points[i - 1] ?? 0));
  return way;
};
export interface Stroke {
  rect: Rect;
  shape: Shape;
  /** What is filled may be a printed sign as well, but for a long thin one. */
  mayBeSign: boolean;
}
/** Lighter than this nothing is seen on paper. */
const PAPER = 235;
/** The strokes of paths that no form prints as a line, a frame or a circle. */
export function strokesOf(paths: readonly PathMark[]): Stroke[] {
  const seen = paths.filter((p) => Math.min(p.fill ?? 255, p.stroke ?? 255) < PAPER);
  const drawn = chained(seen.flatMap((p) => (p.stroke === null ? [] : p.courses)));
  const filled = seen.flatMap((p) => (p.stroke === null ? p.courses : []));
  const strokes = (all: readonly Course[], isFilled: boolean): Stroke[] =>
    all.flatMap((c) => {
      const shape = shapeOf(c);
      if (isPrint(shape)) return [];
      const [left, bottom, right, top] = shape.rect;
      const isLong = right - left > LETTER || top - bottom > LETTER;
      const isThin = (2 * areaOf(c)) / Math.max(1, wayOf(c)) < THIN;
      return [{ rect: shape.rect, shape, mayBeSign: isFilled && !(isLong && isThin) }];
    });
  return [...strokes(drawn, false), ...strokes(filled, true)];
}
/** What some strokes look like together. */
export function looksOf(all: readonly Stroke[]): Looks {
  if (all.length === 0) return null;
  const [left, bottom, right, top] = rectOf(all.flatMap((s) => [...s.rect]));
  const [wide, high] = [right - left, top - bottom];
  if (wide < HIGH && high < HIGH) return null;
  const turned = all.reduce((sum, s) => sum + s.shape.turned, 0) + (all.length - 1) * OF_STROKE;
  // A star or a sun around a seal is as wide as it is high.
  const [one] = all;
  const isSeal =
    all.length === 1 &&
    one !== undefined &&
    Math.abs(one.shape.sum) > Math.PI &&
    Math.abs(wide / high - 1) < 0.2;
  const isWriting = turned >= TURNS && wide >= WIDE && high >= HIGH && !isSeal;
  return isWriting && all.some((s) => !s.mayBeSign) ? 'writing' : 'unclear';
}

/** What touches or nearly does, as the strokes of one signature. */
const NEAR = 6;
export function groups<T extends { rect: Rect }>(all: readonly T[]): T[][] {
  const open = [...all];
  const out: T[][] = [];
  while (open.length > 0) {
    const group = [open.pop() as T];
    for (let i = 0; i < group.length; i++) {
      const [left, bottom, right, top] = (group[i] as T).rect;
      for (let j = open.length - 1; j >= 0; j--) {
        const [l, b, r, t] = (open[j] as T).rect;
        if (l < right + NEAR && r > left - NEAR && b < top + NEAR && t > bottom - NEAR)
          group.push(...open.splice(j, 1));
      }
    }
    out.push(group);
  }
  return out;
}

/** Dots for each point when a picture is looked at, and how long a dark line in it is a rule of the form, in points. */
const [DOTS, RULE] = [2, 40];
/** A piece of dark dots in a picture that hang together. */
export interface Blot {
  rect: Rect;
  looks: Exclude<Looks, null>;
  /** How much of it is dark, in square points. */
  dark: number;
}
/** What is dark in this part of a page's picture, without rules, and without what lies on `but`. */
export function blotsIn(picture: Picture, m: Matrix, within: Rect, but: readonly Rect[] = []): Blot[] {
  const [left, bottom, right, top] = within;
  const [wide, high] = [Math.floor((right - left) * DOTS), Math.floor((top - bottom) * DOTS)];
  if (wide < 1 || high < 1) return [];
  const light = new Uint8Array(wide * high).fill(255);
  const counts = new Uint32Array(256);
  for (let row = 0; row < high; row++)
    for (let col = 0; col < wide; col++) {
      const is = lightAt(picture, m, left + (col + 0.5) / DOTS, bottom + (row + 0.5) / DOTS);
      if (is === null) continue;
      const level = Math.min(255, Math.max(0, Math.round(is)));
      light[row * wide + col] = level;
      counts[level] = (counts[level] ?? 0) + 1;
    }
  // Paper is what most of it is, also where a scanner has made it grey.
  const all = counts.reduce((a, b) => a + b, 0);
  if (all === 0) return [];
  let [paper, n] = [0, 0];
  while (n < all / 2) n += counts[paper++] ?? 0;
  const dark = light.map((is) => (is < paper * 0.7 ? 1 : 0));
  for (const [l, b, r, t] of but) {
    const [from, to] = [
      Math.max(0, Math.floor((l - left) * DOTS)),
      Math.min(wide, Math.ceil((r - left) * DOTS)),
    ];
    for (
      let row = Math.max(0, Math.floor((b - bottom) * DOTS));
      row < Math.min(high, (t - bottom) * DOTS);
      row++
    )
      if (to > from) dark.fill(0, row * wide + from, row * wide + to);
  }
  const rules: number[] = [];
  const sweep = (lines: number, length: number, dot: (line: number, i: number) => number): void => {
    for (let line = 0; line < lines; line++)
      for (let [i, from] = [0, 0]; i <= length; i++)
        if (i === length || dark[dot(line, i)] !== 1) {
          if (i - from >= RULE * DOTS) for (let k = from; k < i; k++) rules.push(dot(line, k));
          from = i + 1;
        }
  };
  sweep(high, wide, (row, col) => row * wide + col);
  sweep(wide, high, (col, row) => row * wide + col);
  for (const i of rules) dark[i] = 0;
  const out: Blot[] = [];
  for (let i = 0; i < dark.length; i++) {
    if (dark[i] !== 1) continue;
    dark[i] = 2;
    const piece = [i];
    let [l, b, r, t] = [wide, high, 0, 0];
    for (let k = 0; k < piece.length; k++) {
      const at = piece[k] as number;
      const [col, row] = [at % wide, Math.floor(at / wide)];
      [l, r, b, t] = [Math.min(l, col), Math.max(r, col), Math.min(b, row), Math.max(t, row)];
      // A thin line may have a gap of one dot.
      for (let y = Math.max(0, row - 2); y <= Math.min(high - 1, row + 2); y++)
        for (let x = Math.max(0, col - 2); x <= Math.min(wide - 1, col + 2); x++)
          if (dark[y * wide + x] === 1) {
            dark[y * wide + x] = 2;
            piece.push(y * wide + x);
          }
    }
    const looks = looksOfBlot(piece, wide, [l, b, r, t]);
    if (looks !== null)
      out.push({
        looks,
        dark: piece.length / DOTS ** 2,
        rect: [left + l / DOTS, bottom + b / DOTS, left + (r + 1) / DOTS, bottom + (t + 1) / DOTS],
      });
  }
  return out;
}
function looksOfBlot(piece: readonly number[], across: number, [l, b, r, t]: Rect): Looks {
  const [wide, high] = [(r - l + 1) / DOTS, (t - b + 1) / DOTS];
  // Specks and the dots of a line.
  if ((wide < HIGH && high < HIGH) || high <= 1.5 || wide <= 1.5) return null;
  const isAtEdge = (i: number): boolean => {
    const [col, row] = [i % across, Math.floor(i / across)];
    return Math.min(col - l, r - col, row - b, t - row) < 1.5 * DOTS;
  };
  // A box to tick.
  if (wide > 5 && high > 5 && piece.filter(isAtEdge).length > 0.9 * piece.length) return null;
  const isLarge = wide >= LETTER || high >= LETTER * 0.8;
  const isSolid = piece.length > 0.5 * (r - l + 1) * (t - b + 1);
  if (isLarge && isSolid) return wide > 3 * LETTER || high > 3 * LETTER ? null : 'unclear';
  const isRing = high >= LETTER && Math.abs(wide / high - 1) < 0.25;
  return isLarge && !isRing ? 'writing' : 'unclear';
}
/** A code to scan, a seal and a stamp are as wide as high and dark all over, and handwriting is mostly paper. */
export function looksTogether(all: readonly Blot[]): Looks {
  if (all.length === 0) return null;
  const [left, bottom, right, top] = rectOf(all.flatMap((b) => [...b.rect]));
  const [wide, high] = [right - left, top - bottom];
  const isDense = all.reduce((sum, b) => sum + b.dark, 0) > DENSE * wide * high;
  const isSquare = Math.min(wide, high) >= LETTER && Math.max(wide, high) < 1.7 * Math.min(wide, high);
  return all.some((b) => b.looks === 'writing') && !(isDense && isSquare) ? 'writing' : 'unclear';
}
const DENSE = 0.3;
