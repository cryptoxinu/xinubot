/**
 * How much context a model gets, worked out from its facts. Four ceilings, and the lowest one holds:
 * what fits, what still costs the normal price, what models of its class still make use of, and the length at which
 * carrying old turns along costs more than writing them down.
 */
import type { Class, ModelFacts } from './models.ts';

/** The fixed values of L05 rule 28. */
export const FIXED = { between: 40_000, within: 90_000 };
/** What a session starts with after a compaction (L05 rule 30), at its largest. */
export const START = { log: 6_000, words: 4_000, tail: 8_000 };
export const PREFIX = 6_600;
export const OUTPUT = 8_000;
/**
 * Up to here models of a class still make use of what they are given. From published tests (E8, "Sources"), until our
 * own test of L10 gives a figure for the model in use.
 */
export const USEFUL: Record<Class, number> = {
  strong: 90_000,
  middle: 90_000,
  cheap: 48_000,
  local_large: 24_000,
  local_small: 12_000,
};
/** Tokens that a request adds to the context, on average over the scripted day (06-verification 4.13). */
const GROWTH = 2_000;
const REQUESTS_A_TURN = 3;
/** Share of the owner's next messages, inside a session, that come after the cache has expired. */
const EXPIRED = 0.5;

export interface Seen {
  /** Real tokens over estimated ones, the highest of the last requests of this model; none before the first. */
  ratio?: number;
  /** Set when the provider refused a request as too long: its size, in real tokens as far as we know. */
  refusedAt?: number;
}
export interface Limits {
  /** No request above this is sent. */
  hard: number;
  between: number;
  within: number;
  start: { log: number; words: number; tail: number };
  /** One tool result or file enters with at most this; the rest stays in its blob, to be read in parts. */
  oneResult: number;
  /** All pictures together; older ones are replaced by one line with their reference. */
  pictures: number;
  /** False: too small to talk with. It may still do background work. */
  talks: boolean;
  /** Background work carries no history: one call takes at most this much input, and longer input goes in parts. */
  part: number;
  why: { between: string; within: string };
}
const round = (n: number): number => Math.floor(n / 1000) * 1000;

export function limits(m: ModelFacts, writer: ModelFacts, seen: Seen = {}, prefix = PREFIX): Limits {
  const window = Math.min(m.window, seen.refusedAt === undefined ? Infinity : seen.refusedAt * 0.9);
  // The estimate can be wrong. One tenth is kept free once the ratio is known, a third before.
  const fits =
    Math.min(m.maxInput ?? Infinity, window - Math.min(OUTPUT, m.maxOutput)) /
    (seen.ratio === undefined ? 1.5 : 1.1);
  const hard = Math.max(0, round(fits));
  const room = Math.max(0, Math.min(hard, USEFUL[m.class]) - prefix);
  // On a small model the log, the owner's words and the last turns shrink together, to about a third of the room.
  const share = Math.min(1, (room * 0.35) / (START.log + START.words + START.tail));
  const start = {
    log: Math.floor(START.log * share),
    words: Math.floor(START.words * share),
    tail: Math.floor(START.tail * share),
  };
  const begin = prefix + start.log + start.words + start.tail;

  const caps = (carry: number): [number, string][] => {
    // One compaction: the new start is written, the flush answered, the old turns read and logged by the writer.
    const once =
      (m.cacheWrite * (begin - prefix) +
        m.output * 500 +
        writer.newInput * 60_000 +
        writer.output * start.log) /
      1e6;
    const list: [number, string][] = [
      [hard, 'window'],
      [USEFUL[m.class], 'use'],
    ];
    if (m.dear !== undefined) list.push([m.dear.above * 0.9, 'price step']);
    if (carry > 0) list.push([begin + Math.sqrt((2 * once * GROWTH * 1e6) / carry), 'cost']);
    return list;
  };
  const lowest = (list: [number, string][]): [number, string] => list.reduce((a, b) => (b[0] < a[0] ? b : a));
  const within = lowest(caps(m.cacheRead));
  const late = m.cacheMinutes >= 30 ? 0 : EXPIRED / REQUESTS_A_TURN;
  const between = lowest(caps(m.cacheRead + late * m.cacheWrite));
  // A turn needs room to work in: a run may begin with at most two thirds of what it may grow to.
  const b = Math.min(between[0], within[0] * 0.67);
  return {
    hard,
    between: round(b),
    within: round(within[0]),
    start,
    oneResult: Math.min(20_000, round((within[0] - begin) / 3)),
    pictures: Math.min(20_000, round((within[0] - begin) / 3)),
    talks: round(b) >= begin + 2_000 && room >= 10_000,
    part: round(Math.min(hard, USEFUL[m.class], (m.dear?.above ?? Infinity) * 0.9)),
    why: { between: b < between[0] ? 'room for a run' : between[1], within: within[1] },
  };
}
