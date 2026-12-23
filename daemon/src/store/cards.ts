import type { CardKind, CardRecord, CardState, Json, JsonObject, Labels } from '@xinu/proto';
import type { Row } from './driver.ts';
import { append } from './events.ts';
import { type Open, cleaned, fail, json, maybe, requireLabels, text } from './tx.ts';

type Content<C> = C extends { kind: infer K; body: infer B } ? { kind: K; body: B } : never;
/** The kind of a card with the body that belongs to it. */
export type CardContent = Content<CardRecord>;

export type NewCard = {
  id?: string;
  threadId: string;
  runId?: string;
  createdBy: 'bot' | 'engine';
  actionId?: string;
  labels: Labels;
} & CardContent;
/** `resolvedBy` is the device that answered, or null when code settled the card. */
export type CardPatch = { body?: CardContent['body']; labels?: Labels; actionId?: string } & (
  { state?: Exclude<CardState, 'resolved'> } | { state: 'resolved'; resolvedBy: string | null }
);

const ENGINE_ONLY: readonly CardKind[] = [
  'draft',
  'approval',
  'challenge',
  'sign_in',
  'proposal',
  'grant_renewal',
  'notice',
];

/** A card as clients see it. */
export function cardRecord(r: Row): CardRecord {
  return {
    ...{ id: text(r, 'id'), threadId: text(r, 'thread_id'), kind: text(r, 'kind'), state: text(r, 'state') },
    ...{ body: json(r, 'body'), createdBy: text(r, 'created_by') },
    ...maybe('runId', r['run_id']),
    ...maybe('resolvedBy', r['resolved_by']),
    ...maybe('resolvedAt', r['resolved_at']),
  } as unknown as CardRecord;
}

function announce(o: Open, type: 'card.created' | 'card.updated', id: string): void {
  const row = o.db.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such card');
  o.inboxTouched = true;
  append(o, { type, threadId: text(row, 'thread_id'), payload: { card: cardRecord(row) } });
}

export function putCard(o: Open, c: NewCard): string {
  requireLabels(c.labels);
  if (c.createdBy !== 'engine' && ENGINE_ONLY.includes(c.kind)) {
    fail('invalid_argument', `only the engine makes a card of kind ${c.kind}`);
  }
  const id = c.id ?? o.newId('crd');
  o.db
    .prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, created_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
    )
    .run([
      ...[id, c.threadId, c.runId ?? null, c.kind, JSON.stringify(cleaned(o, c.body as unknown as Json))],
      ...[c.createdBy, c.actionId ?? null, JSON.stringify(c.labels), o.clock.now()],
    ]);
  announce(o, 'card.created', id);
  return id;
}

/** Changes a card. The first final answer stands: a later one is told who gave it and when. */
export function updateCard(o: Open, id: string, patch: CardPatch): void {
  const row = o.db.prepare('SELECT state, resolved_by, resolved_at FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such card');
  const from = text(row, 'state') as CardState;
  const to = patch.state ?? from;
  if (patch.state !== undefined && from !== 'open' && !(from === 'expired' && to === 'resolved')) {
    fail('conflict', 'the card has its answer', {
      ...maybe('resolvedBy', row['resolved_by']),
      ...(maybe('resolvedAt', row['resolved_at']) as JsonObject),
    });
  }
  const resolved = patch.state === 'resolved' ? patch : undefined;
  if (resolved !== undefined && resolved.resolvedBy === undefined) {
    fail('invalid_argument', 'say which device resolved the card, or null');
  }
  if (patch.labels !== undefined) requireLabels(patch.labels);
  const given = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));
  o.db
    .prepare(
      `UPDATE cards SET state = ?, body = ifnull(?, body), labels = ifnull(?, labels), action_id = ifnull(?, action_id),
         resolved_by = ifnull(?, resolved_by), resolved_at = ifnull(?, resolved_at) WHERE id = ?`,
    )
    .run([
      ...[
        to,
        given(patch.body === undefined ? undefined : cleaned(o, patch.body as unknown as Json)),
        given(patch.labels),
      ],
      ...[
        patch.actionId ?? null,
        resolved?.resolvedBy ?? null,
        resolved === undefined ? null : o.clock.now(),
        id,
      ],
    ]);
  announce(o, 'card.updated', id);
}
