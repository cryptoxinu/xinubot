import { type Day, type Range, absolute, rangeIn } from '../dates.ts';
import { PREDICATES, spoken } from '../predicates.ts';
import type { Reader } from '../types.ts';
import { type Stems, isStop, wordsOf } from './stems.ts';

const MOST_TERMS = 12;
/** Of the bot's message before: the end, where its question stands. */
export const PREVIOUS_CHARS = 300;

/** What a search takes from a message. Text of the message reaches the index only as quoted words. */
export interface Question {
  /** Its rarest words that the index holds, the rarest first. */
  terms: string[];
  /** Of these, the ones that few enough rows hold to say something alone. */
  telling: string[];
  /** And the ones that do so two at a time. */
  paired: string[];
  /** Days that it names. */
  days: string[];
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

/** The words of a text that the index holds, the rarest first, one for each stem, with the number of rows of each. */
function rarest(r: Reader, stems: Stems, text: string): { word: string; rows: number }[] {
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
    .map(({ word, stem }) => ({ word, rows: counts.get(stem) ?? 0 }))
    .sort((a, b) => a.rows - b.rows);
}

/** Few enough rows hold a word for it to say something alone: five, or one row in so many. */
const FEW = 5;
const ALONE = 250;
/** With another one of the six rarest it does when this share of the rows holds it at most. */
const PAIRED = 6;
const TOGETHER = 10;
const rowsIn = (r: Reader): number =>
  Number(
    r
      .prepare(
        'SELECT (SELECT coalesce(max(n), 0) FROM facts) + (SELECT coalesce(max(n), 0) FROM chunks) AS n',
      )
      .get()?.['n'],
  );
const ISO = /\b\d{4}-\d{2}-\d{2}\b/g;

export function questionOf(
  r: Reader,
  stems: Stems,
  q: { text: string; previous?: string; space: string; today: Day; more?: readonly string[] },
): Question {
  const text = absolute(q.text, q.today);
  const read = `${text} ${(q.previous ?? '').slice(-PREVIOUS_CHARS)}`;
  const terms = rarest(r, stems, read.replace(ISO, ' ')).slice(0, MOST_TERMS);
  const all = rowsIn(r);
  const held = (share: number): string[] =>
    terms.filter((t) => t.rows <= Math.max(FEW, all / share)).map((t) => t.word);
  return {
    ...{ terms: terms.map((t) => t.word), ...namesIn(r, read, q.space) },
    ...{ telling: held(ALONE), paired: held(TOGETHER).slice(0, PAIRED) },
    days: [...new Set(text.match(ISO) ?? [])],
    ...{ predicates: stems.predicates(q.text, q.more), range: rangeIn(q.text, q.today) },
  };
}

/** What the index is asked. `loose`: by words that name nobody and nothing that is known. */
export interface Search {
  match: string;
  loose: boolean;
}

/**
 * The searches of one question, the narrowest first. With a known name: what holds the name and any other word or a
 * synonym of what is asked, then what holds the name. Then the words alone: a row counts when it holds a rare
 * one, or two. One common word in two texts says nothing, "website copy" does.
 */
export function searches(q: Question, rare = true): Search[] {
  const own = new Set(q.names.flatMap((n) => n.all).flatMap(wordsOf));
  const names = anyOf(q.names.flatMap((n) => n.all));
  const asked = PREDICATES.filter((p) => q.predicates.includes(p.slug));
  // Who asks for "the boss" means what is written down under another word, and a day is looked for in what is said.
  const others = [
    ...(asked.length === 0 ? [] : [`head : (${anyOf(asked.map((p) => spoken(p.slug)))})`]),
    ...(q.days.length === 0 ? [] : [`text : (${anyOf(q.days)})`]),
  ];
  const either = (words: readonly string[]): string => [...words.map(quoted), ...others].join(' OR ');
  const near = either([...q.terms.filter((t) => !own.has(t)), ...asked.flatMap((p) => p.words)]);
  const few = q.paired.map(quoted);
  const pairs = few.slice(0, -1).map((a, i) => `(${a} AND (${few.slice(i + 1).join(' OR ')}))`);
  const alone = rare ? [...q.telling.map(quoted), ...pairs, ...others].join(' OR ') : either(q.terms);
  return [
    ...(names !== '' && near !== '' ? [{ match: `(${names}) AND (${near})`, loose: false }] : []),
    ...(names === '' ? [] : [{ match: names, loose: false }]),
    ...(alone === '' ? [] : [{ match: alone, loose: true }]),
  ];
}
