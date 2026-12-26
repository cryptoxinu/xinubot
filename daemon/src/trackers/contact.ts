import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { recipientsOf, sendTargetOf } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { sameHandle } from '../voices/addresses.ts';
import { type Person, peopleOf } from '../voices/relations.ts';
import { findCollection, isBlank, liveRows, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import { type Evidence, textOf } from './types.ts';
import { folded } from './values.ts';

export const PIPELINE = 'pipeline';
const FIELD = 'last_contact';
/** An address of a mailbox, or a number to call, as it stands among other words. */
const ADDRESS = /[^\s<>"(),;:]+@[^\s<>"(),;:]+|(?<![\w@.+])\+?\d[\d\s()./-]{5,}\d/gu;

/** A message that has really gone out. */
interface Sent {
  actionId: string;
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
      ...{ actionId: String(row['id']), at: Number(row['at']) },
      handles: recipientsOf(sendTargetOf(JSON.parse(String(row['target'])) as JsonObject), []).map(
        (p) => p.handle,
      ),
    }));

/** The addresses of a contact: those that stand there, or those of the one person whom the owner's people have by that name. */
function handlesOf(contact: string, people: readonly Person[]): readonly string[] {
  const own = contact.match(ADDRESS);
  if (own !== null) return own;
  const [one, ...more] = people.filter((p) => p.id === contact || folded(p.name) === folded(contact));
  return one === undefined || more.length > 0 ? [] : one.handles;
}
/** Whether what a value came from is known not to have gone out after all. */
function isTakenBack(r: Reader, evidence: readonly Evidence[]): boolean {
  const send = evidence.find((e) => e.kind === 'send');
  if (send === undefined) return false;
  const state = r.prepare('SELECT state FROM actions WHERE id = ?').get([send.ref])?.['state'];
  return state !== undefined && state !== 'confirmed';
}

/**
 * Writes into the pipeline of a space on which day a message last went to each contact (rule 20). It counts only what is
 * confirmed, goes back only when what stands there turns out not to have gone, and leaves a day that the owner has set
 * until there is a later message.
 */
export function settleContacts(t: Tx, o: { store: RecordStore; now: number }, space: string): void {
  const c = findCollection(t, space, PIPELINE);
  const has = (name: string, type: string): boolean =>
    c?.schema.fields.some((f) => f.name === name && f.type === type) === true;
  if (c === null || !has('contact', 'text') || !has(FIELD, 'date')) return;
  const rows = liveRows(t, c).filter((x) => textOf(x.data['contact']).trim() !== '');
  if (rows.length === 0) return;
  const [sent, people, zone] = [sentIn(t, space, o.now), peopleOf(t, space), ownerZone(t)];
  for (const row of rows) {
    const touched = revisionsOf(t, row.id).filter(
      (x) => !isBlank(x) && (FIELD in (x.before ?? {}) || FIELD in (x.after ?? {})),
    );
    const byOwner = touched.findLast((x) => x.origin === 'owner')?.at ?? -1;
    const last = touched.at(-1);
    const isWrong = last !== undefined && isTakenBack(t, last.evidence);
    const good = isWrong ? touched.findLast((x) => !isTakenBack(t, x.evidence)) : last;
    const stands = isWrong ? textOf(good?.after?.[FIELD]) : textOf(row.data[FIELD]);
    const handles = handlesOf(textOf(row.data['contact']).trim(), people);
    const newest = sent.findLast(
      (s) => s.at > byOwner && s.handles.some((h) => handles.some((own) => sameHandle(own, h))),
    );
    const day = newest === undefined ? '' : dayOf(newest.at, zone).name;
    const next = day > stands ? day : stands;
    if (next === textOf(row.data[FIELD])) continue;
    const ref = newest?.actionId ?? last?.evidence.find((e) => e.kind === 'send')?.ref ?? '';
    o.store.write(
      t,
      {
        ...{ space, collection: PIPELINE, key: {}, recordId: row.id, origin: 'system' },
        ...{ labels: NONE, values: { [FIELD]: next === '' ? null : next } },
        evidence: [{ kind: 'send', ref, digest: '', observedAt: newest?.at ?? o.now }],
      },
      { isCode: true, isNote: true },
    );
  }
}
