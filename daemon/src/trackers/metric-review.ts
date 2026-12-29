import type { Json, JsonObject, RecordMetric } from '@xinu/proto';
import type { Proposal, Proposals } from '../bots/proposals.ts';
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
import {
  correctsInDocument,
  documentOf,
  documentsWith,
  isOfDocument,
  joinDocument,
  leaveDocuments,
} from './metric-document.ts';
import { deciders, findRow, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import type { Ask, Collection, Evidence, RowOf, Values, Written } from './types.ts';
import { isDay, same, sameKey, shown } from './values.ts';

const fields = ['metric', 'period', 'value', 'unit', 'source', 'as_of'];

/** Rule 12 follows the statement in the mail, even after removing its row. Check before allocating a new one. */
export function rejectedMailFigure(
  t: Tx,
  c: Collection,
  threadId: string,
  ref: string,
  values: Values,
): boolean {
  const rejected = t
    .prepare(
      `SELECT p.source -> '$.metric.values' AS figure FROM proposals p
       JOIN threads original ON original.id = p.source ->> '$.threadId'
       JOIN threads here ON here.id = ? AND here.space = original.space
       WHERE p.kind = 'tracker_field' AND p.state = 'rejected' AND p.target = ?
         AND (original.private_to IS NULL OR original.private_to = here.private_to)
         AND p.source ->> '$.metric.values.source' = ?
         AND EXISTS (SELECT 1 FROM json_each(p.source, '$.evidence') WHERE value = ?)`,
    )
    .all([threadId, `${c.space}/${c.slug}`, ref, ref]);
  return rejected.some(({ figure }) => {
    const previous = JSON.parse(String(figure)) as Values;
    return ['metric', 'period', 'unit', 'value'].every((f) => sameKey(previous[f], values[f]));
  });
}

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
  leaveDocuments(t, queue, id);
}

/** Undo can restore the draft's own card, but not a separate correction to either revision. */
export function requireSafeFigureUndo(t: Tx, row: RowOf, priorRev: number): void {
  if (row.collection !== FIGURES) return;
  // Older cards have no correction marker. Keep the evidence if they still hold proposed fields.
  const correction = t
    .prepare(
      `SELECT 1 FROM proposals WHERE kind = 'tracker_field' AND target = ?
       AND coalesce(source ->> '$.metric.recordId', change ->> '$.asks[0].recordId') = ?
       AND coalesce(change ->> 'correction', json_array_length(change, '$.asks') > 0)
       AND ((state = 'open' AND change ->> 'metricRev' = ?)
         OR (state IN ('accepted', 'lapsed') AND change ->> 'metricRev' = ?)) LIMIT 1`,
    )
    .get([`${row.space}/${row.collection}`, row.id, row.rev, priorRev]);
  if (correction !== undefined || correctsInDocument(t, row.id))
    throw new XinuError('conflict', 'undo would lose a correction to this figure', {
      reason: 'figure_correction',
    });
}

export function offerFigure(
  t: Tx,
  queue: Proposals,
  c: Collection,
  row: RowOf,
  asks: readonly Ask[],
  from: { runId?: string; threadId?: string; correction?: boolean },
): string[] {
  if (isApproved(row.data) && asks.length === 0) return [];
  const metric = snapshot(row, asks);
  const { values } = metric;
  const run = from.runId === undefined ? null : readRun(t, from.runId);
  const revisions = revisionsOf(t, row.id);
  const by = new Set(deciders(revisions).values());
  // Both restoration and replay need the same key, distinct from any earlier rejection.
  const latest = revisions.at(-1)?.id;
  const restored = revisions.some((x) => x.undoneBy === latest);
  const evidence = [...by, ...asks].flatMap((x) => x.evidence.map((e) => e.ref));
  const labels = [row.labels, ...asks.map((a) => a.labels)].reduce(unionLabels, {
    ...NONE,
    private: true,
    privateSources: [sourceOf(c)],
  });
  const diff = fields.map((f) => `${f}: ${shown(values[f])}`);
  if (isApproved(row.data))
    diff.push(`Previously approved: ${shown(row.data['value'])} ${shown(row.data['unit'])}`);
  const talk = {
    ...(from.threadId === undefined ? {} : { threadId: from.threadId }),
    ...(run === null ? {} : { threadId: run.threadId, runId: run.id, bot: run.bot }),
  };
  const document = documentOf(t, row, asks);
  const joined =
    document === null
      ? null
      : joinDocument(t, queue, c, {
          ...{ document, asks, from: talk },
          figure: {
            // An approved figure that waits for another value is a correction, whoever wrote it.
            ...{ ...metric, correction: isApproved(row.data) },
            ...(document.page === undefined ? {} : { page: document.page }),
          },
        });
  if (joined !== null && joined.id !== null) return [joined.id];
  const source = {
    ...talk,
    ...(document === null ? {} : { document }),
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
        change: {
          space: c.space,
          collection: c.slug,
          metricRev: row.rev,
          asks,
          correction: from.correction === true,
        } as unknown as JsonObject,
        // The queue's canonical form only takes whole numbers. The ordered snapshot preserves every decimal.
        same: {
          recordId: row.id,
          values: JSON.stringify(values),
          from: source.evidence.toSorted(),
          ...(restored ? { restored: row.rev } : {}),
        },
        ...(joined?.before === undefined ? {} : { instead: joined.before }),
      }),
    ];
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return [];
    throw e;
  }
}

