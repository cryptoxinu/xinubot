import type { Json, Labels, MessageRecord, ProposalRecord, SnapshotRun, ThreadRecord } from '@xinu/proto';
import { PROVIDER } from '../engine/types.ts';
import type { Row, SqlDriver } from '../store/index.ts';
import { type AnsweredBy, shownAnsweredBy } from '../store/messages.ts';
import { chipsIn } from '../vault/chip.ts';

const maybe = <K extends string>(name: K, v: unknown): Record<K, never> | object =>
  v === null || v === undefined ? {} : { [name]: v };
const parsed = (v: unknown): unknown => JSON.parse(String(v)) as Json;

export const threadRecord = (r: Row): ThreadRecord => ({
  ...{ id: String(r['id']), bot: String(r['bot']), space: String(r['space']), title: String(r['title']) },
  ...{ sessionNo: Number(r['session_no']), labels: parsed(r['labels']) as Labels },
  createdAt: Number(r['created_at']),
  ...maybe('modelChoice', r['model_choice']),
  ...maybe('privateTo', r['private_to']),
  ...maybe('archivedAt', r['archived_at']),
  ...forkedFrom(r),
});
/** What a talk goes on from, as the apps are told of it. */
export const forkedFrom = (r: Row): Pick<ThreadRecord, 'forkedFrom'> =>
  typeof r['forked_from'] !== 'string'
    ? {}
    : {
        forkedFrom: {
          ...{ threadId: r['forked_from'], messageId: String(r['forked_message']) },
          seq: Number(r['forked_seq']),
        },
      };

/** `rows`: where the items are read that the message names. */
export function messageRecord(rows: Pick<SqlDriver, 'prepare'>, r: Row): MessageRecord {
  const blocks = parsed(r['blocks']) as MessageRecord['blocks'];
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

export const proposalRecord = (r: Row): ProposalRecord => ({
  ...{ id: String(r['id']), kind: r['kind'] as ProposalRecord['kind'], target: String(r['target']) },
  ...{ diff: String(r['diff']), origin: r['origin'] as ProposalRecord['origin'] },
  ...{ source: parsed(r['source']) as Json, tainted: r['tainted'] === 1 },
  ...{ state: r['state'] as ProposalRecord['state'], createdAt: Number(r['created_at']) },
  ...maybe('diffBlob', r['diff_blob']),
  ...maybe('contradicts', r['contradicts']),
  ...maybe('decidedBy', r['decided_by']),
});
