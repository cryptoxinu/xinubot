import type { Json, Labels } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { sourceRef } from '../connections/registry.ts';
import { findRow as findAccount } from '../connections/rows.ts';
import { confirmedAudience } from '../connectors/shared/handles.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Trigger } from '../scheduler/automation.ts';
import { inForce } from '../scheduler/holds.ts';
import type { GateInput, GateOutput } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { pendingOf } from '../scheduler/runs.ts';
import type { Store } from '../store/index.ts';
import { PIPELINE, contactsIn, reaches, settleContacts } from './contact.ts';
import { noteContact } from './contact-times.ts';
import { toldBy } from './items.ts';
import { type Waiting, putWaiting, takeWaiting } from './reading.ts';
import { findCollection } from './rows.ts';
import { type RecordStore, requireRight } from './store.ts';

export const PARTICIPANT_GATE = 'pipeline.participant';
/** The audience of the owner's people that makes somebody an investor. */
const INVESTOR = 'investor';
/** So many are read in one run. The rest waits for the next one, as does what a run that fails has left. */
const MOST_ITEMS = 20;

/** One that a run may have read. `no`: how it calls it. No address and no word stands in it. */
type Listed = Waiting & { no: string };
interface State {
  listed: Listed[];
}

export interface GateParts {
  store: () => Store;
  home: () => HomeRepo;
  records: () => RecordStore;
}

/** Who of these people is an investor: a contact of the pipeline, or somebody of whom the owner has said so. */
export function investorsOf(r: Reader, space: string): (handle: string) => boolean {
  const c = findCollection(r, space, PIPELINE);
  const known = c === null ? [] : contactsIn(r, c);
  return (handle) =>
    known.some(({ own }) => reaches(own, handle)) || confirmedAudience(r, space, handle) === INVESTOR;
}

/** What says who sent a mail and who sat in a meeting. The words of a page or a hook could claim to be one. */
const isOfAccounts = (t: Trigger): boolean =>
  t.kind === 'group' ? t.any.every(isOfAccounts) : t.kind === 'message' || t.kind === 'calendar';

/**
 * The check before the pipeline is filled (rule 16). Code notes when somebody was last heard from, and only a mail or a
 * meeting with an investor that was not read before wakes a run.
 */
export function participantGate(p: GateParts): (i: GateInput) => Promise<GateOutput> {
  return (i) =>
    Promise.try(() =>
      p.store().tx((t): GateOutput => {
        const id = { bot: i.bot, slug: i.automation };
        const [s, a] = [findAutomation(t, id), inForce(p, t, id)];
        if (s === null || a === null) return { wake: false };
        if (!isOfAccounts(a.trigger))
          throw new XinuError('invalid_argument', 'this check is for new mails and for meetings', {
            field: 'gate',
          });
        const { space } = s;
        const c = findCollection(t, space, PIPELINE);
        // Whoever may not write is told so before anybody is asked.
        if (c !== null) requireRight(t, c, i.bot);
        const found = i.events
          .flatMap((e) => toldBy(e) ?? [])
          .filter((x) => findAccount(t, x.accountId)?.space === space);
        for (const x of found) noteContact(t, { ...x, space, now: i.now });
        settleContacts(t, { store: p.records(), now: i.now }, space);

        const isInvestor = investorsOf(t, space);
        const shelf = { space, extractor: PIPELINE };
        for (const x of found) if (x.handles.some(isInvestor)) putWaiting(t, shelf, x, i.now);
        const now = takeWaiting(t, shelf, { by: i.occurrenceId, most: MOST_ITEMS, now: i.now }).map(
          (x, n): Listed => ({ ...x, no: `item-${n + 1}` }),
        );
        if (now.length === 0) return { wake: false };
        const state: State = { listed: now };
        const labels: Labels = {
          ...{ spaces: [space], private: true, untrusted: true },
          privateSources: [...new Set(now.map((x) => sourceRef(x.accountId)))],
        };
        // The events name people and mails, and a name can hold an order: the run has the list and no more.
        return { wake: true, isAll: true, state: state as unknown as Json, labels, context: contextOf(now) };
      }),
    );
}
const contextOf = (all: readonly Listed[]): string =>
  [
    'These came from investors, or were meetings with them:',
    ...all.map((x) => `${x.no}: a ${x.kind === 'mail' ? 'mail' : 'meeting'}`),
    'For each of them, in this order, call `tracker` with the operation `upsert` and nothing but',
    `{"collection": "${PIPELINE}", "extractor": "${PIPELINE}", "source": "<its no>"}.`,
    'Code reads it, writes what it says and shows the owner what they have to know.',
    'Make a call that was interrupted or not started once more: nothing is written twice. Then end with one word.',
  ].join('\n');

/** The one that this run was given by this name. Null for any other. */
export function listedFor(r: Reader, runId: string, no: string): Listed | null {
  const state = pendingOf(r, { id: readRun(r, runId).rootId }) as State | null;
  // The check of another automation keeps something else there.
  const all = Array.isArray(state?.listed) ? state.listed : [];
  return all.find((x) => x.no === no) ?? null;
}
