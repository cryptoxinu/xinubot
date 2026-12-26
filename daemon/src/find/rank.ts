import { isKind, withoutEnding } from './kinds.ts';
import type { Asked, Found, PastPick, Ranked, Why } from './types.ts';
import weights from './weights.json' with { type: 'json' };
import { holdsPhrase, overlap, sayingOf, wordsIn } from './words.ts';

/** A file below it is not shown as the answer (rule 20). */
export const BAR = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const LATELY_MS = 30 * DAY_MS;
/** After so long the bonus of a recent file is half as large. */
const HALF_MS = 180 * DAY_MS;

const datesOf = ({ dates: d }: Pick<Found, 'dates'>): number[] =>
  [d.made, d.changed, d.received, d.sent].filter((at) => at !== undefined);
/** When it became what it is now, as far as its place says. */
export const changedAt = (hit: Pick<Found, 'dates'>): number =>
  hit.dates.changed ?? Math.max(0, ...datesOf(hit));

export interface RankContext {
  now: number;
  picks: readonly PastPick[];
}

/** What one file is worth for one question, and why (rule 7). */
export function rankOf(hit: Found, q: Asked, { now, picks }: RankContext): Ranked {
  const why = new Set<Why>();
  let [score, recent] = [0, 0];
  const add = (is: boolean, worth: number, reason: Why): void => {
    if (!is) return;
    score += worth;
    why.add(reason);
  };
  const name = withoutEnding(hit.name);
  const { all, some } = wordsIn(q.words, name);
  const phrase = q.phrase !== undefined && holdsPhrase(q.phrase, name);
  if (phrase) add(true, weights.phraseInName, 'name');
  else if (all) add(true, weights.everyWordInName, 'name');
  // The place may know a word of the name that we do not see in it, as an ending of another language.
  else add(some || hit.matched.includes('name'), weights.someWordsInName, 'name');
  const worth = hit.holdsAll === true ? weights.everyWordInContent : weights.content;
  add(hit.matched.includes('content'), worth, 'content');
  add(q.kinds.length > 0 && isKind(q.kinds, hit.kind), weights.kind, 'kind');
  const dates = datesOf(hit);
  if (q.from !== undefined || q.until !== undefined) {
    const [from, until] = [q.from ?? 0, q.until ?? Number.MAX_SAFE_INTEGER];
    add(
      dates.some((at) => at >= from && at <= until),
      weights.dateInRange,
      'date',
    );
  } else if (dates.length > 0)
    recent = weights.recent * 0.5 ** (Math.max(0, now - Math.max(...dates)) / HALF_MS);
  const people = [hit.who, hit.sharedBy].filter((w) => w !== undefined);
  add(q.who !== undefined && people.some((w) => isPerson(q.who ?? '', w)), weights.who, 'who');
  add(hit.usedAt !== undefined && now - hit.usedAt <= LATELY_MS, weights.usedLately, 'used_before');

  const words = [...q.words, ...sayingOf(q.about)];
  const last = picks
    .filter((p) => isSame(p, hit) && overlap(p.words, words))
    .reduce<PastPick | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
  if (last?.isNo === true) score += weights.notThisOne;
  else add(last !== undefined, weights.pickedBefore, 'picked_before');
  return {
    ...{ hit, score: score + recent, fit: score, isNamed: phrase || all, why: [...why] },
    ...(last === undefined || last.isNo === true ? {} : { chosenAt: last.at }),
  };
}
const isSame = (p: PastPick, hit: Found): boolean =>
  (p.source === hit.source.id && p.ref === hit.ref) || (p.digest !== undefined && p.digest === hit.digest);
/** "Mara" is "Mara Voss <mara@example.com>", and "example.com" is where she writes from. */
const isPerson = (asked: string, there: string): boolean =>
  there.toLowerCase().includes(asked.toLowerCase()) || wordsIn(sayingOf(asked), there).all;

/** What there is of one file from several places counts together, and it is taken from where it fitted best. */
export function ranked(hits: readonly Found[], q: Asked, c: RankContext): Ranked[] {
  const keysOf = (h: Found): string[] => [
    `ref ${h.source.id} ${h.ref}`,
    ...(h.digest === undefined ? [] : [`digest ${h.digest}`]),
    ...(h.place === undefined ? [] : [`place ${h.place}`]),
  ];
  const sameAs = new Map<string, Found[]>();
  for (const hit of hits) {
    const all = [...new Set(keysOf(hit).flatMap((k) => sameAs.get(k) ?? [])), hit];
    // Each key of each of them leads to the same list from now on.
    for (const h of all) for (const k of keysOf(h)) sameAs.set(k, all);
  }
  return [...new Set(sameAs.values())]
    .map((same) => {
      const matched = [...new Set(same.flatMap((h) => h.matched))];
      const used = same.flatMap((h) => h.usedAt ?? []);
      const digest = same.find((h) => h.digest !== undefined)?.digest;
      return same
        .map((h) =>
          rankOf(
            {
              ...{ ...h, matched },
              ...(used.length === 0 ? {} : { usedAt: Math.max(...used) }),
              ...(digest === undefined ? {} : { digest }),
              holdsAll: same.some((x) => x.holdsAll === true),
            },
            q,
            c,
          ),
        )
        .sort(better)[0];
    })
    .filter((r) => r !== undefined)
    .sort(better);
}
/** A budget that speaks of the lease stands behind the lease. Only the order knows it, and not the bar. */
const placed = (r: Ranked): number => r.score + (r.isNamed ? weights.namedBeforeTold : 0);
/** The better first, then the newer; at the end by name, so that the same question gives the same list. */
export const better = (a: Ranked, b: Ranked): number =>
  placed(b) - placed(a) ||
  changedAt(b.hit) - changedAt(a.hit) ||
  (a.hit.name < b.hit.name ? -1 : a.hit.name > b.hit.name ? 1 : 0);
