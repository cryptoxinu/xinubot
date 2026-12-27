import type { JsonObject, RecordMetric } from '@xinu/proto';
import type { Proposals } from '../bots/proposals.ts';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { requireTheirs } from '../gateway/held.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { isObject, unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { FIGURES } from '../voices/claims.ts';
import { isApproved, keepsDrafts } from './drafts.ts';
import { sourceOf } from './query.ts';
import { refuse } from './refuse.ts';
import { deciders, findRow, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import type { Ask, Collection, Evidence, RowOf, Values, Written } from './types.ts';
import { isDay, same, shown } from './values.ts';

const fields = ['metric', 'period', 'value', 'unit', 'source', 'as_of'];

/** The card holds a complete snapshot. Only the fields waiting for permission are absent from the row. */
function snapshot(row: RowOf, asks: readonly Ask[]): { recordId: string; rev: number; values: Values } {
  const values: Values = Object.fromEntries(fields.map((field) => [field, row.data[field] ?? null]));
  for (const a of asks) values[a.field] = a.after;
  // A replacement cannot borrow the day on which the owner approved the old amount.
  if (isApproved(row.data)) values['as_of'] = null;
  return { recordId: row.id, rev: row.rev, values };
}

/** All the cards against an earlier revision are obsolete, including when an ordinary row edit won. */
export function lapseFigures(t: Tx, queue: Proposals, id: string): void {
  const cards = t
    .prepare(
      `SELECT id FROM proposals WHERE kind = 'tracker_field' AND state = 'open'
       AND source ->> '$.metric.recordId' = ?`,
    )
    .all([id]);
  for (const card of cards) queue.lapse(t, String(card['id']));
}

export function offerFigure(
  t: Tx,
  queue: Proposals,
  c: Collection,
  row: RowOf,
  asks: readonly Ask[],
  from: { runId?: string; threadId?: string },
): string[] {
  if (isApproved(row.data) && asks.length === 0) return [];
  const metric = snapshot(row, asks);
  const { values } = metric;
  const run = from.runId === undefined ? null : readRun(t, from.runId);
  const by = new Set(deciders(revisionsOf(t, row.id)).values());
  const evidence = [...by, ...asks].flatMap((x) => x.evidence.map((e) => e.ref));
  const labels = [row.labels, ...asks.map((a) => a.labels)].reduce(unionLabels, {
    ...NONE,
    private: true,
    privateSources: [sourceOf(c)],
  });
  const diff = fields.map((f) => `${f}: ${shown(values[f])}`);
  if (isApproved(row.data))
    diff.push(`Previously approved: ${shown(row.data['value'])} ${shown(row.data['unit'])}`);
  const source = {
    ...(from.threadId === undefined ? {} : { threadId: from.threadId }),
    ...(run === null ? {} : { threadId: run.threadId, runId: run.id, bot: run.bot }),
    records: [row.id],
    evidence: [...new Set(evidence)],
    metric,
  };
  try {
    return [
      queue.queue(t, {
        kind: 'tracker_field',
        target: `${c.space}/${c.slug}`,
        spaces: [c.space],
        origin: asks[0]?.origin ?? row.origin,
        labels,
        tainted: labels.untrusted,
        source,
        recordId: row.id,
        metricRev: row.rev,
        diff: diff.join('\n'),
        change: { space: c.space, collection: c.slug, metricRev: row.rev, asks } as unknown as JsonObject,
        // The queue's canonical form only takes whole numbers. The ordered snapshot preserves every decimal.
        same: { recordId: row.id, values: JSON.stringify(values), from: source.evidence.toSorted() },
      }),
    ];
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return [];
    throw e;
  }
}

function complete(values: Values): void {
  for (const field of ['metric', 'period', 'unit', 'source']) {
    const v = values[field];
    if (typeof v !== 'string' || v.trim() === '') refuse(field, 'is needed to approve a figure');
  }
  if (typeof values['value'] !== 'number') refuse('value', 'is needed to approve a figure');
  const day = values['as_of'];
  if (typeof day !== 'string' || !isDay(day)) refuse('as_of', 'is needed to approve a figure');
}

export function decideFigure(
  t: Tx,
  queue: Proposals,
  store: RecordStore,
  c: Collection,
  op: RecordMetric,
  device: CallContext,
  owner: Evidence,
): Written {
  const { deviceId, kind } = device;
  requireTheirs(t, { id: deviceId, kind });
  const { recordId, rev, proposalId, decision } = op;
  if (!new Visibility(t, deviceId).shows('proposalId', proposalId)) hidden('proposal');
  const p = queue.find(t, proposalId);
  const row = findRow(t, recordId);
  const conflict = new XinuError('conflict', 'the figure has changed since it was proposed', {
    reason: 'changed_since',
  });
  if (
    c.slug !== FIGURES ||
    !keepsDrafts(c) ||
    row === null ||
    row.space !== c.space ||
    row.collection !== c.slug ||
    row.deletedAt !== null ||
    row.rev !== rev ||
    p === null ||
    p.kind !== 'tracker_field' ||
    p.state !== 'open' ||
    p.target !== `${c.space}/${c.slug}` ||
    !isObject(p.source) ||
    !isObject(p.change) ||
    p.change['metricRev'] !== rev ||
    p.change['space'] !== c.space ||
    p.change['collection'] !== c.slug ||
    !Array.isArray(p.change['asks'])
  )
    throw conflict;
  const asks = p.change['asks'] as unknown as Ask[];
  if (
    asks.some(
      (a) =>
        a.recordId !== recordId ||
        !fields.includes(a.field) ||
        !same(row.data[a.field], a.before) ||
        !a.evidence.length ||
        !Object.entries(a.together ?? {}).every(([f, before]) => same(row.data[f], before)),
    )
  )
    throw conflict;
  const metric = snapshot(row, asks);
  if (!same(p.source['metric'], metric)) throw conflict;
  const proposed = metric.values;
  const edits = op.values ?? {};
  if (decision !== 'change' && op.values !== undefined) refuse('values', 'are only for Change');
  const by = { recordId, rev, deviceId, origin: 'owner' } as const;
  if (decision === 'reject') {
    queue.rejected(t, proposalId, deviceId);
    if (isApproved(row.data)) return { id: recordId, rev, change: 'unchanged' };
    return store.remove(t, c, { ...by, evidence: [owner], labels: NONE });
  }
  if (decision === 'change') {
    if (
      Object.keys(edits).some((f) => !fields.includes(f)) ||
      !Object.entries(edits).some(([f, v]) => !same(v, proposed[f]))
    )
      refuse('values', 'must change a field of the proposed figure');
  } else if (decision === 'approve') complete(proposed);
  else return refuse('decision', 'is not a figure decision');

  // Keep the proof for each value taken from outside. A correction by hand has the device as its proof.
  const taken = asks.filter((a) => !Object.hasOwn(edits, a.field) || same(edits[a.field], a.after));
  const evidence = [owner, ...taken.flatMap((a) => a.evidence)];
  const labels = taken.map((a) => a.labels).reduce(unionLabels, NONE);
  const threadId = p.source['threadId'];
  queue.accepted(t, proposalId, deviceId);
  const { record } = store.write(
    t,
    {
      ...by,
      space: c.space,
      collection: c.slug,
      key: {},
      evidence,
      labels,
      values: { ...proposed, ...edits, status: decision === 'approve' ? 'approved' : 'draft' },
    },
    typeof threadId === 'string' ? { reviewThread: threadId } : {},
  );
  if (record.change === 'unchanged') throw conflict;
  return record;
}
