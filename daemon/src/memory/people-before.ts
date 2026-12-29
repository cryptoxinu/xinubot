import type { Json, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { type Entry, isAmong, isSame, lateOf, without } from './people-handles.ts';
import {
  type Group,
  type Original,
  type Said,
  alone,
  entriesFrom,
  headOf,
  joinedOf,
  namesFor,
  partedOf,
  settled,
  wholeOf,
  withWord,
} from './people-parts.ts';

/**
 * People who were joined before CHANGES 1370. The record at hand then took over what the others had, and what it was before
 * stood only in a note beside it. The notes are gone through once, in their order. Where one is missing, nobody can say any
 * more what that record was, and the owner reads so before a split.
 */

/** A record as a join or a split had found it or left it. */
interface Kept extends Said {
  name: string;
  /** Notes of before CHANGES 1320 do not have it. */
  origin?: Origin;
  beforeCard?: Origin | null;
  handles: Json[];
}
type Step =
  | { target: string; from: { id: string; kept: Kept }; before: Kept; after: Kept }
  | { target: string; other: string; before: Kept; after: Kept };

/** Null: a removal has emptied it, or it does not say how both were left. */
function stepIn(x: { op: unknown; target: unknown; before: unknown; after: unknown }): Step | null {
  if (typeof x.before !== 'string' || typeof x.after !== 'string') return null;
  const target = String(x.target);
  const [before, after] = [x.before, x.after].map((text) => JSON.parse(text) as unknown);
  if (x.op === 'people_split') {
    const { other, stays } = after as { other: string; stays?: Kept };
    return stays === undefined ? null : { target, other, before: before as Kept, after: stays };
  }
  const { into, from } = before as { into: Kept; from: Kept & { id: string } };
  return { target, from: { id: from.id, kept: from }, before: into, after: after as Kept };
}
const stepsOf = (r: Reader, ids: readonly string[]): (Step | null)[] =>
  r
    .prepare(
      `SELECT op, target, before, after FROM memory_audit WHERE op IN ('people_join', 'people_split')
         AND target IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
    )
    .all([JSON.stringify(ids)])
    .map((x) => stepIn({ op: x['op'], target: x['target'], before: x['before'], after: x['after'] }));

/** What stands there now and was not so by what is known: the owner has said it since, or an address came or went. */
function upTo(g: Group, now: Kept): Group {
  const whole = wholeOf(g);
  const entries = entriesFrom(now.handles);
  const isMany = g.all.length > 1;
  const came = without(entries, whole.entries).map((e) => lateOf(e, isMany));
  const isNamed = now.name === whole.name;
  const chosen = isNamed ? undefined : g.all.find((x) => x.name === now.name);
  const all = g.all.map((x, i): Original => {
    const own = x.entries.filter((e) => isAmong(entries, e));
    if (i > 0) return { ...x, entries: own };
    const { name, origin = x.origin, beforeCard = x.beforeCard } = now;
    const called = isNamed || chosen !== undefined ? {} : { name, origin, beforeCard };
    return { ...x, ...called, entries: [...own, ...came] };
  });
  let next: Group = { ...g, all };
  if (chosen !== undefined)
    next = {
      ...next,
      words: [...g.words, { field: 'name', value: chosen.id, of: g.all.map((x) => x.id) }],
    };
  if (now.audience !== whole.audience) next = withWord(next, 'audience', now.audience);
  if (now.voicePin !== whole.voicePin) next = withWord(next, 'voice', now.voicePin);
  return next;
}

/** `head`: the record at hand as its row has it, which is that of all of them. `others`: whoever was joined to it. */
export function fromNotes(r: Reader, head: Original, others: readonly Original[]): Group {
  const rows = new Map([head, ...others].map((x) => [x.id, x]));
  const known = new Map<string, Group>();
  const as = (id: string, kept: Kept): Group => {
    const there = known.get(id);
    if (there !== undefined) return upTo(there, kept);
    const row = rows.get(id) ?? head;
    const { name, origin = row.origin, beforeCard = null, handles } = kept;
    const { audience, audienceConfirmed, voicePin } = kept;
    return alone({
      ...{ ...row, id, name, origin, beforeCard, audience, audienceConfirmed, voicePin },
      entries: entriesFrom(handles),
    });
  };
  for (const step of stepsOf(r, [...rows.keys()])) {
    if (step === null) continue;
    const { target, before, after } = step;
    const into = as(target, before);
    if ('from' in step) {
      const { id, kept } = step.from;
      const from = as(id, kept);
      known.delete(id);
      const isTheirs = after.name === kept.name && after.name !== before.name;
      known.set(target, upTo(joinedOf(into, from, isTheirs ? 'from' : 'into').group, after));
      continue;
    }
    const picked = without(entriesFrom(before.handles), entriesFrom(after.handles));
    if (picked.length === 0) continue;
    const { stays, goes } = partedOf(into, picked);
    known.set(target, upTo(stays, after));
    if (headOf(goes).id === step.other) known.set(step.other, goes);
  }
  return withRows(known, head, others);
}

/** Those who belong together now, each as the notes have it, or else as its own row does. */
function withRows(known: ReadonlyMap<string, Group>, head: Original, others: readonly Original[]): Group {
  const told = new Map([...known.values()].flatMap((g) => g.all.map((x) => [x.id, x] as const)));
  const ids = [head, ...others].map((x) => x.id);
  const unsure: string[] = [];
  const all = [head, ...others].map((row): Original => {
    // A row of somebody who had others too has their addresses, and so has the one at hand.
    const theirs = others.filter((x) => x.id !== row.id && isPartOf(x, row)).flatMap((x) => x.entries);
    if (theirs.length === 0 && row !== head) return row;
    const own = told.get(row.id);
    if (own === undefined) unsure.push(row.id);
    const mine = own?.entries ?? without(row.entries, theirs);
    const entries = mine.flatMap((e) => asNow(row, e, theirs));
    const cardNames = namesFor(
      row.cardNames,
      entries,
      row.entries.filter((e) => !isAmong(entries, e)),
    );
    return { ...(own ?? row), entries, cardNames, labels: row.labels };
  });
  const words = (known.get(head.id)?.words ?? []).filter((w) => w.of.every((id) => ids.includes(id)));
  const g: Group = { all, words, unsure, bonds: known.get(head.id)?.bonds ?? [] };
  const { name, origin, beforeCard, audience, audienceConfirmed, voicePin } = head;
  const handles = head.entries as unknown as Json[];
  const now = { name, origin, beforeCard, audience, audienceConfirmed, voicePin, handles };
  return upTo(settled(g), now);
}
/** All of the addresses of `x` are among those of `row`, which has others beside them. */
const isPartOf = (x: Original, row: Original): boolean =>
  without(x.entries, row.entries).length === 0 && x.entries.length < row.entries.length;
/** An address with the cards that have it today. One that was let go since is nobody's. */
function asNow(row: Original, e: Entry, theirs: readonly Entry[]): Entry[] {
  const now = row.entries.find((x) => isSame(x, e));
  if (now === undefined) return [];
  return [isAmong(theirs, e) ? e : lateOf(now, e.late === true)];
}
