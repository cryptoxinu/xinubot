import type { ErrorCode, Json } from '@xinu/proto';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { TOOL_CALL } from './call.ts';
import type { StoredResult } from './stored.ts';
import type { Called, ToolResult } from './types.ts';

/** `ours`: the text was written here, so it has no labels to declare. */
export type Outcome = ToolResult & { code?: ErrorCode; ours?: true };

export const said = (text: string, code?: ErrorCode): Outcome => ({
  content: [{ type: 'text', text }],
  origin: 'system',
  ours: true,
  isError: true,
  ...(code === undefined ? {} : { code }),
});
export const refused = (code: ErrorCode, text: string): Outcome => said(`${code}: ${text}`, code);
export const stopped = (): Outcome => said('stopped by the owner');

/** What the model may read about any failure. The message of a stranger's error can hold anything. */
export const failure = (e: unknown): Outcome =>
  e instanceof XinuError ? refused(e.code, e.message) : refused('tool_failed', 'the tool failed');

export function fieldsOf(args: unknown): { op: string; rest: Json } {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return { op: '', rest: args as Json };
  const { op, ...rest } = args as Record<string, Json>;
  return { op: typeof op === 'string' ? op : '', rest };
}

export const waiting = (expiresAt: number): Outcome => ({
  ...said('waiting for the owner'),
  ...{ isError: false, wait: { needs: 'approval', expiresAt } },
});

export const called = (stepId: string, r: StoredResult): Called => ({
  ...{ stepId, content: r.content, isError: r.isError, origin: r.origin, labels: r.labels },
  ...(r.code === undefined ? {} : { code: r.code }),
});

/** An action that is over, as the model is told when no result of the tool is at hand. */
export function outcomeOf(a: Action): Outcome {
  const reason = a.stateReason === undefined ? '' : ` (${a.stateReason})`;
  switch (a.state) {
    case 'confirmed':
      return { ...said(`done${a.receiptLevel === undefined ? '' : `: ${a.receiptLevel}`}`), isError: false };
    case 'refused':
      return said('the owner has refused this');
    case 'expired':
      return refused('approval_expired', 'the owner did not answer in time, so it was not done');
    case 'superseded':
      return refused('superseded', `things have changed since, so it was not done${reason}`);
    case 'failed':
      return refused('tool_failed', 'it was not done');
    case 'proposed':
    case 'approved':
      return refused('conflict', 'it was not done');
    case 'dispatched':
    case 'unconfirmed':
      return refused('outcome_unknown', 'nobody knows whether it was done; it is not tried again');
  }
}

/** The tool that a call means, whichever way it was named. */
export function targetOf(name: string, args: unknown): { name: string; operation: string; args: Json } {
  const { op, rest } = fieldsOf(args);
  if (name !== TOOL_CALL) return { name, operation: op, args: rest };
  const e = (typeof rest === 'object' && rest !== null ? rest : {}) as Record<string, Json>;
  const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
  return { name: text(e['name']) || TOOL_CALL, operation: text(e['operation']) || op, args: e['args'] ?? {} };
}
