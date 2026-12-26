import type { ErrorCode } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { isTooEarly, workRefusal } from './asks.ts';
import type { Tx } from '../store/index.ts';
import { type WorkCame, workRules } from './registries.ts';
import type { ProposedAction } from './types.ts';

/** Who goes on to an address that nobody has judged: a call of a run, or a page that this run has open. */
export type Goer = Pick<ProposedAction, 'runId' | 'stepId' | 'tool' | 'operation'>;

/** Whether any rule of the owner speaks of the work of this run at all. */
export const isRuled = (r: Reader, runId: string, now: number): boolean =>
  workRules()?.holds(r, runId, now) === true;

/**
 * What a rule of the owner says to an address that a page leads on to: by a redirect, a link or a script (R-606). Null: it
 * may go on. Whether the owner would say yes cannot be asked in the middle of a call, so that address needs one of its own.
 * `frame`: another page shows it as a part of itself, so the bot has not gone there.
 */
export function onwardOf(
  r: Reader,
  by: Goer,
  next: URL,
  now: number,
  o: { frame?: true } = {},
): { code: Extract<ErrorCode, 'policy_blocked' | 'needs_approval' | 'conflict'>; why: string } | null {
  const rules = workRules();
  const says =
    rules?.of(
      r,
      {
        ...{ ...by, effect: 'read', risks: [], account: null, machine: 'host' },
        ...{ subject: { kind: 'site', origin: next.origin }, target: { url: next.href, ...o } },
        payload: new TextEncoder().encode(`Open ${next.href}`),
      },
      now,
    ) ?? null;
  if (rules === null || says === null) return null;
  if (says.answer === 'ask')
    return {
      code: 'needs_approval',
      why: `the owner has to be asked for ${next.origin}: open ${next.href} in a call of its own`,
    };
  const said = says.ruleIds.map((id) => rules.wordsOf(r, id)).find((x) => x !== null);
  const code = says.ruleIds.some(isTooEarly) ? 'conflict' : 'policy_blocked';
  return { code, why: workRefusal(said) };
}

/** What came of one address that a call has opened. */
export interface AddressCame {
  url: string;
  came: WorkCame;
}
/** Tells the rules of the work what came of a call: address by address where it had several. */
export function cameBack(
  t: Tx,
  a: ProposedAction,
  came: WorkCame,
  reached: readonly AddressCame[] | undefined,
  now: number,
): void {
  const rules = workRules();
  if (rules === null) return;
  if (reached === undefined) return rules.came(t, a, came, now);
  for (const { url, came: one } of reached) {
    const origin = URL.parse(url)?.origin;
    if (origin === undefined) continue;
    const call: ProposedAction = { ...a, subject: { kind: 'site', origin }, target: { url } };
    delete call.eachAddress;
    rules.came(t, call, one, now);
  }
}
/** Where the work stands after a call, for the model that made it; null where nobody was taught any. */
export const workStands = (t: Tx, runId: string, now: number): string | null =>
  workRules()?.stands(t, runId, now) ?? null;
