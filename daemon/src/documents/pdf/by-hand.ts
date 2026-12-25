import type { Annotation, Any } from './fields.ts';
import { type Printed, printed } from './captions.ts';
import {
  type LettersMark,
  type PageMark,
  type PathMark,
  type Picture,
  type PictureMark,
  type Rect,
  around,
} from './marks.ts';
import { Ground, type PlaceNear } from './near.ts';
import {
  type OwnersPlace,
  isInvitation,
  isOffice,
  isPlainlySigned,
  isSignedAs,
  namedBy,
  signPlace,
  signsWith,
  whoIn,
} from './owners-fields.ts';
import { type Looks, blotsIn, groups, looksOf, strokesOf } from './strokes.ts';

/** A signature that is part of the page itself, or of a picture on it. No change can stand below it (R-548). */
export interface PartOfPage {
  page: number;
  at: string;
  text: string;
  rect: Rect;
}
/** Something near a place for a signature that code cannot judge. The owner sees it at a glance. */
export interface Doubt extends PartOfPage {
  /** `page`: the whole page is a picture. `over`: somebody has laid it over the page. `field`: it stands in a field. */
  why: 'letters' | 'drawn' | 'page' | 'over' | 'field';
}
/** What the look of a field or a remark shows beside its frame. */
export interface Look {
  isDrawn: boolean;
  text: string;
}
export interface Judged {
  sure: PartOfPage[];
  doubts: Doubt[];
  looks: Map<string, Look>;
}

export type PictureOf = (given: unknown) => Promise<Picture | null>;
export interface PageGiven {
  page: number;
  view: Rect;
  items: readonly Any[];
  over: readonly Annotation[];
  owners: ReadonlyMap<string, OwnersPlace>;
}
/** Whether a page has anything for which its drawing has to be looked at. */
export function hasToLook({ items, over, owners }: PageGiven): boolean {
  const texts = printed(items);
  return (
    [...owners.values()].some((o) => o.part === 'signature') ||
    over.some((a) => a.subtype !== 'Widget' && a.subtype !== 'Link') ||
    lettersOf(texts) < FEW_LETTERS ||
    texts.some((t) => signPlace(t.text, true) !== null || isSignedAs(`${t.text} Xx`))
  );
}
const lettersOf = (texts: readonly Printed[]): number =>
  texts.reduce((n, t) => n + t.text.replaceAll(/\P{L}/gu, '').length, 0);
/** A page with fewer letters has no text to speak of, and what its picture says nobody knows here. */
const FEW_LETTERS = 20;
/** What the edge of a field takes, in points. */
const EDGE = 2;
/** Something drawn that is higher is a picture of the page and no signature. */
const TALLEST = 150;
/** A picture that is larger is a page that somebody has scanned. */
const [LARGE_WIDE, LARGE_HIGH] = [400, 200];

interface Place {
  at: string;
  rect: Rect;
  isSure: boolean;
}

