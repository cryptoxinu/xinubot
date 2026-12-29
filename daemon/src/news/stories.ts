import { sha256Hex } from '@xinu/proto/signing';
import { plain, stem } from '../skills/find.ts';

/** One thing that was reported, as one feed tells it. */
export interface Told {
  title: string;
  summary: string;
  /** The address of the feed. */
  feed: string;
  url?: string;
  at?: number;
}

export const shortOf = (name: string): string =>
  Buffer.from(sha256Hex(name), 'hex').toString('base64url').slice(0, 11);

/** What a site adds to an address to count its visitors. The page behind it is the same one. */
const COUNTS = /^(?:utm_\w+|fbclid|gclid|mc_[ce]id|ref|cmpid|ncid|at_\w+|ns_\w+)$/i;
/** One spelling for the same page. It is compared and never opened. */
export function pageOf(url: string): string {
  const u = URL.parse(url);
  if (u === null) return url;
  const kept = [...u.searchParams].filter(([k]) => !COUNTS.test(k));
  const asked = kept.length === 0 ? '' : `?${new URLSearchParams(kept).toString()}`;
  return `${u.hostname.replace(/^(?:www|m|amp)\./, '')}${u.port}${u.pathname.replace(/\/+$/, '')}${asked}`;
}

/** Words that stand in the title of anything. */
const COMMON = new Set(
  (
    'a an the and or but of in on at to for from by with as is are was be been has have had will would can could may ' +
    'its it this that these those after before over under into out up down new says said how why what when who here ' +
    'more most first last now than about against amid der die das und oder ein eine im in am zu fur mit von auf ist ' +
    'sind nach vor neu neue wie was le la les un une des du de et en au aux pour par sur est el los las una y del por con'
  ).split(' '),
);
const NUMBER = /^\d[\d.,]*$/;
const GROUPS = /[.,](?=\d{3}(?:\D|$))/g;
const cutter = new Intl.Segmenter('und', { granularity: 'word' });
/** The words that say what it is about, in the form in which two are held against each other. */
export function wordsOfTitle(title: string, but: ReadonlySet<string>): Set<string> {
  const words = [...cutter.segment(plain(title))].flatMap((w) => (w.isWordLike === true ? [w.segment] : []));
  // 40,000 and 40000 are one number.
  const said = words
    .filter((w) => !COMMON.has(w))
    .map((w) => (NUMBER.test(w) ? w.replaceAll(GROUPS, '') : stem(w)));
  return new Set(said.filter((w) => !but.has(w)));
}
/** The words of the subject stand in every title that is found for it, and say nothing of which story it is. */
export const wordsOfSubject = (texts: readonly string[]): Set<string> =>
  new Set(texts.flatMap((t) => [...wordsOfTitle(t, new Set())]));

const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>): number =>
  [...a].filter((w) => b.has(w)).length;
const numbersIn = (words: ReadonlySet<string>): Set<string> =>
  new Set([...words].filter((w) => NUMBER.test(w)));

/**
 * By the titles alone: so many words, and so much of the shorter title and of the longer one, stand in both. In a title of
 * five words the one that differs is the news: a site opens, or closes.
 */
const LEAST_SHARED = 3;
const OF_SHORTER = 0.82;
const OF_LONGER = 0.5;
/** With the summaries: so much of each title stands in what the other one says. */
const LEAST_IN_TITLES = 2;
const OF_EACH = 0.82;

export interface Comparer {
  /** Whether two reports of different sites speak of the same thing. Two versions, two years or two sums are two things. */
  isAlike: (a: Pick<Told, 'title' | 'summary'>, b: Pick<Told, 'title' | 'summary'>) => boolean;
  /**
   * What is asked of two reports. Within one feed the address and the title say it together: a title comes again there each
   * morning, and all entries may lead to one page.
   */
  isSame: (a: Told, b: Told) => boolean;
}
/** `but`: the words of the subject. One look compares many with many, so each text is cut into words once. */
export function comparer(but: ReadonlySet<string> = new Set()): Comparer {
  const cut = new Map<string, Set<string>>();
  const words = (text: string): Set<string> => {
    const kept = cut.get(text) ?? wordsOfTitle(text, but);
    cut.set(text, kept);
    return kept;
  };
  const isAlike: Comparer['isAlike'] = (a, b) => {
    if (plain(a.title) === plain(b.title)) return true;
    const [x, y] = [words(a.title), words(b.title)];
    const both = shared(x, y);
    if (both < LEAST_IN_TITLES) return false;
    const [n, m] = [numbersIn(x), numbersIn(y)];
    if (n.size > 0 && m.size > 0 && shared(n, m) === 0) return false;
    const [shorter, longer] = [Math.min(x.size, y.size), Math.max(x.size, y.size)];
    if (both >= LEAST_SHARED && both >= OF_SHORTER * shorter && both >= OF_LONGER * longer) return true;
    if (shorter < LEAST_SHARED) return false;
    const [inA, inB] = [words(`${a.title} ${a.summary}`), words(`${b.title} ${b.summary}`)];
    return shared(x, inB) >= OF_EACH * x.size && shared(y, inA) >= OF_EACH * y.size;
  };
  const isSame: Comparer['isSame'] = (a, b) => {
    const isOnePage = a.url !== undefined && b.url !== undefined && pageOf(a.url) === pageOf(b.url);
    if (a.feed === b.feed) return isOnePage && plain(a.title) === plain(b.title);
    return isOnePage || isAlike(a, b);
  };
  return { isAlike, isSame };
}

/** A last word of so many letters may go on: "Wärmepumpe" stands in "Wärmepumpenverordnung". */
const LONG_WORD = 6;
/** Whether one of these phrases stands in the text, word for word and in any of the usual forms of a word. */
export function speaksOf(text: string, phrases: readonly string[]): boolean {
  const flat = (t: string): string =>
    ` ${[...cutter.segment(plain(t))].flatMap((w) => (w.isWordLike === true ? [stem(w.segment)] : [])).join(' ')} `;
  const all = flat(text);
  return phrases.some((one) => {
    const words = flat(one).trim();
    if (words === '') return false;
    const isLong = (words.split(' ').at(-1) ?? '').length >= LONG_WORD;
    return all.includes(isLong ? ` ${words}` : ` ${words} `);
  });
}
