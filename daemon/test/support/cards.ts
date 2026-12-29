import type { ApprovalCard, DigestItem, JsonObject } from '@xinu/proto';
import type { CardContent } from '../../src/store/index.ts';
import type { FakeGateway } from './fake-gateway.ts';
import { sample } from './routes.ts';
import { NO_LABELS } from './temp-store.ts';

/** Puts a card into a thread as the engine does. */
export const putCard = (
  g: FakeGateway,
  threadId: string,
  content: CardContent,
  o: { actionId?: string; runId?: string; fallback?: string } = {},
): string =>
  g.host.store.tx((t) => t.putCard({ threadId, createdBy: 'engine', labels: NO_LABELS, ...content, ...o }));

export const question = (prompt = 'Which one?'): CardContent => ({
  kind: 'question',
  body: { prompt, options: ['the red one', 'the blue one'], allowFreeText: true },
});

export const digest = (...ids: string[]): CardContent => ({
  kind: 'digest',
  body: {
    ...{ title: 'This morning', range: { from: 0, to: 1, gaps: [] }, leftOut: 0 },
    items: ids.map((id) => ({
      ...sample<DigestItem>('DigestItem'),
      ...{ id, title: id, asksOwner: true, done: false },
    })),
  },
});

let made = 0;
/** An action that waits, with its approval card. */
export function putAction(
  g: FakeGateway,
  threadId: string,
  runId: string,
  { decision = {}, at = 0 }: { decision?: JsonObject; at?: number } = {},
): { actionId: string; cardId: string } {
  const actionId = `act_${String(++made).padStart(26, '0')}`;
  g.host.store.tx((t) => {
    t.prepare(
      `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, binding, target, machine, payload_blob,
         digest, labels, facts, policy_version, decision, epoch, state, expires_at, created_at)
       VALUES (?, ?, 'stp', 'primary', 'work', 'mail', 'send', 1, '{}', 'mac', 'x', 'x', '{}', '{}', 1, ?, 1,
         'proposed', 0, ?)`,
    ).run([actionId, runId, JSON.stringify(decision), at]);
  });
  const cardId = putCard(
    g,
    threadId,
    { kind: 'approval', body: { ...sample<ApprovalCard>('ApprovalCard'), actionId } },
    { actionId, runId },
  );
  return { actionId, cardId };
}
