import type { Printed } from './captions.ts';
import type { PageMark, Rect } from './marks.ts';
import { isEnd, isParty, marksIn, personAt } from '../signing.ts';
import { isInSpanish, isInvitation, isOffice, signPlace } from './owners-fields.ts';

/** Words of a page that say what belongs beside, above or below them. */
export interface Caption {
  text: string;
  rect: Rect;
  /** Null: it asks for something else than a signature. */
  asks: 'caption' | 'sentence' | null;
  /** It may be somebody's name, which stands below or above what they have signed and is no caption of it. */
  isName: boolean;
}
interface Rule {
  from: number;
  to: number;
  /** The height of a line along, and the place of one upright. */
  at: number;
}
/** A place for a signature that a mark stands at. `isSure`: no other caption may be meant as well. */
export interface PlaceNear {
  at: string;
  rect: Rect;
  isSure: boolean;
  /** The line to sign on stands above the caption, and what is below belongs to something else. */
  hasLineAbove: boolean;
  /** Points between the two in height. */
  high: number;
  /** The line to sign on stands empty before it or above it, so a name here is printed for whoever is to sign. */
  isPastLine: boolean;
}

/** As far as a signature stands above or below its caption, and before it, in points. */
const [FAR, BEFORE] = [60, 200];
/** The line of a signature stands so near above its caption. */
const ITS_LINE = 14;
/** Without a line that is drawn there, a signature begins at most so far behind the start of its caption. */
const WITHIN = 330;
/** A gap to the right counts less than one above or below, as captions stand before their place nearly everywhere. */
const TO_THE_RIGHT = 0.2;
/** What stands below a line's caption belongs to the next one, as long as there is one. */
const BELOW_A_LINE = 30;
/** Two captions are as near as each other within so many points. */
const ALIKE = 14;
/** As far as handwriting stands from the caption that it answers, and how long that one may be. */
const [NEXT_TO, LONGEST] = [20, 60];
const LEAST_RULE = 20;
/** The line behind a caption stands at the foot of its letters. */
const ON_THE_LINE = 6;
/** As far as a drawing stands from the word for a party. */
const LOOSE = 40;
const MOST_RULES = 5_000;

/** The lines of a form, out of what is drawn on its page. */
function rulesOf(marks: readonly PageMark[]): { along: Rule[]; upright: Rule[] } {
  const [along, upright]: [Rule[], Rule[]] = [[], []];
  for (const m of marks) {
    if (m.is !== 'path' || m.on !== null || along.length + upright.length > MOST_RULES) continue;
    for (const { points, isClosed } of m.courses) {
      const all = isClosed ? [...points, points[0] ?? 0, points[1] ?? 0] : points;
      for (let i = 2; i + 1 < all.length; i += 2) {
        const [x, y, a, b] = [all[i - 2] ?? 0, all[i - 1] ?? 0, all[i] ?? 0, all[i + 1] ?? 0];
        if (Math.abs(y - b) < 0.5 && Math.abs(x - a) >= LEAST_RULE)
          along.push({ from: Math.min(x, a), to: Math.max(x, a), at: y });
        else if (Math.abs(x - a) < 0.5 && Math.abs(y - b) >= LEAST_RULE / 2)
          upright.push({ from: Math.min(y, b), to: Math.max(y, b), at: x });
      }
    }
  }
  return { along, upright };
}
/** Whether a text is only a line to write on, and else its words with the line that stands among them cut away. */
function pieces(t: Printed): { text: string; rect: Rect; isLine: boolean }[] {
  const wide = (t.right - t.left) / Math.max(1, t.text.length);
  return [...t.text.matchAll(/_{3,}|(?:(?!_{3}).)+/gu)].flatMap((m) => {
    const text = m[0].trim();
    if (text === '') return [];
    const from = t.left + wide * (m.index + m[0].indexOf(text));
    const rect: Rect = [from, t.y, from + wide * text.length, t.y + t.height];
    return [{ text, rect, isLine: text.startsWith('___') }];
  });
}

