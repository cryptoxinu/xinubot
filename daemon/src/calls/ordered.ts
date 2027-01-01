import type { CallSheet } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { OwnerOrder, ProposedAction } from '../policy/types.ts';
import { dollars } from './sheet.ts';
import type { Call } from './types.ts';

/** What stands in `calls.authority` where no sheet was signed: the message of the owner that ordered the call (R-697). */
export interface ByOrder {
  order: string;
}

/** The reader is shown no more of an act than this. What it cannot see whole goes on the sheet. */
const MOST_TEXT = 1_800;

/** The call as an act of the bot: all that it asks, says of the owner and may agree to, and its limits, as the sheet has it. */
export function actOf(
  c: Pick<Call, 'runId' | 'labels'>,
  sheet: CallSheet,
  stepId: string,
): ProposedAction | null {
  const text = JSON.stringify({
    ...{ says_first: sheet.opening, asks: sheet.asks, tells: sheet.tells, may_agree_to: sheet.mayAgree },
    ...{ may_last_minutes: sheet.mostSeconds / 60, may_cost: dollars(sheet.mostMicro) },
  });
  if (text.length > MOST_TEXT) return null;
  return {
    ...{ runId: c.runId, stepId, tool: 'call', operation: 'dial', effect: 'external_effect' },
    ...{ subject: null, risks: [], machine: 'host', account: null, labels: c.labels, isReadAlone: true },
    ...{
      target: { business: sheet.business, number: sheet.number },
      payload: new TextEncoder().encode(text),
    },
  };
}

/** The message of the owner that orders just this. Null: it takes a sheet. */
export async function orderOf(port: OwnerOrder | null, act: ProposedAction | null): Promise<string | null> {
  if (port === null || act === null) return null;
  const answer = await port.of(act);
  return answer.answer === 'ordered' ? answer.message : null;
}

/**
 * Whether this number was let through once since that message, by it or on a sheet. One order calls once. It goes by the
 * numbers of the messages, as the clock can be put back between the two. A call that has no such number counts.
 */
export const isUsed = (r: Reader, c: Pick<Call, 'threadId'>, number: string, message: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM calls WHERE thread_id = ? AND json_extract(sheet, '$.number') = ?
         AND signed_at IS NOT NULL
         AND ifnull(json_extract(request, '$.heard') >= (SELECT n FROM messages WHERE id = ?), 1) LIMIT 1`,
    )
    .get([c.threadId, number, message]) !== undefined;
