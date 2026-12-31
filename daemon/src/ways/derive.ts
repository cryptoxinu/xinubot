import { type Key, type Said, type Sign, type Split, type Way, HALF_LIFE, keyText, kindOf } from './types.ts';

const SURE = { weight: 4, share: 0.85 };
const LIKELY = { weight: 2.5, share: 0.7 };
/** So many acts in a row the other way end a way at once, however many said it before. */
const TURNS = 3;
const SPLIT_FROM = 6;
/** So many acts against what the owner has said, since they said it. */
const AGAINST = 4;
/** An unmarked hour is not said of a time that was never offered. */
const HALF_HOUR = 30;

const weigh = (now: number, s: Sign): number =>
  (s.weight ?? 1) * 0.5 ** (Math.max(0, now - s.at) / HALF_LIFE);
const sum = (now: number, all: readonly Sign[]): number => all.reduce((n, s) => n + weigh(now, s), 0);

/** A way out of the signs of one key, or none. `limit` is already found. */
function settled(now: number, key: Key, side: string, all: readonly Sign[], limit?: number): Way | null {
  const mine = all.filter((s) => s.side === side);
  const [weight, whole] = [sum(now, mine), sum(now, all)];
  if (weight < LIKELY.weight || weight / whole < LIKELY.share) return null;
  const last = all.toSorted((a, b) => b.at - a.at).slice(0, TURNS);
  if (last.length === TURNS && last.every((s) => s.side !== side)) return null;
  const isSure = weight >= SURE.weight && weight / whole >= SURE.share;
  return {
    ...{ key, side, n: mine.length, of: all.length, weight, sure: isSure ? 'sure' : 'likely' },
    ...{ lastAt: Math.max(...mine.map((s) => s.at)) },
    ...(limit === undefined ? {} : { limit }),
  };
}

/**
 * The limit that parts what they turn down from what they take: the one with which the most acts agree. `isBelow`: what
 * they turn down lies below it. It never lies further from a refusal than one step towards what they have taken.
 */
function limitOf(now: number, all: readonly Sign[], isBelow: boolean): { limit: number; out: Sign[] } | null {
  const refused = all.filter((s) => s.side === 'no');
  const isOut = (s: Sign, limit: number): boolean => (isBelow ? (s.n ?? 0) < limit : (s.n ?? 0) >= limit);
  const places = [...new Set(refused.map((s) => s.n ?? 0))];
  let best: { limit: number; out: Sign[]; score: number } | null = null;
  for (const at of places) {
    const taken = all.filter((s) => s.side === 'yes').map((s) => s.n ?? 0);
    const limit = isBelow ? edgeAbove(at, taken) : at;
    const out = all.filter((s) => isOut(s, limit));
    const score = out.reduce((n, s) => n + (s.side === 'no' ? 1 : -1) * weigh(now, s), 0);
    // The narrower one where two say the same.
    const isBetter = best === null || score > best.score + 1e-9;
    if (isBetter) best = { limit, out, score };
  }
  return best;
}
/** The next half hour above a time that they turned down, or the first time that they took, if that comes later within an hour. */
function edgeAbove(refused: number, taken: readonly number[]): number {
  const next = (Math.floor(refused / HALF_HOUR) + 1) * HALF_HOUR;
  const first = Math.min(...taken.filter((n) => n > refused));
  return first > next && first <= refused + 2 * HALF_HOUR ? first : next;
}

function wayOf(now: number, key: Key, all: readonly Sign[]): Way | null {
  const { shape, dull = [] } = kindOf(key);
  if (shape === 'from' || shape === 'until') {
    const found = limitOf(now, all, shape === 'from');
    return found === null ? null : settled(now, key, 'no', found.out, found.limit);
  }
  const sides = [...new Set(all.map((s) => s.side))].toSorted(
    (a, b) =>
      sum(
        now,
        all.filter((s) => s.side === b),
      ) -
        sum(
          now,
          all.filter((s) => s.side === a),
        ) || (a < b ? -1 : 1),
  );
  const way = settled(now, key, sides[0] ?? '', all);
  return way === null || dull.includes(way.side) ? null : way;
}

const byKey = (signs: readonly Sign[]): Sign[][] => [...Map.groupBy(signs, (s) => keyText(s.key)).values()];

/** What the acts of the owner show today. The same signs always give the same ways. */
export const deriveWays = (signs: readonly Sign[], now: number): Way[] =>
  byKey(signs)
    .flatMap((all) => {
      const [first] = all;
      const way = first === undefined ? null : wayOf(now, first.key, all);
      return way === null ? [] : [way];
    })
    .toSorted((a, b) => b.weight - a.weight || (keyText(a.key) < keyText(b.key) ? -1 : 1));

/**
 * What the owner should be asked: a key whose acts go two ways, or whose latest ones go against what they said. `sideOf`:
 * which side their words are on, or null where code cannot tell; then nothing is asked.
 */
export function splitsIn(
  signs: readonly Sign[],
  said: readonly Said[],
  sideOf: (s: Said, sign: Sign) => string | null,
  now: number,
): Split[] {
  const words = new Map(said.map((s) => [keyText(s.key), s]));
  return byKey(signs).flatMap((all): Split[] => {
    const last = all.toSorted((a, b) => b.at - a.at);
    const [newest] = last;
    if (newest === undefined) return [];
    const { key } = newest;
    const where = {
      ...{ key, at: newest.at },
      ...(newest.threadId === undefined ? {} : { threadId: newest.threadId }),
    };
    const own = words.get(keyText(key));
    if (own !== undefined) {
      const since = last.filter((s) => s.at > own.at && (s.weight ?? 1) === 1);
      const sides = since.map((s) => [s.side, sideOf(own, s)] as const);
      const against = sides.filter(([did, saidSide]) => saidSide !== null && did !== saidSide);
      const [first] = against;
      if (first === undefined || against.length < AGAINST || against.length <= sides.length / 2) return [];
      return [{ ...where, sides: [first[1] ?? '', first[0]], against: own }];
    }
    const { shape } = kindOf(key);
    if (shape === 'from' || shape === 'until' || all.length < SPLIT_FROM) return [];
    if (wayOf(now, key, all) !== null) return [];
    const weights = [...Map.groupBy(all, (s) => s.side)]
      .map(([side, of]) => ({ side, w: sum(now, of) }))
      .toSorted((a, b) => b.w - a.w);
    const [a, b] = weights;
    // The rest of what they chose may be many small things, and two of them are no question.
    if (a === undefined || b === undefined || b.w < LIKELY.weight / 2) return [];
    if (a.w / weights.reduce((n, x) => n + x.w, 0) >= LIKELY.share) return [];
    return [{ ...where, sides: [a.side, b.side] }];
  });
}
