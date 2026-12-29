import type { Accepted, Proposal, Proposals } from '../bots/proposals.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { type DocumentChange, type DocumentFigure, isDraftOf } from './metric-document.ts';
import { complete } from './metric-review.ts';
import { findCollection, findRow, titleOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import type { Collection, Evidence } from './types.ts';

interface Parts {
  queue: Proposals;
  store: RecordStore;
  now: number;
}

function collectionOf(t: Tx, { space, collection }: DocumentChange): Collection {
  const c = findCollection(t, space, collection);
  if (c === null) throw new XinuError('conflict', 'the tracker is not there any more', { reason: 'removed' });
  return c;
}
/** Another card holds another value for this row, so nobody knows yet which one is right. */
function requireOnlyThis(t: Tx, c: Collection, f: DocumentFigure): void {
  const other = t
    .prepare(
      `SELECT 1 FROM proposals WHERE kind = 'tracker_field' AND state = 'open'
       AND source ->> '$.metric.recordId' = ? AND change ->> 'metricRev' = ? LIMIT 1`,
    )
    .get([f.recordId, f.rev]);
  if (other !== undefined)
    throw new XinuError(
      'conflict',
      `another value for ${titleOf(c, f.values)} waits on a card of its own: answer that one first`,
      { reason: 'changed_since' },
    );
}
function takeAway(t: Tx, p: Parts, c: Collection, all: readonly DocumentFigure[], deviceId: string): void {
  const changeId = p.store.newChange();
  const owner: Evidence = { kind: 'owner', ref: deviceId, digest: '', observedAt: p.now };
  for (const f of all) {
    const row = findRow(t, f.recordId);
    if (!isDraftOf(row, f)) continue;
    const { id: recordId, rev } = row;
    p.store.remove(t, c, {
      ...{ recordId, rev, deviceId, changeId, origin: 'owner', evidence: [owner], labels: NONE },
    });
  }
}

/**
 * The owner takes the figures of a document with one tap: each is approved as its line shows it. One that they have left
 * out is no draft any more and is not asked again. All of it holds or nothing does.
 */
export function takeDocument(t: Tx, parts: Parts, p: Proposal, o: Accepted): void {
  const { queue, store, now } = parts;
  const change = p.change as unknown as DocumentChange;
  if (o.editedText !== undefined)
    throw new XinuError('invalid_argument', 'a figure is corrected in its row, and the card shows it then', {
      field: 'editedText',
    });
  const c = collectionOf(t, change);
  const out = change.figures.filter((f) => o.drop?.includes(f.recordId) === true);
  const taken = change.figures.filter((f) => !out.includes(f));
  for (const f of taken) {
    const row = findRow(t, f.recordId);
    if (row === null || row.deletedAt !== null || row.rev !== f.rev)
      throw new XinuError('conflict', 'a figure has changed since it was proposed', {
        reason: 'changed_since',
      });
    requireOnlyThis(t, c, f);
  }
  t.prepare("UPDATE proposals SET change = json_set(change, '$.out', json(?)) WHERE id = ?").run([
    JSON.stringify(out),
    p.id,
  ]);
  // Its answer comes first: a row that changes takes itself off a card that still waits.
  queue.accepted(t, p.id, o.deviceId);
  const owner: Evidence = { kind: 'owner', ref: o.deviceId, digest: '', observedAt: now };
  const today = dayOf(now, ownerZone(t)).name;
  const changeId = store.newChange();
  for (const f of taken) {
    const { name } = change.document;
    const values = {
      ...f.values,
      as_of: f.values['as_of'] ?? today,
      source: f.values['source'] ?? (f.page === undefined ? name : `${name}, page ${f.page}`),
    };
    complete(values);
    const asks = change.asks.filter((a) => a.recordId === f.recordId);
    store.write(t, {
      ...{ space: c.space, collection: c.slug, key: {}, recordId: f.recordId, rev: f.rev },
      ...{ origin: 'owner', deviceId: o.deviceId, changeId, values: { ...values, status: 'approved' } },
      evidence: [owner, ...asks.flatMap((a) => a.evidence)],
      labels: asks.map((a) => a.labels).reduce(unionLabels, NONE),
    });
  }
  takeAway(t, parts, c, out, o.deviceId);
}

/** None of them: the drafts go, and what is approved stays as it is. */
export function refuseDocument(t: Tx, parts: Parts, p: Proposal): void {
  const change = p.change as unknown as DocumentChange;
  const by = parts.queue.find(t, p.id)?.decidedBy;
  if (by !== undefined) takeAway(t, parts, collectionOf(t, change), change.figures, by);
}
