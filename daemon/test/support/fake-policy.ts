import type { ErrorCode } from '@xinu/proto';
import type { ApprovalOutcome, Decision, ProposedAction } from '../../src/policy/types.ts';
import type { Judge } from '../../src/tools/policy-port.ts';
import type { Tx } from '../../src/store/index.ts';
import { type FakeGate, decision } from './fake-gate.ts';

type Answer = Decision | ((p: ProposedAction) => Decision);

/**
 * Stands for the policy engine (L06). It asks for everything that a test has not named with its tool and operation, so
 * a test says what it lets through and nothing passes by accident.
 */
export class FakePolicy implements Judge {
  /** By `<tool>.<operation>`. */
  readonly answers = new Map<string, Answer>();
  /** Everything that was judged. */
  readonly judged: ProposedAction[] = [];
  usual: Answer = decision('ask');
  readonly #gate: () => FakeGate;

  constructor(gate: () => FakeGate) {
    this.#gate = gate;
  }

  allow(...names: string[]): void {
    for (const n of names) this.answers.set(n, decision('allow'));
  }

  evaluate(p: ProposedAction): Promise<Decision> {
    this.judged.push(p);
    const answer = this.answers.get(`${p.tool}.${p.operation}`) ?? this.usual;
    return Promise.resolve(typeof answer === 'function' ? answer(p) : answer);
  }
  refusalCode(d: Decision): ErrorCode {
    return d.rules.some((r) => r.ruleId === 'address.use_search') ? 'use_search' : 'policy_blocked';
  }
  requestApproval(p: ProposedAction): Promise<ApprovalOutcome> {
    return this.#gate().requestApproval(p);
  }
  verifyAndConsume(t: Tx, actionId: string): void {
    this.#gate().verifyAndConsume(t, actionId);
  }
}
