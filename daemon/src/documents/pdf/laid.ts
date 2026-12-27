import type { PageMark, Rect } from './marks.ts';
import { eachDrawn, openPdf } from './read.ts';

/** Why it cannot be said that a page shows all that it holds. Pages from 1. */
export interface Unsure {
  page: number;
  why: string;
}
/** A line with so many points may be letters that were drawn. A box and a rule have far fewer. */
const MANY_POINTS = 16;
/** Pairs of marks that are held against each other. A map would have more, and nobody can say what lies under it. */
const MOST_PAIRS = 20_000_000;
/** All paths of a page that the reader keeps. It leaves out what comes after them. */
const MOST_POINTS = 4_000_000;
/** What the reader draws and the marks do not name. */
const UNNAMED = ['shadingFill', 'paintSolidColorImageMask', 'rawFillPath'];

const DAMAGED = 'it is damaged';

/**
 * Whether something of these pages lies under something else, so that a picture of the page does not show it: a scan with a
 * box over it still holds what is under the box. One flat picture, and words that a reader gets, hide nothing.
 */
export async function laidOver(bytes: Buffer, from: number, to: number): Promise<Unsure[]> {
  const doc = await openPdf(bytes);
  const out: Unsure[] = [];
  const whole: number[] = [];
  for (let page = from; page <= Math.min(to, doc.count); page++) {
    await doc.unit(page - 1);
    const state = doc.emptyFor?.(page - 1);
    if (state === undefined) whole.push(page);
    else out.push({ page, why: state === 'garbled' ? 'its letters cannot be read' : DAMAGED });
  }
  await eachDrawn(bytes, whole, ({ page, marks, steps, isDamaged }) => {
    const why = isDamaged ? DAMAGED : whyUnsure(marks, steps);
    if (why !== null) out.push({ page, why });
  });
  return out.sort((a, b) => a.page - b.page);
}

const isApart = (a: Rect, b: Rect): boolean =>
  // Two that only touch share nothing.
  Math.min(a[2], b[2]) - Math.max(a[0], b[0]) <= 0.5 || Math.min(a[3], b[3]) - Math.max(a[1], b[1]) <= 0.5;

export function whyUnsure(marks: readonly PageMark[], steps: ReadonlySet<string>): string | null {
  if (marks.some((m) => m.on !== null)) return 'a remark, a stamp or a field lies over it';
  const pictures = marks.filter((m) => m.is === 'picture');
  if (pictures.length > 1) return 'it shows more than one picture';
  const points = marks.reduce((n, m) => n + (m.is === 'path' ? pointsOf(m) : 0), 0);
  if (points >= MOST_POINTS) return 'it has too many lines to look through';
  // Whatever could hold words that no reader gets: a picture, and letters that were drawn as lines.
  const under = marks.flatMap((m, i) =>
    m.is === 'picture' || (m.is === 'path' && pointsOf(m) > MANY_POINTS) ? [i] : [],
  );
  if (under.length === 0) return null;
  if (UNNAMED.some((name) => steps.has(name))) return 'a shade lies on it';
  if (under.length * marks.length > MOST_PAIRS) return 'it has too many lines to look through';
  for (const i of under) {
    const low = marks[i];
    for (let k = i + 1; k < marks.length; k++) {
      const top = marks[k];
      if (low === undefined || top === undefined || isApart(low.rect, top.rect)) continue;
      if (low.is === 'picture') return 'something is drawn over its picture';
      if (top.is === 'picture' || (top.is === 'path' && top.fill !== null && !isSameKind(top)))
        return 'something is drawn over its lines';
    }
  }
  return null;
}
type PathMark = Extract<PageMark, { is: 'path' }>;
const pointsOf = (m: PathMark): number => m.courses.reduce((n, c) => n + c.points.length / 2, 0);
/** One letter beside the other covers nothing. */
const isSameKind = (m: PathMark): boolean => pointsOf(m) > MANY_POINTS;
