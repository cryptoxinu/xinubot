import type { Json, Origin } from '@xinu/proto';
import type { Handle } from '../connectors/shared/handles.ts';
import { type Entry, entriesIn, isAmong, without } from './people-handles.ts';

/** Two who are one and one who is two, worked out before anything is written: the owner reads it, and then it is done. */

/** Whose word on a name counts more. */
const RANK: readonly Origin[] = ['untrusted', 'system', 'agent', 'imported', 'owner'];
export const rank = (o: Origin): number => RANK.indexOf(o);

/** What the owner, or a bot, has said of somebody. */
export interface Said {
  audience: string | null;
  audienceConfirmed: boolean;
  voicePin: string | null;
}
/** How somebody is called, and on whose word. `beforeCard`: whose it was before an address book named them. */
export interface Named {
  name: string;
  /** Notes of before CHANGES 1320 do not have it. */
  origin?: Origin;
  beforeCard?: Origin | null;
}
/** A record as a join or a split has found it or left it, in `memory_audit`. */
export interface Kept extends Said, Named {
  handles: Json[];
}

const sayingOf = ({ audience, audienceConfirmed, voicePin }: Said): Said => ({
  ...{ audience, audienceConfirmed, voicePin },
});
const isSaid = (a: Said, b: Said): boolean => JSON.stringify(sayingOf(a)) === JSON.stringify(sayingOf(b));

/** Of several who are one: one answer beside another one's voice would be neither of the two that the owner gave. */
export function saidOfAll(all: readonly Said[]): Said & { isDivided: boolean; answers: string[] } {
  const answers = all.flatMap((p) => (p.audienceConfirmed && p.audience !== null ? [p.audience] : []));
  const pins = new Set(all.flatMap((p) => p.voicePin ?? []));
  const isDivided = new Set(answers).size > 1 || pins.size > 1;
  const audience = answers[0] ?? all.find((p) => p.audience !== null)?.audience ?? null;
  return {
    ...{ isDivided, answers, audience: isDivided ? null : audience },
    audienceConfirmed: !isDivided && answers.length > 0,
    voicePin: isDivided ? null : ([...pins][0] ?? null),
  };
}
/** Whether whoever joins `into` brings the name that both have then. */
export const isTheirName = (into: { name: string; origin: Origin }, from: { origin: Origin }): boolean =>
  into.name.includes('@') || rank(from.origin) > rank(into.origin);

/** A record that was joined to the one at hand, as it stood then. */
export interface JoinedRow extends Kept {
  id: string;
  origin: Origin;
}
/** One join (`from` is who came) or one split. `after`: what it made of the record at hand; null where nobody wrote it down. */
export interface Step {
  from?: string;
  before: Kept;
  after: Kept | null;
}

export interface Side extends Said, Named {
  /** Null: somebody new. */
  id: string | null;
  entries: Entry[];
}
export interface Parts {
  /** The record at hand keeps its id. */
  stays: Side;
  goes: Side;
  /** Records that were joined to it and go along with the other. */
  along: string[];
  /** The addresses that the owner picked are those of the one who stays. */
  isTurned: boolean;
}

/**
 * Who has what after `picked` was parted from the rest. A record that was joined comes back with all of its own, whichever of
 * the two the owner picked, and the one at hand is again what it was before that record came. That holds as long as the owner
 * has said nothing of the two since. An address that came later goes with the side on which it was put.
 */
export function partsOf(o: {
  id: string;
  now: Kept;
  rows: readonly JoinedRow[];
  steps: readonly (Step | null)[];
  picked: readonly Handle[];
}): Parts {
  const { id, now, rows, steps, picked } = o;
  const entries = entriesOf(now);
  const theirs = entries.filter((h) => isAmong(picked, h));
  const rest = without(entries, picked);
  const first = steps.find((s) => s?.from !== undefined)?.before;
  // What was the own of the record at hand before anybody came. An address that both had tells nothing.
  const own = first === undefined ? [] : without(among(entries, entriesOf(first)), rows.flatMap(entriesOf));
  const isTurned = own.length > 0 && without(own, picked).length === 0;
  const [going, staying] = isTurned ? [rest, theirs] : [theirs, rest];

  const isIn = (x: JoinedRow, side: readonly Handle[]): boolean => {
    const had = among(entries, entriesOf(x));
    const alone = first === undefined ? had : without(had, entriesOf(first));
    const all = alone.length === 0 ? had : alone;
    return all.length > 0 && without(all, side).length === 0;
  };
  const sizeOf = (x: JoinedRow): number => entriesOf(x).length;
  const leaving = rows.filter((x) => isIn(x, going)).toSorted((a, b) => sizeOf(b) - sizeOf(a));
  const [back] = leaving;
  const goes: Side =
    back === undefined
      ? {
          ...called(now),
          ...{ audience: null, audienceConfirmed: false, voicePin: null },
          id: null,
          entries: going,
        }
      : { ...called(back), ...sayingOf(saidOfAll(tops(leaving))), id: back.id, entries: going };
  const before = back === undefined ? null : withoutThem(now, rows, leaving, steps);
  return {
    ...{ goes, isTurned, along: leaving.slice(1).map((x) => x.id) },
    stays: { ...called(now), ...sayingOf(now), ...before, id, entries: staying },
  };
}

export const entriesOf = (k: Pick<Kept, 'handles'>): Entry[] => entriesIn(JSON.stringify(k.handles));
/** Those of `all` that are also in `some`. */
const among = (all: readonly Entry[], some: readonly Handle[]): Entry[] =>
  all.filter((h) => isAmong(some, h));
const called = ({ name, origin, beforeCard }: Named): Named => ({
  name,
  ...(origin === undefined ? {} : { origin }),
  ...(beforeCard === undefined ? {} : { beforeCard }),
});

/** Without those who had been joined to another one of them before: that one's record says it already. */
const tops = (all: readonly JoinedRow[]): JoinedRow[] =>
  all.filter((x, i) => !all.some((y, j) => j < i && without(entriesOf(x), entriesOf(y)).length === 0));

/** What holds of the record at hand once these have left. Null: the owner has said something since, and that stays. */
function withoutThem(
  now: Kept,
  rows: readonly JoinedRow[],
  leaving: readonly JoinedRow[],
  steps: readonly (Step | null)[],
): (Said & Named) | null {
  // Back through all that was only joined and split, up to the last word of the owner.
  let from = steps.length;
  let was: Kept = now;
  for (const step of steps.toReversed()) {
    if (step === null || step.after === null || !isSaid(step.after, was)) break;
    was = step.before;
    from -= 1;
  }
  const since = new Set(steps.slice(from).flatMap((s) => s?.from ?? []));
  if (!tops(leaving).every((x) => since.has(x.id))) return null;
  const others = tops(rows.filter((x) => !leaving.includes(x) && since.has(x.id)));
  const last = steps.at(-1)?.after;
  return {
    ...called(now),
    ...sayingOf(saidOfAll([was, ...others])),
    ...(last?.name === now.name ? nameOf(was, others) : null),
  };
}

/** The name that these make together. Nothing where a note does not say on whose word the first one was. */
function nameOf(first: Kept, others: readonly JoinedRow[]): Named | null {
  const { origin } = first;
  if (origin === undefined) return null;
  return called(
    others.reduce<Named & { origin: Origin }>((a, b) => (isTheirName(a, b) ? b : a), { ...first, origin }),
  );
}