/** Looks at one page for signatures that are part of it, on all sides of each caption that asks for one. */
export async function judgePage(
  o: PageGiven,
  marks: readonly PageMark[],
  pictureOf: PictureOf,
): Promise<Judged> {
  const { page, view, items, over, owners } = o;
  const texts = printed(items);
  const ground = new Ground(texts, marks);
  const [sure, doubts]: [PartOfPage[], Doubt[]] = [[], []];
  const fields = over.flatMap((a): (Place & { isSign: boolean })[] => {
    if (a.subtype !== 'Widget') return [];
    const place = owners.get(a.fieldName ?? '');
    return [{ at: place?.at ?? '', rect: inner(a.rect), isSure: true, isSign: place?.part === 'signature' }];
  });
  const placeOf = (rect: Rect): Place | null => {
    const field = fields.find((f) => share(rect, f.rect) > 0.3);
    if (field !== undefined) return field.isSign ? field : null;
    const near: PlaceNear | null = ground.at(rect);
    return near;
  };
  const tell = (place: Place, looks: Looks, rect: Rect): void => {
    const found = { page, at: place.at, text: '', rect };
    if (looks === 'writing' && place.isSure) sure.push(found);
    else if (looks !== null) doubts.push({ ...found, why: 'drawn' });
  };

  lettersIn(o, texts, ground, fields, (is, found) => {
    if (is === 'sure') sure.push(found);
    else doubts.push({ ...found, why: 'letters' });
  });
  const own = marks.filter((m) => m.on === null);
  if (fields.some((f) => f.isSign) || ground.places.length > 0) {
    const strokes = strokesOf(own.filter((m): m is PathMark => m.is === 'path')).filter(
      (s) => s.rect[3] - s.rect[1] <= TALLEST,
    );
    const near = strokes.filter((s) => placeOf(s.rect) !== null);
    for (const group of groups(near)) {
      const rect = around(group.map((s) => s.rect));
      const place = placeOf(rect) ?? placeOf((group[0] ?? { rect }).rect);
      if (place !== null) tell(place, looksOf(group), rect);
    }
  }
  const pictures = own.filter((m): m is PictureMark => m.is === 'picture' && m.ink < PAPER);
  for (const m of pictures) {
    const [left, bottom, right, top] = m.rect;
    if (right - left <= LARGE_WIDE && top - bottom <= LARGE_HIGH) {
      const place = right - left < LEAST || top - bottom < LEAST ? null : placeOf(m.rect);
      if (place === null) continue;
      const picture = m.given === null ? null : await pictureOf(m.given);
      const all = picture === null ? null : blotsIn(picture, m.matrix, m.rect);
      const looks = all === null || all.length === 0 ? null : looksTogether(all);
      if (picture === null) tell(place, 'unclear', m.rect);
      else if (looks !== null) tell(placeOf(around((all ?? []).map((b) => b.rect))) ?? place, looks, m.rect);
      continue;
    }
    const windows = [
      ...fields.flatMap((f) => (f.isSign ? [f.rect] : [])),
      ...ground.places.map((c) => ground.around(c, view)),
    ].filter((w) => meets(w, m.rect));
    if (windows.length === 0) continue;
    const picture = await pictureOf(m.given);
    if (picture === null) {
      const [first] = windows;
      if (first !== undefined)
        doubts.push({ page, at: ground.places[0]?.text ?? '', text: '', rect: first, why: 'drawn' });
      continue;
    }
    const words = texts.map((t): Rect => [t.left - 1, t.y - t.height / 3, t.right + 1, t.y + t.height + 1]);
    for (const w of windows)
      for (const group of groups(blotsIn(picture, m.matrix, w, words))) {
        const rect = around(group.map((b) => b.rect));
        const place = rect[2] - rect[0] < LEAST ? null : placeOf(rect);
        if (place !== null) tell(place, looksTogether(group), rect);
      }
  }
  const isPicture =
    lettersOf(texts) < FEW_LETTERS &&
    pictures.some((m) => sizeOf(m.rect) > sizeOf(view) / 2 || m.rect[3] - m.rect[1] > LARGE_HIGH);
  if (isPicture && sure.length === 0) doubts.push({ page, at: '', text: '', rect: view, why: 'page' });
  return { sure: oneEach(sure), doubts: oneEach(doubts), looks: await looksIn(marks, over, pictureOf) };
}
/** Smaller pieces of a picture are specks, in points. */
const LEAST = 6;
/** Lighter than this nothing is seen on paper. */
const PAPER = 235;
const inner = ([left = 0, bottom = 0, right = 0, top = 0]: readonly number[]): Rect => [
  ...([left + EDGE, bottom + EDGE, right - EDGE, top - EDGE] as const),
];
const sizeOf = ([l, b, r, t]: Rect): number => Math.max(0, r - l) * Math.max(0, t - b);
/** How much of the smaller one lies on the other. A line without any height counts by its length. */
export function share(a: readonly number[], b: readonly number[]): number {
  const [[l1 = 0, b1 = 0, r1 = 0, t1 = 0], [l2 = 0, b2 = 0, r2 = 0, t2 = 0]] = [a, b];
  const of = (from: number, to: number, f: number, t: number): number => {
    const least = Math.min(to - from, t - f);
    const both = Math.min(to, t) - Math.max(from, f);
    return least < 0.5 ? (both >= 0 ? 1 : 0) : Math.max(0, both) / least;
  };
  return of(l1, r1, l2, r2) * of(b1, t1, b2, t2);
}
const meets = ([l, b, r, t]: Rect, [l2, b2, r2, t2]: Rect): boolean => l < r2 && r > l2 && b < t2 && t > b2;
const looksTogether = (all: readonly { looks: Exclude<Looks, null> }[]): Looks =>
  all.some((b) => b.looks === 'writing') ? 'writing' : 'unclear';
/** One place is named once. */
const oneEach = <T extends PartOfPage>(all: readonly T[]): T[] =>
  all.filter((x, i) => all.findIndex((y) => y.at === x.at && share(x.rect, y.rect) >= 0 && near(x, y)) === i);
const near = (x: PartOfPage, y: PartOfPage): boolean =>
  Math.abs(x.rect[1] - y.rect[1]) < 40 && Math.abs(x.rect[0] - y.rect[0]) < 300;

