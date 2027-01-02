import {
  CUT,
  type Figure,
  UNSPACED,
  type Usage,
  figuresAs,
  figuresOf,
  isFollowed,
  isLed,
  isSame,
} from './figures.ts';
import { type Passage, evened, passagesOf } from './page-text.ts';

/** Whether a quote or a number stands in the text of a page. Code compares; nobody judges what a sentence means. */
export interface Page {
  passages: readonly Passage[];
  /** Of each passage, in their order. They are looked for once, however many claims there are. */
  figures: readonly (readonly Figure[])[];
  /** Where each number stands, by its digits. */
  places: ReadonlyMap<string, readonly Place[]>;
  usage: Usage | null;
  /** How many figures and places were looked at so far, so that a test can hold it down. */
  looked: number;
}
interface Place {
  passage: Passage;
  figure: Figure;
}
export function pageOf(passages: readonly Passage[]): Page {
  const { figures, usage } = figuresOf(passages);
  const places = new Map<string, Place[]>();
  let looked = 0;
  for (const [i, passage] of passages.entries())
    for (const figure of figures[i] ?? []) {
      looked++;
      const place = { passage, figure };
      for (const digits of figure.readings) {
        const there = places.get(digits);
        if (there === undefined) places.set(digits, [place]);
        else there.push(place);
      }
    }
  return { passages, figures, places, usage, looked };
}

const FIRST = new RegExp(`^(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}]`, 'u');
const LAST = new RegExp(`(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}]$`, 'u');

