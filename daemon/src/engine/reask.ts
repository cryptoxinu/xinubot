import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Decision, ProposedAction, Trace } from '../policy/types.ts';
import type { Engine } from './engine.ts';
import { faultAt } from './fault.ts';
import { insert } from './freeze.ts';
import { sentByEngine } from './registry.ts';
import { readAction } from './rows.ts';
import type { Action, Gen } from './types.ts';

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The decision for an action that an earlier copy stands in the way of (R-102). */
export function duplicateDecision(a: Action, error: XinuError): Decision {
  const earlier = error.details?.['earlier'];
  return {
    ...{ answer: 'ask', floor: true, covers: [], choices: ['once', 'deny'] },
    rules: [...a.decision.rules, { step: 4, ruleId: 'dup.unresolved' }],
    earlier: isStrings(earlier) ? earlier : [],
  };
}

function proposedOf(a: Action, payload: Uint8Array): ProposedAction {
  return {
    ...a.facts,
    ...{ runId: a.runId, stepId: a.stepId, actionId: a.id, tool: a.tool, operation: a.operation },
    ...{ effect: 'external_effect', target: a.target, account: a.account ?? null, machine: a.machine },
    ...{ payload, labels: a.labels },
    ...(a.intentId === undefined ? {} : { intentId: a.intentId }),
  };
}

/**
 * The policy of now is stricter than the one that allowed this, or an earlier copy may have gone (rules 31 and 33).
 * The action is superseded and, for an ask, the same content is asked for again. Always throws what the caller gets.
 */
export async function askAgain(
  e: Engine,
  a: Action,
  payload: Uint8Array,
  gen: NonNullable<Gen>,
  why: { decision: Decision; trace: Trace | null; reason: 'stricter' | 'duplicate_unresolved' },
): Promise<never> {
  const { decision, trace, reason } = why;
  FAULT: await faultAt('before_reask_commit');
  const next = e.store.tx((t) => {
    if (readAction(t, a.id).state !== 'approved') throw new XinuError('conflict', 'the action has moved on');
    e.fence.check(t, a, gen);
    const isLast = decision.answer === 'block' || sentByEngine(a);
    if (isLast) trace?.note(t, a.id);
    e.states.supersede(t, a.id, reason);
    if (isLast) return null;
    const now = e.clock.now();
    const next = insert(e, t, {
      action: {
        ...{ runId: a.runId, stepId: a.stepId, tool: a.tool, operation: a.operation, machine: a.machine },
        ...{ target: a.target, payload, facts: a.facts, decision, binding: a.binding },
        labels: trace?.labels ?? a.labels,
        ...{ epoch: a.epoch, expiresAt: now + (a.expiresAt - a.createdAt) },
        ...(a.intentId === undefined ? {} : { intentId: a.intentId }),
      },
      digest: a.digest,
      ...(a.targetKey === undefined ? {} : { targetKey: a.targetKey }),
      ...(a.textDigest === undefined ? {} : { textDigest: a.textDigest }),
    });
    trace?.note(t, next.id);
    return next;
  });
  FAULT: await faultAt('after_reask_commit');
  if (decision.answer === 'block') throw new XinuError('policy_blocked', 'the policy now refuses this');

  const details: JsonObject = { earlier: decision.earlier };
  if (next !== null) {
    details['actionId'] = next.id;
    try {
      await e.gate.requestApproval(proposedOf(next, payload));
    } catch (failure) {
      // Nobody can answer what has no card.
      e.store.tx((t) => {
        if (readAction(t, next.id).state === 'proposed') e.states.supersede(t, next.id, 'ask_failed');
      });
      throw failure;
    }
  }
  if (reason === 'duplicate_unresolved')
    throw new XinuError('duplicate_unresolved', 'an earlier copy may have gone', details);
  throw new XinuError('needs_approval', 'the policy now asks for this', details);
}
