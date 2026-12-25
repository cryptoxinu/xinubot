import { predicateOf, shownKey } from '../../memory/predicates.ts';
import { type Stems, isStop } from '../../memory/retrieve/stems.ts';
import { UNSPACED, holds, plain } from '../../memory/tombstones.ts';
import { COMMON, FILLER } from './common-words.ts';

/** What is kept of something sensitive, as far as a text can say it. */
export interface Kept {
  predicate: string;
  value: string;
}
/**
 * How surely a text says a thing (R-543). `strong`: a rare word of health or identity, or a long number. `weak`: a common
 * word, a name or a short number, which can as well mean something else.
 */
export type Grade = 'strong' | 'weak' | null;

/** `gap`: nothing by itself, and what stands on both sides of it is no phrase. `topic`: only names what it is about. */
type WordKind = 'gap' | 'topic' | 'common' | 'name' | 'rare';
interface Word {
  stem: string;
  kind: WordKind;
}

const SHORTEST = 3;
const LONG_PART = 3;

/** For each kept thing how surely the text says it. A thing said in quite other words is not found. */
export function gradesOf(stems: Stems, text: string, kept: readonly Kept[]): Grade[] {
  if (kept.length === 0) return [];
  const keys = [...new Set(kept.map((k) => headOf(k)))];
  const [common = [], filler = [], inText = [], ...rest] = stems.of([
    ...[COMMON.join(' '), FILLER.join(' '), text],
    ...kept.map((k) => k.value),
    ...keys.map((key) => [key.replaceAll('_', ' '), ...(predicateOf(key)?.words ?? [])].join(' ')),
  ]);
  const lists = { common: new Set(common), filler: new Set(filler) };
  const topicOf = new Map(keys.map((key, n) => [key, new Set(rest[kept.length + n])]));
  const named = new Set(stems.predicates(text, keys));
  const said: Said = {
    ...{ text: plain(text), stems: new Set(inText), numbers: numbersIn(text), squeezed: squeezed(text) },
    pairs: new Set(inText.slice(1).map((s, i) => `${inText[i] ?? ''} ${s}`)),
  };
  return kept.map((k, n) => {
    const key = headOf(k);
    const words = wordsIn(k, rest[n] ?? [], { ...lists, topic: topicOf.get(key) ?? new Set() });
    return gradeOf(k, words, said, named.has(key));
  });
}
const headOf = (k: Kept): string => shownKey(k.predicate).split('/')[0] ?? '';

interface Said {
  text: string;
  stems: ReadonlySet<string>;
  /** Every two words that stand side by side. */
  pairs: ReadonlySet<string>;
  numbers: ReadonlySet<string>;
  /** Without any space or mark, for the numbers of papers. */
  squeezed: string;
}

function gradeOf(k: Kept, words: readonly Word[], said: Said, isNamed: boolean): Grade {
  const kind = predicateOf(k.predicate)?.sensitive ?? null;
  // What has no known kind is sensitive because somebody said so, and then it counts like the closest ones.
  const isClose = kind === null || kind === 'health' || kind === 'identity';
  const isIn = ({ stem }: Word): boolean => said.stems.has(stem);
  const telling = words.filter((w) => w.kind !== 'gap' && w.kind !== 'topic');
  const alone = telling.filter((w) => w.kind !== 'common' && isLong(w.stem) && isIn(w));
  const pairs = words.flatMap((w, i) => {
    const next = words[i + 1];
    return next !== undefined && saysMore(w, next) && said.pairs.has(`${w.stem} ${next.stem}`)
      ? [[w, next]]
      : [];
  });
  const isWhole = holds(said.text, plain(k.value));

  const numbers = [...numbersIn(k.value)].filter((x) => [...said.numbers].some((y) => isSameNumber(x, y)));
  if (numbers.some((x) => x.length >= LONG_NUMBER)) return 'strong';
  if (codesIn(k.value).some((c) => said.squeezed.includes(c))) return 'strong';
  if (partsOf(k.value).some((part) => holds(said.text, plain(part)))) return 'strong';
  if (isClose) {
    if (alone.some((w) => w.kind === 'rare')) return 'strong';
    if (pairs.some((pair) => pair.every((w) => w.kind !== 'name'))) return 'strong';
    if (isWhole && (isNamed || UNSPACED.test(k.value))) return 'strong';
  }

  // Two common words that stand apart are no longer what the value says: "come back to the pain points".
  const isAll = telling.length === 1 && telling.every((w) => isLong(w.stem) && isIn(w));
  const isBeside = isNamed && telling.some(isIn);
  const isSaid = isAll || isBeside || (isWhole && (isNamed || UNSPACED.test(k.value)));
  return alone.length > 0 || pairs.length > 0 || numbers.length > 0 || isSaid ? 'weak' : null;
}
const isLong = (stem: string): boolean => stem.length >= SHORTEST || UNSPACED.test(stem);
/** Two words side by side say more than each of them: "back pain". */
const saysMore = (a: Word, b: Word): boolean =>
  a.kind !== 'gap' && b.kind !== 'gap' && (a.kind !== 'topic' || b.kind !== 'topic');

