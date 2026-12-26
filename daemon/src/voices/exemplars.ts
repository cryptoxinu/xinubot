import { textTokens } from '../prompt/estimate.ts';
import { plain, wordsOf } from './normalise.ts';
import type { Exemplar, Task, Voice } from './types.ts';

const MOST = 5;
const MOST_TOKENS = 900;
export const MOST_WORDS = 250;
/** More than half their words in common: the second one shows nothing new. */
const SAME = 0.5;
const NEARLY = 0.7;

/** The text of it, never longer than what may be shown. */
export function cutTo(text: string, words: number): string {
  let left = words;
  const cut = /(?:\S+\s*)/gu;
  let end = 0;
  for (const m of text.matchAll(cut)) {
    if (left-- === 0) return text.slice(0, end).trimEnd();
    end = m.index + m[0].length;
  }
  return text;
}
export const wordSet = (text: string): Set<string> => new Set(wordsOf(plain(text)));
const shared = (x: ReadonlySet<string>, y: ReadonlySet<string>): number =>
  [...x].filter((w) => y.has(w)).length;
export const alike = (a: string, b: string): boolean => {
  const [x, y] = [wordSet(a), wordSet(b)];
  return shared(x, y) > SAME * Math.min(x.size, y.size);
};
/** One text with a word changed here and there. A short one that stands in a long one is not that. */
export const nearlySame = (x: ReadonlySet<string>, y: ReadonlySet<string>): boolean =>
  shared(x, y) >= NEARLY * Math.max(x.size, y.size);
const newest = (a: Exemplar, b: Exemplar): number =>
  a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? 1 : -1;

/** Only what the owner has written himself shows how he writes: a text of a bot that he let pass is still a bot's. */
export const ownOf = (voice: Pick<Voice, 'exemplars'>): Exemplar[] =>
  voice.exemplars.filter((e) => e.source === 'owner_written');

/**
 * The exemplars for one call. They follow from the voice, the task, the audience and the language alone, so that the
 * prefix stays the same from draft to draft: first the same task for the same kind of person, then the same task, then
 * the same channel. The newest first, no two that say the same, one short and one long where there are.
 */
export function pickExemplars(
  voice: Pick<Voice, 'exemplars'>,
  task: Task,
  audience: string | null,
  language: string,
): Exemplar[] {
  const channel = task.split('-')[0] ?? task;
  const pool = ownOf(voice).filter((e) => e.language === language && e.channel === channel);
  const near = (e: Exemplar): number => (e.task !== task ? 2 : e.audience === audience ? 0 : 1);
  const ordered = [...pool].sort((a, b) => near(a) - near(b) || newest(a, b));
  const byLength = [...pool].sort((a, b) => wordsOf(a.text).length - wordsOf(b.text).length || newest(a, b));
  const third = Math.floor(pool.length / 3);
  const [short, long] = [
    new Set(byLength.slice(0, third)),
    new Set(third === 0 ? [] : byLength.slice(-third)),
  ];

  const chosen: Exemplar[] = [];
  let tokens = 0;
  const take = (e: Exemplar): boolean => {
    const shown = { ...e, text: cutTo(e.text, MOST_WORDS) };
    const size = textTokens(shown.text);
    if (chosen.length >= MOST || tokens + size > MOST_TOKENS) return false;
    if (chosen.some((c) => c.id === e.id || alike(c.text, shown.text))) return false;
    chosen.push(shown);
    tokens += size;
    return true;
  };
  // A place is kept for the first short one and the first long one, if the order would not bring them anyway.
  for (const kind of [short, long]) for (const e of ordered.filter((x) => kind.has(x))) if (take(e)) break;
  for (const e of ordered) take(e);
  return ordered.flatMap((e) => chosen.find((c) => c.id === e.id) ?? []);
}

/** The median of the words, of those of the same task when there are any. */
export function lengthOf(exemplars: readonly Exemplar[], task: Task): number | null {
  const same = exemplars.filter((e) => e.task === task);
  const words = (same.length === 0 ? exemplars : same)
    .map((e) => wordsOf(e.text).length)
    .sort((a, b) => a - b);
  return words[Math.floor(words.length / 2)] ?? null;
}