/** What is printed on a page, and which place for a signature something on it stands at. */
export class Ground {
  readonly captions: readonly Caption[];
  readonly #along: readonly Rule[];
  readonly #upright: readonly Rule[];
  readonly #spans = new Map<Caption, readonly [number, number]>();

  constructor(texts: readonly Printed[], marks: readonly PageMark[]) {
    const isSpanish = isInSpanish(texts.map((t) => t.text));
    const all = texts.flatMap(pieces);
    const { along, upright } = rulesOf(marks);
    this.#along = [
      ...along,
      ...all.flatMap(({ isLine, rect: [from, at, to] }) => (isLine ? [{ from, to, at }] : [])),
    ];
    this.#upright = upright;
    this.captions = all.flatMap(({ text, rect, isLine }) => {
      if (isLine) return [];
      const asks = signPlace(text, isSpanish);
      // A cross and the number of a line ask for nothing.
      const isNone = asks === null && text.replaceAll(/\P{L}/gu, '').length < 3;
      return isNone ? [] : [{ text, rect, asks, isName: asks === null && isName(text) }];
    });
  }
  get places(): readonly Caption[] {
    return this.captions.filter((c) => c.asks !== null);
  }
  /** Words below or above which somebody may have signed, as `Tenant` and `Sincerely` are. */
  get loose(): readonly Caption[] {
    return this.captions.filter(isLoose);
  }

  /** The place for a signature that this stands at. Null: at none, or at the caption of something else. */
  at(mark: Rect): PlaceNear | null {
    let [own, other]: [{ c: Caption; far: number } | null, number] = [null, Infinity];
    for (const c of this.captions) {
      // Words that stand at a place are no caption of themselves.
      if (c.rect[0] === mark[0] && c.rect[1] === mark[1]) continue;
      const far = this.#gap(c, mark);
      if (far === null || (c.isName && mark[0] < c.rect[2])) continue;
      if (c.asks === null) other = Math.min(other, far);
      else if (own === null || far < own.far) own = { c, far };
    }
    if (own === null || own.far > other + ALIKE) return null;
    const { text, rect, asks } = own.c;
    return {
      ...{ at: text, rect, isSure: asks === 'caption' && own.far <= other },
      hasLineAbove: this.#lineOver(own.c) !== null && !this.#isInBox(own.c),
      high: Math.max(0, mark[1] - rect[3], rect[1] - mark[3]),
      isPastLine: this.#along.some(
        (r) =>
          Math.abs(r.at - rect[1]) < ON_THE_LINE &&
          r.from >= rect[0] &&
          (r.to <= mark[0] + 2 || (mark[3] <= r.at + 2 && r.from < mark[2] && r.to > mark[0])),
      ),
    };
  }
  /** The word for a party, or the end of a letter, that this stands at. Null: other words stand nearer. */
  looseAt(mark: Rect): Caption | null {
    let [own, least]: [Caption | null, number] = [null, Infinity];
    for (const c of this.captions) {
      const far = c.isName ? null : this.#gap(c, mark);
      if (far !== null && far < least) [own, least] = [c, far];
    }
    if (own === null || least > LOOSE || !isLoose(own)) return null;
    // Under a letter stands who has signed it, and a word for a party stands below the signature or before it.
    return isEnd(own.text) ? (mark[3] <= own.rect[1] + 4 ? own : null) : mark[3] > own.rect[1] ? own : null;
  }

  /** The words that ask for what stands here, whatever they ask for. Null: there are none right beside it. */
  nextTo(mark: Rect): string | null {
    const all = this.captions.flatMap((c) => {
      const far = c.isName || c.text.length > LONGEST ? null : this.#gap(c, mark);
      return far === null || far > NEXT_TO ? [] : [{ c, far }];
    });
    return all.sort((x, y) => x.far - y.far)[0]?.c.text ?? null;
  }

  /** The part of the page around such words in which a signature for them can stand. */
  around({ rect: [left, bottom, , top] }: Caption, page: Rect): Rect {
    return [
      Math.max(page[0], left - BEFORE),
      Math.max(page[1], bottom - FAR),
      page[2],
      Math.min(page[3], top + FAR),
    ];
  }

  /** How far it stands from the caption on the side where it is. Null: too far, or behind another caption. */
  #gap(c: Caption, [l, b, r, t]: Rect): number | null {
    const [left, bottom, right, top] = c.rect;
    const all: number[] = [];
    if (b <= top + 12 && t >= bottom - 4) {
      if (l < right && r > left) all.push(b > top ? b - top : 0);
      else if (l >= right && !this.#isBetween(c, right, l)) all.push((l - right) * TO_THE_RIGHT);
      else if (r <= left && left - r < BEFORE && !this.#isBetween(c, r, left)) all.push(10 + (left - r) / 2);
    }
    const [from, to] = this.#spanOf(c);
    if (l < to && r > from) {
      if (b >= top - 4 && b - top <= FAR) all.push(Math.max(0, b - top));
      if (t <= bottom + 4 && bottom - t <= FAR)
        all.push(
          Math.max(0, bottom - t) + (this.#lineOver(c) === null || this.#isInBox(c) ? 0 : BELOW_A_LINE),
        );
    }
    return all.length === 0 ? null : Math.min(...all);
  }
  /** Another caption in the same line between these two places. */
  #isBetween(c: Caption, from: number, to: number): boolean {
    return this.captions.some((x) => x !== c && isInLine(x, c) && x.rect[0] >= from - 1 && x.rect[0] < to);
  }
  /** The line to sign on, which stands right above its caption. */
  #lineOver({ rect: [left, , right, top] }: Caption): Rule | null {
    const over = this.#along.filter(
      (r) =>
        r.at >= top - 3 &&
        r.at <= top + ITS_LINE &&
        Math.min(r.to, right) - Math.max(r.from, left) > (right - left) / 2,
    );
    return over.sort((x, y) => x.at - y.at)[0] ?? null;
  }
  /** Whether it stands at the top of a box, whose sides go on below it. */
  #isInBox(c: Caption): boolean {
    const line = this.#lineOver(c);
    return (
      line !== null &&
      this.#upright.some(
        (u) =>
          (Math.abs(u.at - line.from) < 3 || Math.abs(u.at - line.to) < 3) &&
          u.from < c.rect[1] - 4 &&
          u.to > c.rect[1],
      )
    );
  }
  /** From where to where a signature above or below it may stand: as far as its line, and up to the next caption. */
  #spanOf(c: Caption): readonly [number, number] {
    const known = this.#spans.get(c);
    if (known !== undefined) return known;
    const [left, , right] = c.rect;
    const line = this.#lineOver(c);
    const beside = this.captions.filter((x) => x !== c && isInLine(x, c));
    const [before, behind] = [
      Math.max(-Infinity, ...beside.filter((x) => x.rect[2] <= left + 1).map((x) => x.rect[2])),
      Math.min(Infinity, ...beside.filter((x) => x.rect[0] >= right - 1).map((x) => x.rect[0])),
    ];
    const span = [
      Math.max(before, Math.min(left - 10, line?.from ?? Infinity)),
      Math.min(behind, Math.max(right, line?.to ?? left + WITHIN)),
    ] as const;
    this.#spans.set(c, span);
    return span;
  }
}
const isInLine = (x: Caption, c: Caption): boolean => Math.abs(x.rect[1] - c.rect[1]) < c.rect[3] - c.rect[1];
/** Whether it names somebody, or says that somebody has signed. */
const isName = (text: string): boolean =>
  marksIn(text).length > 0 ||
  (personAt(text)?.isAlone === true && !isOffice(text) && !isInvitation(text) && /\s/.test(text));
const isLoose = (c: Caption): boolean => c.asks === null && (isParty(c.text) || isEnd(c.text));
