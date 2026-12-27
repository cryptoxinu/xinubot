import type { Json, Labels } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { sourceRef } from '../connections/registry.ts';
import { findRow as findAccount } from '../connections/rows.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Trigger } from '../scheduler/automation.ts';
import { inForce } from '../scheduler/holds.ts';
import type { GateInput, GateOutput } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { pendingOf } from '../scheduler/runs.ts';
import type { Store, Tx } from '../store/index.ts';
import { PIPELINE } from './contact.ts';
import { type Told, toldBy } from './items.ts';
import { type Shelf, type Waiting, putWaiting, takeWaiting } from './reading.ts';
import { findCollection } from './rows.ts';
import { type RecordStore, requireRight } from './store.ts';

// The checks before a tracker fills itself (rule 16), and what they hand to the run that they wake: a list of mails and
// meetings, each with a number, and no word of any of them.

/** So many are read in one run. The rest waits for the next one, as does what a run that fails has left. */
const MOST_ITEMS = 20;

export interface GateParts {
  store: () => Store;
  home: () => HomeRepo;
  records: () => RecordStore;
}
/** One that a run may have read. `no`: how it calls it. No address and no word stands in it. */
type Listed = Waiting & { no: string };
interface State {
  /** Only pipeline runs saved before booking extraction omit this. */
  extractor?: string;
  listed: Listed[];
}

/** What says who sent a mail and who sat in a meeting. The words of a page or a hook could claim to be one. */
const isOf = (t: Trigger, kinds: readonly Trigger['kind'][]): boolean =>
  t.kind === 'group' ? t.any.every((x) => isOf(x, kinds)) : kinds.includes(t.kind);

/** What was told of one, with the event that told it. */
export type Heard = Told & { event: GateInput['events'][number] };

/**
 * A check that hands on what `wants` lets through. `note` sees all of it first. Whatever comes that it does not want, wakes
 * nobody and asks no model.
 */
export function listGate(
  p: GateParts,
  o: {
    collection: string;
    extractor: string;
    kinds: readonly Trigger['kind'][];
    /** Says for a trigger of another kind what this check is for. */
    isFor: string;
    note?: (t: Tx, space: string, heard: readonly Heard[], now: number) => void;
    wants: (r: Reader, space: string) => (x: Heard) => boolean;
    /** What the list is, over its lines. */
    title: string;
  },
): (i: GateInput) => Promise<GateOutput> {
  return (i) =>
    Promise.try(() =>
      p.store().tx((t): GateOutput => {
        const id = { bot: i.bot, slug: i.automation };
        const [s, a] = [findAutomation(t, id), inForce(p, t, id)];
        if (s === null || a === null) return { wake: false };
        if (!isOf(a.trigger, o.kinds))
          throw new XinuError('invalid_argument', `this check is for ${o.isFor}`, { field: 'gate' });
        const { space } = s;
        const c = findCollection(t, space, o.collection);
        // Whoever may not write is told so before anybody is asked.
        if (c !== null) requireRight(t, c, i.bot);
        const heard = i.events
          .flatMap((event) => {
            const told = toldBy(event);
            return told === null ? [] : [{ ...told, event }];
          })
          .filter((x) => findAccount(t, x.accountId)?.space === space);
        const shelf: Shelf = { space, extractor: o.extractor };
        // On a retry these events only prove which leases may be taken. Never reinsert a purged item.
        if (i.retryOf === undefined) {
          o.note?.(t, space, heard, i.now);
          const wants = o.wants(t, space);
          for (const x of heard) if (wants(x)) putWaiting(t, shelf, x, i.now);
        }
        const listed = takeWaiting(t, shelf, {
          by: i.occurrenceId,
          most: MOST_ITEMS,
          now: i.now,
          ...(i.retryOf === undefined ? {} : { retry: { of: i.retryOf, refs: heard.map((x) => x.ref) } }),
        }).map((x, n): Listed => ({ ...x, no: `item-${n + 1}` }));
        if (listed.length === 0) return { wake: false };
        const state: State = { extractor: o.extractor, listed };
        const labels: Labels = {
          ...{ spaces: [space], private: true, untrusted: true },
          privateSources: [...new Set(listed.map((x) => sourceRef(x.accountId)))],
        };
        return {
          ...{ wake: true, state: state as unknown as Json, labels },
          // The events name people and mails, and a name can hold an order: the run has the list and no more.
          ...{ isAll: true, context: contextOf(o, listed) },
        };
      }),
    );
}
const contextOf = (
  { title, collection, extractor }: { title: string; collection: string; extractor: string },
  all: readonly Listed[],
): string =>
  [
    title,
    ...all.map((x) => `${x.no}: a ${x.kind === 'mail' ? 'mail' : 'meeting'}`),
    'For each of them, in this order, call `tracker` with the operation `upsert` and nothing but',
    `{"collection": "${collection}", "extractor": "${extractor}", "source": "<its no>"}.`,
    'Code reads it, writes what it says and shows the owner what they have to know.',
    'Make a call that was interrupted or not started once more: nothing is written twice. Then end with one word,',
    'unless a result asks for more.',
  ].join('\n');

/** The one that this run was given by this name, for this reader. Null for any other. */
export function listedFor(r: Reader, runId: string, extractor: string, no: string): Listed | null {
  const state = pendingOf(r, { id: readRun(r, runId).rootId }) as State | null;
  if (state === null || !Array.isArray(state.listed)) return null;
  const name = state.extractor === undefined ? PIPELINE : state.extractor;
  return name === extractor ? (state.listed.find((x) => x.no === no) ?? null) : null;
}
