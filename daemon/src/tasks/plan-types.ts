import type { From } from './inputs/resolve.ts';

/** The states of a run of a task, as the brief of this lane fixes them. */
export type RunEnd = 'done' | 'partly' | 'needs_you' | 'stopped' | 'failed';
export type SourceState =
  'waiting' | 'signing_in' | 'searching' | 'read' | 'needs_you' | 'blocked' | 'not_checked';
/** Why a place is not in the result: a closed list. */
export const NOT_CHECKED = [
  ...(['blocked', 'sign_in', 'by_hand', 'timed_out', 'page_changed', 'nothing_found', 'busy'] as const),
  ...(['budget', 'no_answer'] as const),
];
export type NotChecked = (typeof NOT_CHECKED)[number];
/** What the bot itself may give as the reason: what a page says, and not what a call has shown code. */
export const SAID_WHY = [
  ...(['blocked', 'sign_in', 'by_hand', 'page_changed', 'nothing_found', 'no_answer'] as const),
];
export type SaidWhy = (typeof SAID_WHY)[number];
export const WHY_NOT: Readonly<Record<NotChecked, string>> = {
  ...{ blocked: 'it was blocked', sign_in: 'it needs a sign-in', by_hand: 'it goes only by hand' },
  ...{
    timed_out: 'it took too long',
    page_changed: 'the page has changed',
    nothing_found: 'nothing was found',
  },
  ...{ busy: 'it was busy', budget: 'the limit was reached', no_answer: 'there was no answer' },
};
export interface SourceRow {
  id: string;
  state: SourceState;
  why?: NotChecked;
  rows: number;
}
/** A step that is over. One that is still open has no row. */
export interface StepRow {
  /** By its words (`stepIds`). */
  id: string;
  state: 'done' | 'closed' | 'unknown';
  /** Of one that is closed. */
  why?: NotChecked;
  /** The bot has said so, and no call of its own has shown it. */
  isSaid?: true;
  /** The action that did this step or whose outcome is still unknown. */
  action?: string;
}
export interface RuleRow {
  id: string;
  state: 'kept' | 'broken' | 'not_checked';
  /** What broke it, or what code could not tell. */
  by?: string;
}
export interface PlanRow {
  runId: string;
  task: string;
  version: string;
  rev: number;
  inputs: { name: string; value: string; from: From }[];
  sources: SourceRow[];
  step: number;
  rules: RuleRow[];
  end?: RunEnd;
}