/** The words of a page that somebody has signed with, or may have. */
function lettersIn(
  { page }: PageGiven,
  texts: readonly Printed[],
  ground: Ground,
  fields: readonly (Place & { isSign: boolean })[],
  tell: (is: 'sure' | 'unclear', found: PartOfPage) => void,
): void {
  const rectOfText = (t: Printed): Rect => [t.left, t.y, t.right, t.y + t.height];
  for (const [i, t] of texts.entries()) {
    const rect = rectOfText(t);
    const below = texts[i + 1];
    // A program writes the name into the next line where the field is narrow.
    const whole =
      isSignedAs(`${t.text} Xx`) &&
      !/\p{L}\s*:?\s+\p{Lu}/u.test(t.text) &&
      below !== undefined &&
      isRightBelow(below, t)
        ? `${t.text} ${below.text}`
        : t.text;
    const field = fields.find((f) => f.isSign && share(rect, f.rect) > 0.5);
    if (namedBy(whole) !== null) {
      const isSure = isPlainlySigned(whole) || field !== undefined;
      tell(isSure ? 'sure' : 'unclear', { page, at: field?.at ?? '', text: whole, rect });
      continue;
    }
    // `Page 7` and `Section 9` stand in the head of a page.
    const isAnyText = /\p{L}/u.test(t.text) && t.text.length <= LONGEST && !/^\p{L}+\s\d{1,3}$/u.test(t.text);
    if (field !== undefined) {
      if (isAnyText && !isInvitation(t.text) && !isOffice(t.text) && signPlace(t.text, true) === null)
        tell('unclear', { page, at: field.at, text: t.text, rect });
      continue;
    }
    const [, words = '', rest = ''] = /^([^:]{3,60}?):\s*(\S.*)$/u.exec(t.text) ?? [];
    if (rest !== '' && signPlace(words, true) === 'caption') {
      const who = namedBy(rest);
      if (who !== null || mayBeName(rest))
        tell(who === null ? 'unclear' : 'sure', { page, at: words, text: rest, rect });
      continue;
    }
    if (
      signPlace(t.text, true) !== null ||
      !isAnyText ||
      signsWith(t.text, true) === null ||
      isOffice(t.text)
    )
      continue;
    const place = ground.at(rect);
    if (place?.isSure === true && (isRightAt(rect, place.rect) || isNameBelow(t, rect, place)))
      tell('unclear', { page, at: place.at, text: t.text, rect });
  }
}
/** A signature in letters is short. */
const LONGEST = 60;
/** What stands behind the colon of a caption: a name also in small letters, or initials. */
const mayBeName = (text: string): boolean =>
  signsWith(text, true) !== null ||
  (/^[\p{L}.'\u2019-]+(\s[\p{L}.'\u2019-]+){0,2}$/u.test(text) && !isOffice(text) && !isInvitation(text));
const isRightBelow = (t: Printed, over: Printed): boolean =>
  over.y - t.y > 0 &&
  over.y - t.y < over.height * 2 &&
  Math.abs(t.left - over.left) < 20 &&
  whoIn(t.text) !== null;
/**
 * A whole name in the line below its caption. Somebody has signed with it, or it is printed for whoever is to sign. Where
 * the line to sign on stands above the caption, it is printed.
 */
const isNameBelow = (t: Printed, [left, , , top]: Rect, { rect, hasLineAbove }: PlaceNear): boolean =>
  !hasLineAbove &&
  signsWith(t.text, true) === 'name' &&
  top <= rect[1] + 4 &&
  rect[1] - top < 22 &&
  Math.abs(left - rect[0]) < 60;
/** Letters stand in the line of their caption, or in the one above it. */
const isRightAt = ([, b, , t]: Rect, [, bottom, , top]: Rect): boolean => b < top + 22 && t > bottom;

/** What the looks of fields and remarks show. */
async function looksIn(
  marks: readonly PageMark[],
  over: readonly Annotation[],
  pictureOf: PictureOf,
): Promise<Map<string, Look>> {
  const out = new Map<string, Look>();
  const by = Map.groupBy(marks, (m) => m.on);
  for (const { id } of over) {
    const own = by.get(id ?? '') ?? [];
    if (id === undefined || own.length === 0) continue;
    const text = own
      .filter((m): m is LettersMark => m.is === 'letters')
      .map((m) => m.text)
      .join(' ');
    let isDrawn = looksOf(strokesOf(own.filter((m): m is PathMark => m.is === 'path'))) !== null;
    for (const m of own) {
      if (isDrawn || m.is !== 'picture') continue;
      const picture = m.given === null ? null : await pictureOf(m.given);
      isDrawn = picture === null || blotsIn(picture, m.matrix, m.rect).length > 0;
    }
    out.set(id, { isDrawn, text: text.trim() });
  }
  return out;
}
