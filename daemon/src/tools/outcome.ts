import type { ErrorCode, Json } from '@xinu/proto';
import { type Action, EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { TOOL_CALL } from './call.ts';
import { NeverBegun, Stopped } from './limits.ts';
import type { StoredResult } from './stored.ts';
import type { Called, Tool, ToolResult, ToolWait, Unsupported } from './types.ts';

/** `ours`: the text was written here, so it has no labels to declare. */
export type Outcome = ToolResult & { code?: ErrorCode; unsupported?: Unsupported; ours?: true };

export const said = (text: string, code?: ErrorCode): Outcome => ({
  content: [{ type: 'text', text }],
  origin: 'system',
  ours: true,
  isError: true,
  ...(code === undefined ? {} : { code }),
});
export const refused = (code: ErrorCode, text: string): Outcome => said(`${code}: ${text}`, code);
/** What a tool cannot do, in the words of its own table (R-339). Nothing was done. */
export function cannot({ name, notYet = {} }: Pick<Tool, 'name' | 'notYet'>, row: string): Outcome {
  const unsupported = Object.hasOwn(notYet, row) ? notYet[row] : undefined;
  if (unsupported === undefined) throw new XinuError('tool_failed', `${name} has no such row in notYet`);
  const text = `unsupported (${unsupported.kind}): ${unsupported.what}`;
  return { ...said(text, 'unsupported'), unsupported, applied: false };
}
export const stopped = (): Outcome => said('stopped by the owner');

/** What the model may read about any failure. The message of a stranger's error can hold anything. */
export const failure = (e: unknown): Outcome =>
  e instanceof XinuError ? refused(e.code, e.message) : refused('tool_failed', 'the tool failed');

/**
 * A call that broke off before its tool was called. It says that nothing was done: a bare "timeout" reads like the end of
 * a call that may have gone out, and a model then leaves a send undone and tells the owner that all is done.
 */
export function neverRan(e: unknown): Outcome {
  if (e instanceof Stopped) return { ...stopped(), applied: false };
  const why = e instanceof NeverBegun ? e.why : e;
  if (why === null) return { ...stopped(), applied: false };
  const { code = 'tool_failed', message } = why instanceof XinuError ? why : { message: 'the tool failed' };
  return { ...refused(code, `${message}; nothing was done`), applied: false };
}

const unknown = (what: string): Outcome =>
  refused('outcome_unknown', `${what}, and nobody knows whether it was done; it is not tried again`);
/** Codes that say only that something broke, not what the tool found. */
const BROKE: ReadonlySet<ErrorCode> = new Set(['tool_failed', 'timeout']);

/**
 * What a call that threw comes to. A read changes nothing, so its failure is all there is to tell. Of anything else a
 * failure is unknown, unless it is proved that nothing was done.
 */
export function brokenOff(e: unknown, reads: boolean): Outcome {
  if (e instanceof NeverBegun) return neverRan(e);
  if (e instanceof EffectNotApplied) return { ...refused('tool_failed', 'nothing was done'), applied: false };
  if (e instanceof Stopped) return reads ? stopped() : unknown('the owner stopped it while it ran');
  const known = e instanceof XinuError;
  if (reads || (known && !BROKE.has(e.code))) return failure(e);
  return unknown(known ? e.message : 'the tool failed');
}

/**
 * The one way from a stored action to what the model reads. The row decides; what the tool said counts only where it
 * agrees with the row, so a call reads the same at once, after a crash and in the next run.
 */
export function told(a: Action, ran: Outcome | null): Outcome {
  const row = outcomeOf(a);
  if (ran === null) return row;
  if (a.state === 'failed') return ran.applied === false ? ran : row;
  if (a.state !== 'confirmed') return row;
  if (ran.isError !== true) return ran;
  // It was done, and the tool had something to say against it.
  if (ran.receipt === undefined) return row;
  const { origin, labels, receipt } = ran;
  const content = [...row.content, ...ran.content];
  return { content, origin, receipt, isError: false, ...(labels === undefined ? {} : { labels }) };
}

/** What the owner allowed on a card belongs to the engine: it sends it when the time to take it back is over. */
export const sendsItself = (): Outcome => ({
  ...said(
    'the owner has allowed this, and Xinu Bot sends it itself when the time to take it back is over. It has not gone out yet; do not make this call again',
  ),
  isError: false,
});

/**
 * The tool made it and the process ended before the wait for its card was noted. The card still stands and sends it, so
 * whoever hears "it was not done" would make it a second time.
 */
export const onItsCard = (): Outcome => ({
  ...said(
    'this has not gone out yet. It stands on a card of the owner and goes out from there; do not make this call again',
  ),
  isError: false,
});

export function fieldsOf(args: unknown): { op: string; rest: Json } {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return { op: '', rest: args as Json };
  const { op, ...rest } = args as Record<string, Json>;
  return { op: typeof op === 'string' ? op : '', rest };
}

export const waiting = (expiresAt: number): Outcome => ({
  ...said('waiting for the owner'),
  ...{ isError: false, wait: { needs: 'approval', expiresAt } },
});

/** The result of a call that asked to wait where nothing can: it stands, and the wait does not. */
export function withoutWait(out: Outcome): Outcome {
  const rest = { ...out };
  delete rest.wait;
  const text = 'This call cannot wait for an answer here, so none will come. Go on without it.';
  return { ...rest, content: [...out.content, { type: 'text', text }] };
}

/** What the engine knows a wait by. */
export const refOf = (stepId: string, w: ToolWait): string =>
  w.needs === 'draft_review' ? w.draftId : stepId;

export const called = (stepId: string, r: StoredResult): Called => ({
  ...{ stepId, content: r.content, isError: r.isError, origin: r.origin, labels: r.labels },
  ...(r.code === undefined ? {} : { code: r.code }),
  ...(r.unsupported === undefined ? {} : { unsupported: r.unsupported }),
});

/** An action as its row alone tells of it, when no result of the tool is at hand. */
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
