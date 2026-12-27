import type { Tx } from '../store/index.ts';
import { peopleOf } from '../voices/relations.ts';
import { PIPELINE, contactsIn, reaches, settleContacts } from './contact.ts';
import type { Said } from './extractors/pipeline.ts';
import type { Participant, SourceItem } from './items.ts';
import { type Revision, deciders, liveRows, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import {
  type Collection,
  type Evidence,
  type RowOf,
  type Values,
  type WriteResult,
  type Written,
  isEmpty,
  textOf,
} from './types.ts';
import { folded } from './values.ts';

/** The fields that a mail or a meeting can fill or propose, in the order in which what is missing is named. */
const FILLED = ['firm', 'next_step', 'next_step_due', 'stage'] as const;

export interface WrittenRow extends Omit<WriteResult, 'record'> {
  /** Null: nothing was written, as nobody can say which row is meant. */
  record: Written | null;
  /** How the owner calls the investor. */
  name: string;
}
interface From {
  space: string;
  runId: string;
  item: SourceItem;
  said: Said;
  now: number;
}

/** The one person of the space whom the owner knows at this address, by a name that nobody else has there. */
function nameIn(t: Tx, space: string, { address }: Participant): string | null {
  const known = peopleOf(t, space).filter((p) => p.isKnown);
  const one = known.find((p) => reaches(p.handles, address));
  if (one === undefined || one.name.trim() === '') return null;
  const isAlone = peopleOf(t, space).filter((p) => folded(p.name) === folded(one.name)).length === 1;
  return isAlone ? one.name : null;
}

/**
 * The row that is meant: the one of this contact, or of several the one with the firm that the text names. A firm whose
 * row names nobody yet takes the contact. `null`: there is none yet. `unclear`: there are several, and nobody guesses.
 */
function rowFor(t: Tx, c: Collection, { said }: From): RowOf | 'unclear' | null {
  const theirs = contactsIn(t, c).filter(({ own }) => reaches(own, said.who.address));
  const isTheFirm = (x: RowOf): boolean =>
    said.firm !== null && folded(textOf(x.data['firm'])) === folded(said.firm);
  if (theirs.length === 1) return theirs[0]?.row ?? null;
  if (theirs.length > 1) {
    const [one, ...more] = theirs.filter(({ row }) => isTheFirm(row));
    return one === undefined || more.length > 0 ? 'unclear' : one.row;
  }
  const open = liveRows(t, c).filter((x) => isEmpty(x.data['contact']) && isTheFirm(x));
  return open.length === 1 ? (open[0] ?? null) : null;
}

/** When what stands in a field was said: by the mail or the meeting that it is from, or by the owner. */
const saidAt = (x: Revision | undefined): number =>
  x === undefined
    ? -1
    : x.origin === 'owner'
      ? x.at
      : Math.max(...x.evidence.filter((e) => e.field === undefined).map((e) => e.observedAt), -1);

/** What this item changes in a row that is there. What is older than what stands there changes nothing. */
function changesOf(t: Tx, row: RowOf, { said, item, now }: From): Values {
  const by = deciders(revisionsOf(t, row.id));
  const isNewer = (field: string): boolean => item.at > saidAt(by.get(field));
  const out: Values = {};
  if (said.firm !== null && isEmpty(row.data['firm'])) out['firm'] = said.firm;
  const step = by.get('next_step');
  if (
    said.nextStep !== null &&
    isNewer('next_step') &&
    isNewer('next_step_due') &&
    item.at > (step?.stepConfirmedAt ?? -1)
  ) {
    const isAnother = folded(said.nextStep) !== folded(textOf(row.data['next_step']));
    if (isAnother) out['next_step'] = said.nextStep;
    // Remember agreement on this step without changing its author, evidence or visible revision.
    else if (step !== undefined && (said.due === null || said.due === row.data['next_step_due']))
      t.prepare('UPDATE record_history SET step_confirmed_at = ? WHERE id = ?').run([
        Math.min(item.at, now),
        step.id,
      ]);
    // A different step retires the previous day. If either change needs consent, both wait.
    if (said.due !== null || isAnother) out['next_step_due'] = said.due;
  }
  if (said.stage !== null && isNewer('stage') && said.stage.to !== row.data['stage'])
    out['stage'] = said.stage.to;
  return out;
}

/**
 * Writes what a mail or a meeting says about an investor into their row (rule 19). It counts as text from outside: what the
 * owner decides, and what they have written themselves, becomes a proposal with the words that speak for it.
 */
export function writeSaid(t: Tx, store: RecordStore, w: From): WrittenRow {
  const { space, runId, item, said, now } = w;
  const { who } = said;
  const changeId = store.newChange();
  const c = store.collectionFor(t, { space, slug: PIPELINE, changeId, runId });
  const known = nameIn(t, space, who);
  const row = c === null ? null : rowFor(t, c, w);
  const contact = known ?? who.address;
  const name =
    known ?? (row === null || row === 'unclear' ? contact : textOf(row.data['contact']) || contact);
  const missing = FILLED.filter((f) => isMissing(said, f));
  if (row === 'unclear') return { record: null, proposals: [], empty: missing, name };

  const of: Evidence = {
    ...{ kind: item.kind, ref: item.ref, digest: item.content, observedAt: Math.min(item.at, now) },
    ...(item.senderDomain === undefined ? {} : { senderDomain: item.senderDomain }),
  };
  const values: Values =
    row === null
      ? {
          ...(said.nextStep === null ? {} : { next_step: said.nextStep }),
          ...(said.due === null ? {} : { next_step_due: said.due }),
          ...(said.stage === null ? {} : { stage: said.stage.to }),
        }
      : { ...changesOf(t, row, w), ...(isEmpty(row.data['contact']) ? { contact } : {}) };
  const { record, proposals } = store.write(
    t,
    {
      ...{ space, collection: PIPELINE, changeId, runId, values },
      ...(row === null
        ? { key: { ...(said.firm === null ? {} : { firm: said.firm }), contact } }
        : { key: {}, recordId: row.id }),
      ...{ origin: 'untrusted', labels: item.labels },
      evidence: [
        of,
        ...Object.keys(values)
          .filter((field) => field === 'stage' || c?.schema.protected.includes(field))
          .map((field) => ({ ...of, field })),
      ],
      ...(said.stage === null ? {} : { because: { stage: said.stage.because } }),
    },
    { together: ['next_step', 'next_step_due'] },
  );
  // A contact that is new here was heard from just now.
  settleContacts(t, { store, now }, space);
  return { record, proposals, empty: missing, name };
}
const isMissing = (said: Said, field: (typeof FILLED)[number]): boolean => {
  switch (field) {
    case 'firm':
      return said.firm === null;
    case 'next_step':
      return said.nextStep === null;
    case 'next_step_due':
      return said.due === null;
    case 'stage':
      return said.stage === null;
  }
};
