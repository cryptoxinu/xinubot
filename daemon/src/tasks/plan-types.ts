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
export interface SourceRow {
  id: string;
  state: SourceState;
  why?: NotChecked;
  rows: number;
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
