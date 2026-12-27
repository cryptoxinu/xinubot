import type { JsonObject, Labels } from '@xinu/proto';
import { sourceRef } from '../connections/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { recipientsOf, sendTargetOf } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { sameHandle } from '../voices/addresses.ts';
import { type Person, peopleOf } from '../voices/relations.ts';
import { newestContact } from './contact-times.ts';
import { findCollection, isBlank, liveRows, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import { type Collection, type Evidence, type RowOf, textOf } from './types.ts';
import { folded } from './values.ts';

export const PIPELINE = 'pipeline';
const FIELD = 'last_contact';
/** An address of a mailbox, or a number to call, as it stands among other words. */
const ADDRESS = /[^\s<>"(),;:]+@[^\s<>"(),;:]+|(?<![\w@.+])\+?\d[\d\s()./-]{5,}\d/gu;

/** A message that has really gone out. */
interface Sent {
  ref: string;
  at: number;
  handles: string[];
}
/** What was deleted since names nobody any more. In the transaction that confirms a send its time is not there yet. */
const sentIn = (r: Reader, space: string, now: number): Sent[] =>
  r
    .prepare(
      `SELECT a.id, a.target, coalesce(a.dispatched_at, a.confirmed_at, ?) AS at FROM drafts d
       JOIN actions a ON a.id = d.action_id
       WHERE d.space = ? AND d.state = 'sent' AND a.state = 'confirmed' AND a.target ->> 'purged' IS NULL
       ORDER BY at`,
    )
    .all([now, space])
    .map((row) => ({
      ...{ ref: String(row['id']), at: Number(row['at']) },
      handles: recipientsOf(sendTargetOf(JSON.parse(String(row['target'])) as JsonObject), []).map(
        (p) => p.handle,
      ),
    }));

/** At which addresses a contact is reached. */
interface Reached {
  handles: readonly string[];
  /** Those by which a mail or a meeting is theirs: none for a name that the owner knows from what others wrote alone. */
  own: readonly string[];
}
/** The addresses that stand there, or those of the one person whom the owner's people have by that name. */
function reachedAt(contact: string, people: readonly Person[]): Reached {
  const written = contact.match(ADDRESS);
  if (written !== null) return { handles: written, own: written };
  const [one, ...more] = people.filter((p) => p.id === contact || folded(p.name) === folded(contact));
  if (one === undefined || more.length > 0) return { handles: [], own: [] };
  return { handles: one.handles, own: one.isKnown ? one.handles : [] };
}
/** The rows of the pipeline that name somebody, each with the addresses at which that contact is reached. */
export function contactsIn(r: Reader, c: Collection): ({ row: RowOf } & Reached)[] {
  const rows = liveRows(r, c).filter((x) => textOf(x.data['contact']).trim() !== '');
  if (rows.length === 0) return [];
  const people = peopleOf(r, c.space);
  return rows.map((row) => ({ row, ...reachedAt(textOf(row.data['contact']).trim(), people) }));
}
/** Whether one of these addresses is this one. */
export const reaches = (handles: readonly string[], handle: string): boolean =>
  handles.some((own) => sameHandle(own, handle));

/** What a day says of the account that it is from, so that it goes when all that came from there does. */
const labelsOf = (space: string, accountId: string): Labels => ({
  ...{ ...NONE, spaces: [space], private: true },
  privateSources: [sourceRef(accountId)],
});
/** Whether what a value came from is known not to have gone out after all. */
function isTakenBack(r: Reader, evidence: readonly Evidence[]): boolean {
  const send = evidence.find((e) => e.kind === 'send');
  if (send === undefined) return false;
  const state = r.prepare('SELECT state FROM actions WHERE id = ?').get([send.ref])?.['state'];
  return state !== undefined && state !== 'confirmed';
}

/**
 * Writes into the pipeline of a space on which day the owner and each contact last had to do with each other (rule 20): by
 * a message that has gone to them, a mail of theirs whose sender is proved, or a meeting that has ended. Of a send only
 * what is confirmed counts. It goes back only when what stands there turns out not to have gone, and leaves a day that the
 * owner has set until there is a later one. No word of anybody has a part in it.
 */
export function settleContacts(t: Tx, o: { store: RecordStore; now: number }, space: string): void {
  const c = findCollection(t, space, PIPELINE);
  const has = (name: string, type: string): boolean =>
    c?.schema.fields.some((f) => f.name === name && f.type === type) === true;
  if (c === null || !has('contact', 'text') || !has(FIELD, 'date')) return;
  const contacts = contactsIn(t, c);
  if (contacts.length === 0) return;
  const [sent, zone] = [sentIn(t, space, o.now), ownerZone(t)];
  for (const { row, handles, own } of contacts) {
    const touched = revisionsOf(t, row.id).filter(
      (x) => !isBlank(x) && (FIELD in (x.before ?? {}) || FIELD in (x.after ?? {})),
    );
    const byOwner = touched.findLast((x) => x.origin === 'owner')?.at ?? -1;
    const last = touched.at(-1);
    const isWrong = last !== undefined && isTakenBack(t, last.evidence);
    const good = isWrong ? touched.findLast((x) => !isTakenBack(t, x.evidence)) : last;
    const stands = isWrong ? textOf(good?.after?.[FIELD]) : textOf(row.data[FIELD]);
    const send = sent.findLast((s) => s.at > byOwner && s.handles.some((h) => reaches(handles, h)));
    const came = newestContact(t, space, own, Math.max(byOwner, send?.at ?? -1));
    const newest: Pick<Evidence, 'kind' | 'ref'> & { at: number } =
      came ?? (send === undefined ? { kind: 'send', ref: '', at: o.now } : { ...send, kind: 'send' });
    const day = came === null && send === undefined ? '' : dayOf(newest.at, zone).name;
    const next = day > stands ? day : stands;
    if (next === textOf(row.data[FIELD])) continue;
    const ref = newest.ref || (last?.evidence.find((e) => e.kind === 'send')?.ref ?? '');
    o.store.write(
      t,
      {
        ...{ space, collection: PIPELINE, key: {}, recordId: row.id, origin: 'system' },
        labels: came === null ? NONE : labelsOf(space, came.accountId),
        values: { [FIELD]: next === '' ? null : next },
        evidence: [{ kind: newest.kind, ref, digest: '', observedAt: newest.at }],
      },
      { isCode: true, isNote: true },
    );
  }
}
