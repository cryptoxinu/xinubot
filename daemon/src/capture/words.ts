import type { Reader } from '../engine/rows.ts';
import { atRest } from '../trackers/at-rest.ts';
import { collectionsIn } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';
import { PLACE } from './patterns.ts';

/** "Stop tracking runs", "start it again" (rule 70). `name` null: the one that was just spoken of. */
export interface Wish {
  do: 'stop' | 'start';
  name: string | null;
}
const TRACK = '(?:track|log|count|record|write down|note)(?:ing)?|tracking|logging|counting|recording|noting';
const MY = '(?:(?:my|the|any|all my|meine?n?|die|den|das)\\s+)?';
const STOP: readonly RegExp[] = [
  new RegExp(
    `^(?:please\\s+)?(?:stop|quit|end)\\s+(?:${TRACK})\\s+${MY}(.+?)(?:\\s+(?:now|please|for now))?$`,
    'iu',
  ),
  new RegExp(
    `^(?:please\\s+)?(?:don't|do not)\\s+(?:${TRACK})\\s+${MY}(.+?)\\s+(?:any\\s?more|any longer)$`,
    'iu',
  ),
  /^(?:hör|höre)(?:\s+bitte)?\s+auf,?\s+(?:meine?n?\s+|die\s+|das\s+)?(.+?)\s+(?:zu\s+(?:tracken|zählen|notieren|loggen)|aufzuschreiben|mitzuschreiben)$/iu,
  /^(?:meine?n?\s+|die\s+|das\s+)?(.+?)\s+(?:bitte\s+)?nicht\s+mehr\s+(?:tracken|zählen|notieren|loggen|aufschreiben|mitschreiben)$/iu,
];
const START: readonly RegExp[] = [
  new RegExp(
    `^(?:please\\s+)?(?:start|resume|continue|begin)\\s+(?:${TRACK})\\s+${MY}(.+?)(?:\\s+again)?$`,
    'iu',
  ),
  new RegExp(`^(?:please\\s+)?(?:${TRACK})\\s+${MY}(.+?)\\s+again$`, 'iu'),
  /^(?:please\s+)?(?:start|bring|pick)\s+(.+?)\s+(?:again|back|up again)$/iu,
  /^(?:meine?n?\s+|die\s+|das\s+)?(.+?)\s+wieder\s+(?:tracken|zählen|notieren|loggen|aufschreiben|mitschreiben)$/iu,
];
const IT = /^(?:it|this|that|them|these|those|es|das|sie)$/iu;

/** Null for every sentence that is not only this. */
export function wishOf(words: string): Wish | null {
  const text = words
    .trim()
    .replaceAll('’', "'")
    .replace(/[\s.!]+$/u, '');
  if (text.length > 80 || /[?\n,;:]/u.test(text.replace(/^(?:hör|höre)[^,]*,/iu, ''))) return null;
  for (const [what, forms] of [['stop', STOP] as const, ['start', START] as const])
    for (const form of forms) {
      const name = form.exec(text)?.[1]?.trim();
      if (name !== undefined && name !== '') return { do: what, name: IT.test(name) ? null : name };
    }
  return null;
}

/** "Runs", "run", "running" and "runs log" are one word. */
const stem = (word: string): string => {
  const w = word.toLowerCase();
  const short = w.length > 4 ? w.replace(/(?:ing|ies|es|s|en|e|ed)$/u, '') : w.replace(/s$/u, '');
  return short.replace(/(\p{L})\1$/u, '$1');
};
const FILLERS = new Set(['log', 'tracker', 'my', 'the', 'entries', 'list']);
const stemsOf = (text: string): string[] =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLERS.has(w.toLowerCase())).map(stem);

/** Whether these are the words for a tracker: its name, or a word by which its entries are known. */
export function isCalled({ slug, schema }: Collection, name: string): boolean {
  const said = stemsOf(name);
  if (said.length === 0) return false;
  const own = stemsOf(slug.replaceAll('-', ' '));
  if (said.join(' ') === own.join(' ')) return true;
  const [one] = said;
  return (
    said.length === 1 &&
    (schema.capture ?? []).some(({ words }) =>
      words.filter((w) => !PLACE.test(w)).some((w) => w.split('|').some((x) => stemsOf(x).join(' ') === one)),
    )
  );
}

/** The tracker that a wish is about: the only one of this name that is, or is not, put away. */
export function meantBy(r: Reader, space: string, wish: Wish, last: Collection | null): Collection | null {
  const resting = atRest(r, space);
  const isOpen = (c: Collection): boolean => resting.has(c.slug) === (wish.do === 'start');
  if (wish.name === null) return last !== null && isOpen(last) ? last : null;
  const { name } = wish;
  const [one, ...more] = collectionsIn(r, space).filter((c) => isOpen(c) && isCalled(c, name));
  return one === undefined || more.length > 0 ? null : one;
}
