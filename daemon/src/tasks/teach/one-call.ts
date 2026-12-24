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
  if (refusal !== null) return null;
  const gate = new BudgetGate(p.budget());
  gate.step = { runId: of.runId, stepId: `task:${of.runId}` };
  const stop = new AbortController();
  const timer = p.clock.setTimer(o.ms, () => stop.abort());
  const both = AbortSignal.any([signal, stop.signal]);
  let said = '';
  try {
    const answer = p.client().stream(
      {
        ...{ chain, policy, tools: [], maxOutputTokens: o.maxOutputTokens, cacheTtl: 'long', attempts: gate },
        system: [{ text: o.system, cacheMark: true }],
        messages: [
          { role: 'user', content: [{ type: 'text', text: p.redactor().redact(o.body, 'provider').text }] },
        ],
        output: o.output,
      },
      both,
    );
    for await (const e of answer) {
      if (e.type === 'text') said += e.text;
      else if (e.type === 'error' || (e.type === 'stop' && e.reason === 'refused')) return null;
    }
  } catch (e) {
    if (both.aborted) return null;
    throw e;
  } finally {
    timer.cancel();
  }
  return both.aborted ? null : said;
}
