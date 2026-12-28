import type { Json, MessageRecord, ProposalRecord, SnapshotRun } from '@xinu/proto';
import { PROVIDER } from '../engine/types.ts';
import type { Row, SqlDriver } from '../store/index.ts';
import { guestOf } from '../store/guests.ts';
import { type AnsweredBy, shownAnsweredBy } from '../store/messages.ts';
import { isObject } from '../store/tx.ts';
import { chipsIn, visibleBlocks } from '../vault/chip.ts';
import type { Visibility } from './private.ts';

export { threadRecord } from '../store/thread-record.ts';

const maybe = <K extends string>(name: K, v: unknown): Record<K, never> | object =>
  v === null || v === undefined ? {} : { [name]: v };
const parsed = (v: unknown): unknown => JSON.parse(String(v)) as Json;

/** `rows`: where the items are read that the message names. */
export function messageRecord(rows: Pick<SqlDriver, 'prepare'>, r: Row, seen: Visibility): MessageRecord {
  const stored = parsed(r['blocks']) as MessageRecord['blocks'];
  const blocks = visibleBlocks(stored, (item, source = String(r['id'])) => seen.standIn(item, source));
  const chips = chipsIn(rows, blocks);
  return {
    ...{ id: String(r['id']), threadId: String(r['thread_id']) },
    role: r['role'] as MessageRecord['role'],
    source: r['source'] as MessageRecord['source'],
    origin: r['origin'] as MessageRecord['origin'],
    blocks,
    createdAt: Number(r['created_at']),
    ...maybe('deviceId', r['device_id']),
    ...maybe('clientOpId', r['client_op_id']),
    ...maybe('runId', r['run_id']),
    ...(chips.length === 0 ? {} : { chips }),
    ...(typeof r['answered_by'] === 'string'
      ? shownAnsweredBy(JSON.parse(r['answered_by']) as AnsweredBy)
      : {}),
    ...guestOf(rows, {
      ...{ threadId: String(r['thread_id']), role: String(r['role']), source: String(r['source']) },
      ...(typeof r['run_id'] === 'string' ? { runId: r['run_id'] } : {}),
    }),
  };
}

export const snapshotRun = (r: Row): SnapshotRun => ({
  ...{ threadId: String(r['thread_id']), startedAt: Number(r['created_at']) },
  run: {
    ...{ runId: String(r['id']), state: r['state'] as SnapshotRun['run']['state'] },
    ...maybe('reason', r['state_reason']),
    ...maybe('needs', r['needs']),
    ...(r['state_reason'] === PROVIDER ? maybe('until', r['wait_until']) : {}),
  },
});

/** Project the decision's flag even for existing cards, without exposing the private field changes. */
function proposalSource(r: Row): Json {
  const source = parsed(r['source']) as Json;
  if (r['kind'] !== 'tracker_field' || !isObject(source) || !isObject(source['metric'])) return source;
  const change = parsed(r['change'] ?? 'null');
  if (!isObject(change) || typeof change['correction'] !== 'boolean') return source;
  return { ...source, metric: { ...source['metric'], correction: change['correction'] } };
}

export const proposalRecord = (r: Row): ProposalRecord => ({
  ...{ id: String(r['id']), kind: r['kind'] as ProposalRecord['kind'], target: String(r['target']) },
  ...{ diff: String(r['diff']), origin: r['origin'] as ProposalRecord['origin'] },
  ...{ source: proposalSource(r), tainted: r['tainted'] === 1 },
  ...{ state: r['state'] as ProposalRecord['state'], createdAt: Number(r['created_at']) },
  ...maybe('diffBlob', r['diff_blob']),
  ...maybe('contradicts', r['contradicts']),
  ...maybe('decidedBy', r['decided_by']),
});