const BEFORE_A_NAME = new Set(['in', 'at', 'by', 'near', 'dr', 'mr', 'mrs', 'ms']);
const AFTER_A_NAME = new Set(['has', 'is', 'was', 'had', 'takes', 'needs']);
/** Whoever treats one tells what for. */
const TREATS = /olog|iatr|therap/i;

function wordsIn(
  k: Kept,
  stemsOfValue: readonly string[],
  lists: Record<'common' | 'filler' | 'topic', ReadonlySet<string>>,
): Word[] {
  const written = k.value.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  // The tokenizer of the index has other borders in a few scripts. Those have no capitals either.
  const isAligned = written.length === stemsOfValue.length;
  return stemsOfValue.map((stem, i): Word => {
    const word = isAligned ? (written[i] ?? stem) : stem;
    if (/^\p{N}+$/u.test(word) || isStop(word.toLowerCase()) || lists.filler.has(stem))
      return { stem, kind: 'gap' };
    if (lists.topic.has(stem)) return { stem, kind: 'topic' };
    if (lists.common.has(stem)) return { stem, kind: 'common' };
    return { stem, kind: isAligned && isName(k, written, i) ? 'name' : 'rare' };
  });
}

const isCapital = (word: string | undefined): boolean => word !== undefined && /^\p{Lu}.*\p{Ll}/u.test(word);
/** By its capital, as people write: in most things every such word, and of health only where a name stands. */
function isName(k: Kept, written: readonly string[], i: number): boolean {
  const word = written[i];
  if (!isCapital(word) || TREATS.test(word ?? '')) return false;
  const p = predicateOf(k.predicate);
  if (p?.sensitive !== 'health' || p.slug === 'doctor') return true;
  let first = i;
  while (isCapital(written[first - 1]) && !BEFORE_A_NAME.has(written[first - 1]?.toLowerCase() ?? ''))
    first--;
  return (
    BEFORE_A_NAME.has(written[first - 1]?.toLowerCase() ?? '') ||
    AFTER_A_NAME.has(written[i + 1]?.toLowerCase() ?? '')
  );
}

/** The parts of a value that are long enough to mean one thing only, as "12 Elm Street" does. */
const partsOf = (value: string): string[] =>
  value.split(/[;:\n()]|,(?!\d)/).filter((part) => {
    const words = (part.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter((w) => !isStop(w.toLowerCase()));
    return words.length >= LONG_PART && words.some((w) => isCapital(w) && !FILLER.includes(w.toLowerCase()));
  });

const PHONE = 7;
const LONG_NUMBER = 6;
/** A number of a phone is the same one with and without the code of its country. */
const isSameNumber = (a: string, b: string): boolean =>
  a === b || (Math.min(a.length, b.length) >= PHONE && (a.endsWith(b) || b.endsWith(a)));

const DATE = /(?<!\d)(?:\d{4}([-/.])\d{1,2}\1\d{1,2}|\d{1,2}([-/.])\d{1,2}\2\d{4})(?!\d)/g;
/** How much of a medicine: too common to be told apart by it. */
const AMOUNT = /\d[\d.,]*\s?(?:mg|mcg|µg|g|ml|iu|units?|tablets?|pills?|drops?)(?![\p{L}\p{N}])/giu;
const SCALED = /(\d[\d.,]*)\s?(k|thousand|grand|million|billion)(?![\p{L}\p{N}])/giu;
const SCALES: Readonly<Record<string, number>> = { million: 1e6, billion: 1e9 };

/** The digits of every number of four or more, however they are grouped. No year, no date and no dose. */
export function numbersIn(text: string): Set<string> {
  const found: string[] = [];
  const left = text
    .normalize('NFKC')
    .replace(DATE, ' ; ')
    .replace(AMOUNT, ' ; ')
    .replace(SCALED, (_, n: string, scale: string) => {
      const isDecimal = /^\d+[.,]\d{1,2}$/.test(n);
      const amount = Number(isDecimal ? n.replace(',', '.') : n.replace(/\D/g, ''));
      found.push(String(Math.round(amount * (SCALES[scale.toLowerCase()] ?? 1e3))));
      return ' ; ';
    });
  for (const run of left.match(/\d(?:[\d\s().,/-]*\d)?/g) ?? [])
    found.push(run.replace(/\D/g, ''), ...run.split(/\s+/).map((x) => x.replace(/\D/g, '')));
  return new Set(found.filter((d) => d.length >= 4 && !/^(?:19|20)\d\d$/.test(d)));
}

const squeezed = (text: string): string =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s./-]+/g, '');
/** Numbers of papers, which have letters in them. */
const codesIn = (value: string): string[] =>
  (value.normalize('NFKC').match(/[\p{Lu}\d]+(?:[ ./-][\p{Lu}\d]+)*|[\p{Ll}\d]*\d[\p{Ll}\d]*/gu) ?? [])
    .map(squeezed)
    .filter((c) => c.length >= LONG_NUMBER && /\p{L}/u.test(c) && c.replace(/\D/g, '').length >= 4);
