import type { JsonObject, Labels } from '@xinu/proto';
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
    system: string;
    body: string;
    output: JsonObject;
    labels: Labels;
    maxOutputTokens: number;
    ms: number;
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
  // It is asked after the turn as well, when the run has ended and no other account of it is open.
  const gate = new BudgetGate(p.budget().quiet());
  gate.step = { runId: of.runId, stepId: `task:${of.runId}` };
  const body = p.redactor().redact(o.body, 'provider', { thread: of.threadId }).text;
  const stop = new AbortController();
  const timer = p.clock.setTimer(o.ms, () => stop.abort());
  const both = AbortSignal.any([signal, stop.signal]);
  let said = '';
  try {
    const answer = p.client().stream(
      {
        ...{ threadId: of.threadId, chain, policy, tools: [], maxOutputTokens: o.maxOutputTokens },
        ...{ cacheTtl: 'long', attempts: gate },
        system: [{ text: o.system, cacheMark: true }],
        messages: [{ role: 'user', content: [{ type: 'text', text: body }] }],
        output: o.output,
      },
      both,
    );
    for await (const e of answer) {
      if (e.type === 'text') said += e.text;
      else if (e.type === 'error') return none(e.code);
      else if (e.type === 'stop' && e.reason === 'refused') return none('refused');
    }
  } catch (e) {
    if (both.aborted) return none('late');
    throw e;
  } finally {
    timer.cancel();
  }
  return both.aborted ? none('late') : said;
}
