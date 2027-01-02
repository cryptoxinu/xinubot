import { actionsWhere } from '../engine/rows.ts';
import type { Store } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { standing } from '../tools/outcome.ts';
import type { Resumed, ToolCall, ToolResult } from '../tools/types.ts';
import type { Tail, ToolStep } from './context.ts';
import { type Part, UNKNOWN, noted, part, resultPart } from './history.ts';

type Said = Pick<ToolResult, 'content' | 'isError' | 'labels'>;
/** Words of ours, which have no labels to declare. */
const error = (text: string): Said => ({ content: [{ type: 'text', text }], isError: true, labels: NONE });

/**
 * What the model reads of calls that no message has answered yet, because the turn that made them ended first
 * (rules 24 and 27). Each call has a result, whatever has happened.
 */
export function resultsFor(
  store: Store,
  o: { calls: readonly ToolCall[]; tail: Tail | null; resumed: readonly Resumed[] },
): Part[] {
  const became = (step: ToolStep | undefined): Said => {
    // The steps of an answer are begun in the order of its calls, so the ones without a step never began.
    if (step === undefined) return error(o.tail?.stopped === true ? 'stopped by the owner' : 'not started');
    const ended = o.resumed.find((r) => r.result.stepId === step.id);
    if (ended !== undefined) return ended.result;
    if (step.stored?.result !== undefined) return step.stored.result;
    const stands = store.readTx((r) => {
      const action = actionsWhere(r, 'step_id = ?', [step.id]).at(-1);
      return action === undefined ? null : standing(r, action, step.stored?.wait);
    });
    if (stands !== null) return { ...stands, labels: NONE };
    return error(step.stored?.wait === undefined ? 'interrupted, result unknown' : 'stopped by the owner');
  };
  return o.calls.map((c, i) => resultPart(c.id, became(o.tail?.tools[i])));
}

/** How a call ended that the model has already been told is still waiting. */
export const lateNote = ({ callId, result: { content, labels = UNKNOWN } }: Resumed): Part[] => [
  noted('told', `: a call that was still waiting (${callId}) has ended with this result.`, NONE),
  ...content.map((b) => part('brought', b, labels)),
];
