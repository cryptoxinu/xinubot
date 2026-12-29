import type { JsonObject, Labels } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { randomUUID } from 'node:crypto';
import { planLanes } from '../../runtime/runtimes.ts';
import type { Effort, ModelRef, PlanRuntime } from '../../models/types.ts';
import { BudgetGate } from '../../runtime/budget-gate.ts';
import { checked, contextPolicy } from '../../runtime/provider-check.ts';
import type { WriterParts } from './writer.ts';

/** On whose account a request goes, and which model answers it. */
export interface OneCall {
  runId: string;
  bot: string;
  space: string;
  threadId: string;
}

/**
 * One request without tools and without the conversation, that ends in time. Null: no model may answer it, it refused,
 * or it took too long.
 */
export async function askOnce(
  p: WriterParts,
  of: OneCall,
  o: {
    plan?: (ref: ModelRef) => PlanRuntime | null;
    system: string;
    body: string;
    output: JsonObject;
    /** A field too many in the answer is no fault (`ModelRequest`). */
    mayHaveMore?: true;
    labels: Labels;
    /** What the model thinks counts as well. */
    maxOutputTokens: number;
    /** Without it the usual one. */
    effort?: Effort;
    ms: number;
    /**
     * The step of a tool that asks inside its run. The request counts under the limits of that run then, and one that is
     * reached is thrown.
     */
    stepId?: string;
  },
  signal: AbortSignal,
): Promise<string | null> {
  const policy = contextPolicy(o.labels, of.space);
  const { chain, refusal } = checked(p.allowed(), await p.chain(of), policy);
  const none = (why: string): null => {
    // What the owner reads is made by code then, and nobody would know that no model was asked.
    if (!signal.aborted) p.log().info('tasks.no_answer', { run: of.runId, why });
    return null;
  };
  if (refusal !== null) return none(refusal);
  // Whoever asked has stopped waiting while the models were looked up.
  if (signal.aborted) return null;
  // It is asked after the turn as well, when the run has ended and no other account of it is open.
  const gate = new BudgetGate(o.stepId === undefined ? p.budget().quiet() : p.budget());
  gate.step = { runId: of.runId, stepId: o.stepId ?? `task:${of.runId}` };
  const body = p.redactor().redact(o.body, 'provider', { thread: of.threadId }).text;
  const stop = new AbortController();
  const timer = p.clock.setTimer(o.ms, () => stop.abort());
  const both = AbortSignal.any([signal, stop.signal]);
  let said = '';
  try {
    const ref = chain[0];
    const runtime = ref === undefined ? null : (o.plan?.(ref) ?? null);
    if (runtime !== null && ref !== undefined) {
      const lane = planLanes.get(runtime);
      const profile = ref.profile;
      if (lane === undefined || profile === undefined) return none('plan unavailable');
      const available = () => lane.ready() && lane.billingSafe(profile) && lane.planLimited(profile) === null;
      if (!available()) return none('plan held');
      const plan = lane.make(ref);
      if (plan.quiet === undefined) return none('plan unavailable');
      const stepId = randomUUID();
      gate.step = { runId: of.runId, stepId };
      const system = o.system + '\nAnswer only in JSON with this schema: ' + JSON.stringify(o.output);
      return await plan.quiet({
        ...of,
        stepId,
        ref,
        policy,
        signal: both,
        budget: gate,
        body,
        system,
        available,
      });
    }
    const answer = p.client().stream(
      {
        ...{ threadId: of.threadId, chain, policy, tools: [], maxOutputTokens: o.maxOutputTokens },
        ...{ cacheTtl: 'long', attempts: gate, ...(o.effort === undefined ? {} : { effort: o.effort }) },
        system: [{ text: o.system, cacheMark: true }],
        messages: [{ role: 'user', content: [{ type: 'text', text: body }] }],
        output: o.output,
        ...(o.mayHaveMore === undefined ? {} : { mayHaveMore: o.mayHaveMore }),
      },
      both,
    );
    for await (const e of answer) {
      if (e.type === 'text') said += e.text;
      else if (e.type === 'error') {
        if (o.stepId !== undefined && gate.refusal !== null)
          throw new XinuError('out_of_budget', `the limit "${gate.refusal.limit}" is reached`, {
            limit: gate.refusal.limit,
          });
        return none(e.code);
      } else if (e.type === 'stop' && e.reason === 'refused') return none('refused');
      // Counted, as a cut answer is mostly none.
      else if (e.type === 'stop' && e.reason === 'length') p.log().info('tasks.cut', { run: of.runId });
    }
  } catch (e) {
    if (both.aborted) return none('late');
    throw e;
  } finally {
    timer.cancel();
  }
  return both.aborted ? none('late') : said;
}