/** Whether a word goes on from one text into the next. `sugar` is not what a page says of `sugar-free`, nor `can` of `can't`. */
function goesOn(before: string, b: string): boolean {
  if (before.endsWith(CUT) || b.startsWith(CUT)) return true;
  const a = before.slice(-3);
  return (
    (LAST.test(a) && (FIRST.test(b) || /^(?:'\p{L}|-[\p{L}\p{N}])/u.test(b))) ||
    (/[\p{L}\p{N}]-$/u.test(a) && FIRST.test(b))
  );
}

export interface Spot {
  passage: Passage;
  from: number;
  to: number;
  /** The numbers in it, as the page has them. */
  figures: readonly Figure[];
}

/** The first of them that ends after this place. */
function firstAfter(figures: readonly Figure[], at: number, page: Page): number {
  let [low, high] = [0, figures.length];
  while (low < high) {
    page.looked++;
    const mid = (low + high) >> 1;
    if ((figures[mid]?.end ?? 0) > at) high = mid;
    else low = mid + 1;
  }
  return low;
}
/** The figures of a quote, or null when its ends cut a word or a number in two: then something else is quoted. */
function wholeIn(page: Page, i: number, from: number, to: number): Figure[] | null {
  const [p, figures] = [page.passages[i] ?? '', page.figures[i] ?? []];
  if (goesOn(p.slice(Math.max(0, from - 3), from), p.slice(from, to))) return null;
  if (goesOn(p.slice(Math.max(from, to - 3), to), p.slice(to, to + 3))) return null;
  const inside: Figure[] = [];
  for (let n = firstAfter(figures, from, page); n < figures.length; n++) {
    const f = figures[n];
    if (f === undefined || f.start >= to) break;
    page.looked++;
    if (f.start < from || f.end > to || f.isCut) return null;
    if ((f.start === from && isLed(p, from)) || (f.end === to && isFollowed(p, to))) return null;
    inside.push(f);
  }
  return inside;
}

/** Where this quote stands, whole and in one passage. */
export function quoteIn(page: Page, quote: string): Spot | null {
  const [only, ...more] = passagesOf(quote);
  const words = only?.replace(/^"(.*)"$/, '$1') ?? '';
  if (words === '' || more.length > 0) return null;
  for (const [i, passage] of page.passages.entries())
    for (let from = passage.indexOf(words); from >= 0; from = passage.indexOf(words, from + words.length)) {
      page.looked++;
      const to = from + words.length;
      const figures = wholeIn(page, i, from, to);
      if (figures !== null) return { passage, from, to, figures };
    }
  return null;
}

/** It can be two numbers, and the page does not tell which. */
export interface Unclear {
  said: string;
  readings: readonly string[];
}
/** `not_one`: it is no single number. `as_part`: its digits stand there, with another sign or unit or inside a span. */
export type NumberFound = Spot | Unclear | 'not_one' | 'as_part' | 'absent';
/**
 * Where this number stands as a number of its own, with the words that it is given with: `900 g`, `about 40`. It is read
 * as the page writes numbers. `within`: only in the words that are quoted.
 */
export function numberIn(page: Page, number: string, within?: Spot): NumberFound {
  const text = evened(number);
  const [want, ...more] = figuresAs(text, page.usage);
  if (want === undefined || more.length > 0) return 'not_one';
  const [before, after] = [text.slice(0, want.start).trim(), text.slice(want.end).trim()];
  const places =
    within === undefined
      ? [...new Set(want.readings.flatMap((digits) => page.places.get(digits) ?? []))]
      : within.figures.map((figure) => ({ passage: within.passage, figure }));
  let isNear = false;
  for (const { passage, figure: f } of places) {
    page.looked++;
    if (!f.readings.some((r) => want.readings.includes(r))) continue;
    isNear = true;
    const same = isSame(f, want);
    if (same === 'no' || f.isPart !== want.isPart || f.isCut) continue;
    const left = passage.slice(Math.max(0, f.start - before.length - 4), f.start).trimEnd();
    const right = passage.slice(f.end, f.end + after.length + 4).trimStart();
    if (!left.endsWith(before) || !right.startsWith(after)) continue;
    const isCut =
      goesOn(left.slice(0, left.length - before.length), before) || goesOn(after, right.slice(after.length));
    if (isCut) continue;
    if (same === 'maybe') return { said: passage.slice(f.start, f.end), readings: f.readings };
    return { passage, from: f.start, to: f.end, figures: [f] };
  }
  return isNear ? 'as_part' : 'absent';
}

/** What of a claim its proof does not have. */
export type Unproved = { said: string } | Unclear;
/**
 * The first number of a claim that none of these figures of the page is: with the same unit and the same currency. The
 * claim is read as its own language writes numbers, and as the page does where that says nothing.
 */
export function unprovedNumber(claim: string, proof: readonly Figure[], page: Page): Unproved | null {
  const text = evened(claim);
  const { figures } = figuresOf([text], page.usage);
  for (const f of figures[0] ?? []) {
    const same = proof.map((x) => isSame(x, f));
    if (same.includes('yes')) continue;
    const said = text.slice(f.start, f.end);
    const other = proof[same.indexOf('maybe')];
    if (other === undefined) return { said };
    return { said, readings: f.readings.length > 1 ? f.readings : other.readings };
  }
  return null;
}

const ENDS = /[.!?](?=["')\]]* ["'(]?[^\p{Ll}\d ])|[。！？]/gu;
const NEAR = 300;
/** Words that turn a sentence, in the languages that are read most. */
const NO = new RegExp(
  '(?<![\\p{L}\\p{N}-])(?:not(?! (?:only|just|merely|least)\\b)|no(?!\\.? ?\\d)|never|none|nobody|nothing|neither|nor|cannot|' +
    'hardly|false|untrue|myth|denied|denies|refuted|debunked|' +
    'nicht|kein\\p{L}{0,2}|nie|niemals|nichts|pas|jamais|aucune?|non|nunca|jam[áa]s|ning[úu]n\\p{L}?|nessun\\p{L}?|não|nem|' +
    "niet|geen|nooit|ikke|inte|ingen|aldrig|aldri|değil|не|нет)(?![\\p{L}\\p{N}-])|n't(?!\\p{L})|" +
    'ない|ません|不是|没有|沒有|않|아니',
  'iu',
);
const saysNo = (text: string): boolean => NO.test(text);
/** Whether the sentence around it says no, and the claim does not. */
export function isTurned({ passage, from, to }: Spot, claim: string): boolean {
  const begin = Math.max(0, from - NEAR);
  const before = passage.slice(begin, from);
  // What the quote begins with tells whether the sentence before it is over.
  const ends = [...passage.slice(begin, from + 2).matchAll(ENDS)].map((m) => m.index + 1);
  const start = Math.max(0, ...ends.filter((at) => at <= before.length));
  // And it can end with the stop of its own sentence.
  const [end] = passage.slice(to - 1, to + NEAR).matchAll(ENDS);
  const after = passage.slice(to, end === undefined ? to + NEAR : to - 1 + end.index);
  const sentence = `${before.slice(start)}${passage.slice(from, to)}${after}`;
  return saysNo(sentence) && !saysNo(evened(claim));
}

const AROUND = 120;
const whole = (s: string): string => s.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
/** What stands around it, on one line, so that a "not" just before it is seen. A long quote is there with its two ends. */
export function around({ passage, from, to }: Spot): string {
  const [a, b] = [Math.max(0, from - AROUND), Math.min(passage.length, to + AROUND)];
  const middle = to - from > AROUND ? [from + AROUND / 2, to - AROUND / 2] : [];
  const text = [a, ...middle, b].reduce<string[]>(
    (all, at, i, places) => (i % 2 === 0 ? [...all, whole(passage.slice(at, places[i + 1]))] : all),
    [],
  );
  const said = text.join(' … ').replaceAll(CUT, '…');
  return `${a > 0 ? '…' : ''}${said}${b < passage.length ? '…' : ''}`;
}
