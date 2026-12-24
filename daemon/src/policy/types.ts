import type { ApprovalDecision, Effect, GrantSwitch, JsonObject, Labels, Mode, Subject } from '@xinu/proto';
import type { Tx } from '../store/index.ts';

/** One of the values of `accounts.kind`. */
export type AccountKind = string;
/** What `Tool.facts` states in code. All but the first and the last are a floor (L06). */
export type Risk =
  | 'purchase'
  | 'credential_tier1'
  | 'automation_change'
  | 'new_bot'
  | 'enable_script'
  | 'install_extension'
  | 'bulk_or_permanent_delete'
  | 'shell_floor'
  | 'lint_failed_twice'
  | 'desktop_commit'
  | 'unclassified_control';
export type Setting = 'allow' | 'always_ask' | 'block';

export interface AddressFacts {
  url: string;
  unchanged: boolean;
  siteGiven: boolean;
  queryLength: number;
  masked: boolean;
}
export type Sink =
  | { kind: 'send' | 'own_account_read' | 'listed_reader' | 'other'; names: string }
  | { kind: 'listed_search'; names: string; query: string };

/** Kept in `actions.facts` and judged again at dispatch. */
export interface StoredFacts {
  subject: Subject | null;
  risks: Risk[];
  address?: AddressFacts;
  sink?: Sink;
  recipients?: { account: string; handle: string }[];
  /** The handles that wrote in the thread a send answers. */
  repliedTo?: string[];
  threadPeople?: string[];
  destination?: string | null;
  /** The entries of `privateSources` that belong to the destination. */
  ownRecords?: string[];
  /** The bundle ids touched: the target, the window under the pointer and the key window. */
  apps?: string[];
}

export interface ProposedAction extends StoredFacts {
  runId: string;
  stepId: string;
  actionId?: string;
  /** Every send has one. */
  intentId?: string;
  tool: string;
  operation: string;
  effect: Effect | 'unknown';
  target: JsonObject;
  account: string | null;
  machine: string;
  payload: Uint8Array;
  labels?: Labels;
  /** Set by the policy engine, never by a caller. */
  run?: { bot: string; space: string; source: string; attended: boolean; mode: Mode };
}

export interface Decision {
  answer: 'allow' | 'ask' | 'block';
  /** Only a signed approval of this exact action will do. */
  floor: boolean;
  rules: { step: 1 | 2 | 3 | 4 | 5 | 6 | 7; ruleId: string }[];
  covers: GrantSwitch[];
  /** The actions and hand-offs that the duplicate check found. */
  earlier: string[];
  grantId?: string;
  choices: ApprovalDecision[];
}

export type ApprovalOutcome =
  { actionId: string; cardId: string; expiresAt: number } | { held: 'flood'; noticeCard: string };

/** Thrown by `verifyAndConsume` when the answer of now is stricter than the stored one (R-103). */
export class StricterAnswer extends Error {
  readonly decision: Decision;

  constructor(decision: Decision) {
    super('the policy now gives a stricter answer');
    this.name = 'StricterAnswer';
    this.decision = decision;
  }
}

/** What the engine needs of the policy engine (L06). */
export interface DispatchGate {
  /** Synchronous, inside the dispatch transaction. Throws unless this action may go now, and uses its authority up. */
  verifyAndConsume(t: Tx, actionId: string): void;
  requestApproval(p: ProposedAction): Promise<ApprovalOutcome>;
}
