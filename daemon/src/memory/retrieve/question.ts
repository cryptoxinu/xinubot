import { type Day, type Range, absolute, rangeIn } from '../dates.ts';
import { PREDICATES } from '../predicates.ts';
import type { Reader } from '../types.ts';
import { type Stems, isStop, wordsOf } from './stems.ts';

const MOST_TERMS = 12;
/** Of the bot's message before: the end, where its question stands. */
export const PREVIOUS_CHARS = 300;

/** What a search takes from a message. Text of the message reaches the index only as quoted words. */
export interface Question {
  /** Its rarest words that the index holds, the rarest first. */
  terms: string[];
  /** People and things it names, each with its other names. */
  names: { subject: string; all: string[] }[];
  /** Subjects of facts that it names, also those that are common words. */
  subjects: string[];
  predicates: string[];
  range: Range | null;
}

/** One phrase of the index: whatever stands in it, it is words and never an operator. */
export const quoted = (text: string): string => `"${wordsOf(text).join(' ')}"`;
const anyOf = (texts: readonly string[]): string => texts.map(quoted).join(' OR ');

const MOST_WORDS_READ = 400;
/** Runs of one to four words, for looking up names. */
function phrases(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .split(/[^\p{L}\p{N}'’.&-]+/u)
    .map((w) => w.replace(/^[.'’-]+|[.'’-]+$/g, ''))
    .filter((w) => w !== '')
    .slice(0, MOST_WORDS_READ);
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++)
    for (let k = 1; k <= 4 && i + k <= words.length; k++) out.add(words.slice(i, i + k).join(' '));
  return [...out].filter((p) => !isStop(p));
}

/** The names of the space that stand in a text. Those of entities bring the other names of the same person or thing. */
export function namesIn(
  r: Reader,
  text: string,
  space: string,
): { names: Question['names']; subjects: string[] } {
  const list = JSON.stringify(phrases(text));
  const subjects = r
    .prepare(
      `SELECT DISTINCT f.subject FROM json_each(?) j JOIN facts f ON f.space IS ? AND f.subject = j.value COLLATE NOCASE
       WHERE f.subject <> 'owner'`,
    )
    .all([list, space])
    .map((s) => String(s['subject']));
  const names = new Map<string, Set<string>>();
  // A single word in small letters is a word like any other: "lease", "car".
  for (const s of subjects) if (/\s|^\p{Lu}/u.test(s)) names.set(s, new Set([s]));
  const found = r
    .prepare(
      `SELECT DISTINCT own.name AS main, other.name FROM entities e JOIN entities own ON own.id = coalesce(e.merged_into, e.id)
         JOIN entities other ON other.id = own.id OR other.merged_into = own.id
       WHERE e.space = ? AND lower(e.name) IN (SELECT value FROM json_each(?))`,
    )
    .all([space, list]);
  for (const e of found) {
    const main = String(e['main']);
    const other = String(e['name']);
    const there = names.get(main) ?? new Set([main]);
    there.add(other);
    names.set(main, there);
    if (names.has(other) && other !== main) names.delete(other);
  }
  return {
    names: [...names].map(([subject, all]) => ({ subject, all: [...all] })),
    subjects: [...new Set([...subjects, ...names.keys(), ...found.map((e) => String(e['name']))])],
  };
}

/** The words of a text that the index holds, the rarest first, one for each stem. */
export function rarest(r: Reader, stems: Stems, text: string): string[] {
  const words = [...new Set(wordsOf(text))].filter((w) => !isStop(w)).slice(0, MOST_WORDS_READ);
  if (words.length === 0) return [];
  const counts = new Map(
    r
      .prepare('SELECT term, doc FROM recall_terms WHERE term IN (SELECT value FROM json_each(?))')
      .all([JSON.stringify([...new Set(stems.of(words).flat())])])
      .map((t) => [String(t['term']), Number(t['doc'])]),
  );
  const seen = new Set<string>();
  return stems
    .of(words)
    .map((of, i) => ({ word: words[i] ?? '', stem: of[0] ?? '' }))
    .filter(({ stem }) => counts.has(stem) && !seen.has(stem) && seen.add(stem))
    .sort((a, b) => (counts.get(a.stem) ?? 0) - (counts.get(b.stem) ?? 0))
    .map(({ word }) => word);
}

export function questionOf(
  r: Reader,
  stems: Stems,
  q: { text: string; previous?: string; space: string; today: Day; more?: readonly string[] },
): Question {
  const text = absolute(q.text, q.today);
  const all = `${text} ${(q.previous ?? '').slice(-PREVIOUS_CHARS)}`;
  return {
    ...{ terms: rarest(r, stems, all).slice(0, MOST_TERMS), ...namesIn(r, all, q.space) },
    ...{ predicates: stems.predicates(q.text, q.more), range: rangeIn(q.text, q.today) },
  };
}

/**
 * The searches of one question, the narrowest first. With a known name: what holds the name and any other word or a
 * synonym of what is asked, then what holds the name. Then the words alone, where a row counts only when it holds one
 * of the two rarest: a common word in two texts says nothing.
 */
export function searches(q: Question, rare = true): string[] {
  const own = new Set(q.names.flatMap((n) => n.all).flatMap(wordsOf));
  const names = anyOf(q.names.flatMap((n) => n.all));
  const other = [
    ...q.terms.filter((t) => !own.has(t)),
    ...PREDICATES.filter((p) => q.predicates.includes(p.slug)).flatMap((p) => p.synonyms),
  ];
  const [a = '', b = a] = q.terms;
  return [
    ...(names !== '' && other.length > 0 ? [`(${names}) AND (${anyOf(other)})`] : []),
    ...(names === '' ? [] : [names]),
    ...(a === '' ? [] : [rare ? `(${anyOf([a, b])}) AND (${anyOf(q.terms)})` : anyOf(q.terms)]),
  ];
}