/** Undo restores the draft's own review, including any protected values still held only on its card. */
export function restoreFigure(t: Tx, queue: Proposals, c: Collection, id: string, priorRev: number): void {
  const row = findRow(t, id);
  if (row === null || row.deletedAt !== null || isApproved(row.data)) return;
  const prior = t
    .prepare(
      `SELECT id FROM proposals WHERE kind = 'tracker_field' AND source ->> '$.metric.recordId' = ?
       AND change ->> 'metricRev' = ? AND coalesce(change ->> 'correction', 0) = 0
       UNION SELECT p.id FROM proposals p, json_each(p.change, '$.figures') f WHERE p.kind = 'tracker_field'
       AND f.value ->> 'recordId' = ? AND f.value ->> 'rev' = ? AND f.value ->> 'correction' = 0
       ORDER BY id LIMIT 1`,
    )
    .get([id, priorRev, id, priorRev]);
  const p = prior === undefined ? null : queue.find(t, String(prior['id']));
  const threadId = p !== null && isObject(p.source) ? p.source['threadId'] : undefined;
  const asks = p === null ? [] : asksOn(p, id);
  offerFigure(t, queue, c, row, asks, typeof threadId === 'string' ? { threadId } : {});
}

/** What a card holds of one figure. That of a document holds the fields of others, too. */
const asksOn = ({ change }: Pick<Proposal, 'change'>, recordId: string): Ask[] =>
  isObject(change) && Array.isArray(change['asks'])
    ? (change['asks'] as unknown as Ask[]).filter((a) => a.recordId === recordId)
    : [];

