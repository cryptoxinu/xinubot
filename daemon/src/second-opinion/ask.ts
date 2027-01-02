import type { JsonObject, Labels } from '@xinu/proto';
import type { Budget } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { AllowedChain, ModelClient, ModelRef } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import { BudgetGate } from '../runtime/budget-gate.ts';
import { checked, contextPolicy } from '../runtime/provider-check.ts';

/** Both requests of one second opinion take from this, in millionths of a dollar. */
export interface Purse {
  left: number;
}
/** Refuses what could cost more than is left in the purse, before the limits of the system are asked. */
class PurseGate extends BudgetGate {
  readonly #purse: Purse;
  readonly #held = new Map<string, number>();
  isEmpty = false;

  constructor(budget: Pick<Budget, 'reserve' | 'settle' | 'ratio'>, purse: Purse) {
    super(budget);
    this.#purse = purse;
  }
  override async before(a: Parameters<BudgetGate['before']>[0]): Promise<string> {
    if (a.worstCaseMicro > this.#purse.left) {
      this.isEmpty = true;
      throw new XinuError('out_of_budget', 'a second opinion may cost no more than this', { limit: 'run' });
    }
    const ticket = await super.before(a);
    this.#purse.left -= a.worstCaseMicro;
    this.#held.set(ticket, a.worstCaseMicro);
    return ticket;
  }
  override after(ticket: string, bill: Parameters<BudgetGate['after']>[1]): Promise<void> {
    this.#purse.left += (this.#held.get(ticket) ?? 0) - (bill?.costMicro ?? 0);
    this.#held.delete(ticket);
    return super.after(ticket, bill);
  }
}

export interface AskParts {
  clock: Clock;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Pick<Budget, 'beside'>;
  redactor: () => Redactor;
}
export type Said =
  | { ok: true; text: string; ref: ModelRef }
  | { ok: false; why: 'refused' | 'late' | 'money' | 'policy' | 'failed' };

/**
 * One request without tools, so that nothing can be done in it, and with nothing of the bot: no memory, no rules, no
 * name. `labels` are those of all that stands in `body`, and are asked about anew for each request.
 */
export async function askOnce(
  p: AskParts,
  q: {
    threadId: string;
    space: string;
    /** On whose account it goes. */
    runId: string;
    stepId: string;
    chain: ModelRef[];
    labels: Labels;
    purse: Purse;
    system: string;
    body: string;
    output?: JsonObject;
    maxOutputTokens: number;
    ms: number;
  },
  signal: AbortSignal,
): Promise<Said> {
  const policy = contextPolicy(q.labels, q.space);
  const { chain, refusal } = checked(p.allowed(), q.chain, policy);
  if (refusal !== null) return { ok: false, why: 'policy' };
  const gate = new PurseGate(p.budget().beside(), q.purse);
  gate.step = { runId: q.runId, stepId: q.stepId };
  const late = new AbortController();
  const body = p.redactor().redact(q.body, 'provider', { thread: q.threadId }).text;
  const timer = p.clock.setTimer(q.ms, () => late.abort());
  let text = '';
  try {
    const answer = p.client().stream(
      {
        ...{ threadId: q.threadId, chain, policy, tools: [], cacheTtl: 'short', attempts: gate },
        ...{ maxOutputTokens: q.maxOutputTokens, system: [{ text: q.system }] },
        messages: [{ role: 'user', content: [{ type: 'text', text: body }] }],
        ...(q.output === undefined ? {} : { output: q.output }),
      },
      AbortSignal.any([signal, late.signal]),
    );
    for await (const e of answer) {
      if (late.signal.aborted || signal.aborted) break;
      if (e.type === 'text') text += e.text;
      else if (e.type === 'error') {
        const noMoney = gate.isEmpty || gate.refusal !== null || e.code === 'out_of_budget';
        return { ok: false, why: noMoney ? 'money' : 'failed' };
      } else if (e.type === 'stop') {
        if (e.reason === 'refused') return { ok: false, why: 'refused' };
        if (text.trim() === '') return { ok: false, why: 'failed' };
        return { ok: true, text: e.reason === 'length' ? `${text.trimEnd()} […]` : text.trim(), ref: e.ref };
      }
    }
  } catch (e) {
    if (!late.signal.aborted && !signal.aborted) throw e;
  } finally {
    timer.cancel();
  }
  signal.throwIfAborted();
  return { ok: false, why: late.signal.aborted ? 'late' : 'failed' };
}
