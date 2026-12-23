import type { Run } from '../engine/types.ts';
import { actionsWhere } from '../engine/rows.ts';
import type { ContentBlock } from '../models/types.ts';
import { NOTES } from '../prompt/volatile.ts';
import type { Store } from '../store/index.ts';
import { outcomeOf } from '../tools/outcome.ts';
import type { Resumed, ToolCall, ToolResult } from '../tools/types.ts';
import type { Tail, ToolStep } from './context.ts';

type Said = Pick<ToolResult, 'content' | 'isError'>;
export const resultBlock = (callId: string, { content, isError = false }: Said): ContentBlock => ({
  ...{ type: 'tool_result', callId, content, isError },
});
const error = (text: string): Said => ({ content: [{ type: 'text', text }], isError: true });

/**
 * What the model reads of calls that no message has answered yet, because the turn that made them ended first
 * (rules 24 and 27). Each call has a result, whatever has happened.
 */
export function resultsFor(
  store: Store,
  o: { calls: readonly ToolCall[]; tail: Tail | null; run: Pick<Run, 'id'>; resumed: readonly Resumed[] },
): ContentBlock[] {
  const mine = o.tail?.runId === o.run.id;
  const became = (step: ToolStep | undefined): Said => {
    // The steps of an answer are begun in the order of its calls, so the ones without a step never began.
    if (step === undefined) return error(mine ? 'not started' : 'stopped by the owner');
    const ended = o.resumed.find((r) => r.result.stepId === step.id);
    if (ended !== undefined) return ended.result;
    if (step.stored?.result !== undefined) return step.stored.result;
    const [action] = store.readTx((r) => actionsWhere(r, 'step_id = ? ORDER BY id DESC LIMIT 1', [step.id]));
    if (action !== undefined) return outcomeOf(action);
    return error(step.stored?.wait === undefined ? 'interrupted, result unknown' : 'stopped by the owner');
  };
  return o.calls.map((c, i) => resultBlock(c.id, became(o.tail?.tools[i])));
}

/** How a call ended that the model has already been told is still waiting. */
export const lateNote = (r: Resumed): ContentBlock[] => [
  { type: 'text', text: `${NOTES}: a call that was still waiting (${r.callId}) has ended with this result.` },
  ...r.result.content,
];