export function complete(values: Values): void {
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
  const marker = p.change['correction'];
  if (marker !== undefined && typeof marker !== 'boolean') throw conflict;
  if (!same(p.source['metric'], marker === undefined ? metric : { ...metric, correction: marker }))
    throw conflict;
  const proposed = metric.values;
  const edits = op.values ?? {};
  if (decision !== 'change' && op.values !== undefined) refuse('values', 'are only for Change');
  const by = { recordId, rev, deviceId, origin: 'owner' } as const;
  // Older cards have no marker. A first mail draft already held its source, but neither amount nor date.
  const correction =
    marker ??
    (asks.length > 0 &&
      (row.origin === 'owner' ||
        row.data['value'] !== undefined ||
        row.data['as_of'] !== undefined ||
        !same(row.data['source'], proposed['source'])));
  if (decision === 'reject' && (isApproved(row.data) || correction)) {
    queue.rejected(t, proposalId, deviceId);
    return { id: recordId, rev, change: 'unchanged' };
  }
  // Corrections arrive without a revision. Settle competing evidence before any write can lapse it.
  const pending = t
    .prepare(
      `SELECT 1 FROM proposals WHERE kind = 'tracker_field' AND state = 'open'
       AND source ->> '$.metric.recordId' = ? AND change ->> 'metricRev' = ? AND id <> ?
       AND coalesce(change ->> 'correction', id > ?) LIMIT 1`,
    )
    .get([recordId, rev, proposalId, proposalId]);
  if (pending !== undefined || correctsInDocument(t, recordId)) throw conflict;
  if (decision === 'reject') {
    queue.rejected(t, proposalId, deviceId);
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

/** Those on which this figure waits, by itself or with others of its document. */
const cardsOf = (t: Tx, row: RowOf): string[] => [
  ...t
    .prepare(
      `SELECT id FROM proposals WHERE kind = 'tracker_field' AND state = 'open'
       AND source ->> '$.metric.recordId' = ? AND change ->> 'metricRev' = ? ORDER BY id`,
    )
    .all([row.id, row.rev])
    .map((x) => String(x['id'])),
  ...documentsWith(t, row.id).map((x) => x.id),
];

/**
 * What waits for the owner about a figure, and the value that they would approve: the one on its card, else that of the
 * row. `isFromOutside`: it is no word of theirs, but from a mail, a page or a file.
 */
export function offeredOf(
  t: Tx,
  queue: Proposals,
  row: RowOf,
): { cards: string[]; value: Json | undefined; isFromOutside: boolean } {
  const cards = cardsOf(t, row);
  const asks = cards.flatMap((id) => {
    const p = queue.find(t, id);
    return p === null ? [] : asksOn(p, row.id);
  });
  // Words of the owner can be read in a talk that has seen a mail. What stands in them is theirs all the same.
  const isOwners = ({ evidence }: { evidence: readonly Evidence[] }): boolean =>
    evidence.some((e) => e.kind === 'owner' && e.field === 'value');
  const ask = asks.find((a) => a.field === 'value');
  if (ask !== undefined)
    return {
      ...{ cards, value: ask.after },
      isFromOutside: !isOwners(ask) && (ask.origin === 'untrusted' || ask.labels.untrusted),
    };
  const by = deciders(revisionsOf(t, row.id)).get('value');
  const isTheirs = by === undefined || by.origin === 'owner' || isOwners(by);
  return {
    ...{ cards, value: row.data['value'] },
    isFromOutside:
      !isTheirs && (by.origin === 'untrusted' || by.origin === 'imported' || by.labels.untrusted),
  };
}

/** The cards on which a figure waits. One that has none gets its own again. */
export function waitingCards(
  t: Tx,
  queue: Proposals,
  c: Collection,
  row: RowOf,
  from: { runId?: string },
): string[] {
  const { cards } = offeredOf(t, queue, row);
  return cards.length > 0 ? cards : offerFigure(t, queue, c, row, [], from);
}

/**
 * The owner has said in a talk that this figure is right, as it stands or with what they said beside it. It is approved as
 * by their hand. What waits on its one card is taken with it. Of two cards nobody has said which, so they stay as they are.
 */
export function approveByOrder(
  t: Tx,
  queue: Proposals,
  store: RecordStore,
  c: Collection,
  row: RowOf,
  o: { values: Values; deviceId: string; owner: Evidence; today: string; changeId: string },
): Written {
  const [card] = cardsOf(t, row);
  const isOther = Object.keys(o.values).length > 0;
  const p = isOther || card === undefined ? null : queue.find(t, card);
  if (p === null && !isOther && isApproved(row.data))
    return { id: row.id, rev: row.rev, change: 'unchanged' };
  const asks = p === null ? [] : asksOn(p, row.id);
  const { values: there } = snapshot(row, asks);
  const values: Values = {
    ...there,
    ...o.values,
    as_of: o.values['as_of'] ?? there['as_of'] ?? o.today,
    source: o.values['source'] ?? there['source'] ?? 'the owner, in a chat',
  };
  complete(values);
  // The other figures of a document go on waiting: the row takes itself off their card.
  if (p !== null && !isOfDocument(p.change)) queue.accepted(t, p.id, o.deviceId);
  const { record } = store.write(t, {
    ...{ recordId: row.id, rev: row.rev, deviceId: o.deviceId, origin: 'owner', changeId: o.changeId },
    ...{ space: c.space, collection: c.slug, key: {}, values: { ...values, status: 'approved' } },
    evidence: [o.owner, ...asks.flatMap((a) => a.evidence)],
    labels: asks.map((a) => a.labels).reduce(unionLabels, NONE),
  });
  return record;
}
