import type { ErrorCode } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { workRefusal } from './asks.ts';
import { workRules } from './registries.ts';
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
): { code: Extract<ErrorCode, 'policy_blocked' | 'needs_approval'>; why: string } | null {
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
  const rule = says.ruleIds.map((id) => rules.wordsOf(r, id)?.rule).find((x) => x !== undefined);
  return { code: 'policy_blocked', why: workRefusal(rule) };
}
