import type { ApprovalCard } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import {
  type ApprovalOutcome,
  type Decision,
  type DispatchGate,
  type ProposedAction,
  StricterAnswer,
} from '../../src/policy/types.ts';
import { actionsWhere, readAction } from '../../src/engine/rows.ts';
import type { Action } from '../../src/engine/types.ts';
import type { Store, Tx } from '../../src/store/index.ts';
import { NO_LABELS } from './temp-store.ts';

export const decision = (answer: Decision['answer'], more: Partial<Decision> = {}): Decision => ({
  ...{ answer, floor: false, rules: [], covers: [], earlier: [], choices: ['once', 'deny'] },
  ...more,
});

/**
 * Stands for the policy engine (L06): the duplicate check of R-102 with its simplest rule, one use for each approval,
 * and whatever answer a test sets for the second look.
 */
export class FakeGate implements DispatchGate {
  /** What the second look answers for an action allowed by policy or a grant. */
  second: (a: Action) => Decision = () => decision('allow');
  /** Throws instead of allowing. */
  refuse: ((a: Action) => void) | null = null;
  /** Earlier actions that a signed approval names. */
  readonly despite = new Map<string, string[]>();
  readonly asked: ProposedAction[] = [];
  failsToAsk = false;
  calls = 0;
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }

  verifyAndConsume(t: Tx, actionId: string): void {
    this.calls += 1;
    const a = readAction(t, actionId);
    this.refuse?.(a);
    if (a.targetKey !== undefined || a.intentId !== undefined) {
      const earlier = actionsWhere(
        t,
        `id <> ? AND state IN ('dispatched', 'unconfirmed') AND target_key = ? AND (intent_id = ? OR text_digest = ?)`,
        [a.id, a.targetKey ?? '', a.intentId ?? '', a.textDigest ?? ''],
      )
        .map((x) => x.id)
        .filter((id) => this.despite.get(a.id)?.includes(id) !== true);
      if (earlier.length > 0) throw new XinuError('duplicate_unresolved', 'an earlier copy', { earlier });
    }
    const by = a.authorisedBy ?? '';
    if (by.startsWith('approval:')) {
      const { changes } = t
        .prepare('UPDATE approvals SET consumed_at = 1 WHERE id = ? AND consumed_at IS NULL')
        .run([by.slice('approval:'.length)]);
      if (changes !== 1) throw new XinuError('approval_mismatch', 'the approval was used');
      return;
    }
    const now = this.second(a);
    if (now.answer !== 'allow') throw new StricterAnswer(now);
  }

  requestApproval(p: ProposedAction): Promise<ApprovalOutcome> {
    if (this.failsToAsk) return Promise.reject(new XinuError('tool_failed', 'no card'));
    this.asked.push(p);
    const actionId = p.actionId ?? '';
    const cardId = this.#store().tx((t) => {
      const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([p.runId]);
      return t.putCard({
        ...{ kind: 'approval', threadId: String(run?.['thread_id']), runId: p.runId, actionId },
        ...{ createdBy: 'engine', labels: NO_LABELS, body: cardFor(actionId) },
      });
    });
    return Promise.resolve({ actionId, cardId, expiresAt: 0 });
  }
}

/** A whole card; the engine reads none of it. */
export const cardFor = (actionId: string): ApprovalCard => ({
  ...{ actionId, summary: 'Send it', target: {}, machine: 'host', payload: 'cA==', digestInput: '{}' },
  ...{ expiresAt: 0, epoch: 1, policyVersion: 1, rule: 'test', floor: false },
  ...{ earlier: [], choices: ['once'], covers: [] },
});
