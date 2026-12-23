/**
 * TEMPORARY STAND-IN for the interfaces this lane consumes from L04 (the model layer), copied field-for-field from its
 * real `daemon/src/models/types.ts` on `t3/multi-provider-model-layer`, plus the few L03 usage-reader shapes. L04 is
 * not merged into this branch, so the control layer states the subset it uses here (change request L40-CR). When L04
 * lands this file's consumed half is deleted and the imports repoint to `daemon/src/models/`; nothing here is a second
 * implementation, only the shapes the control layer reads.
 *
 * The types L40 itself owns (roles, scopes, choices, the selection store, the resolver result, the usage view) live at
 * the bottom and stay after the repoint.
 */

// ---- Consumed from L04 (daemon/src/models/types.ts), verbatim shapes ----

export const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export type Capability = 'images' | 'cache' | 'native_search' | 'reasoning';
export type DataClass = 'public' | 'personal' | 'work' | 'restricted';

/** `profile` is the id of an `accounts` row of kind `provider`; missing means the provider's first enabled one. */
export interface ModelRef {
  provider: string;
  model: string;
  profile?: string;
}

export interface ModelInfo {
  provider: string;
  model: string;
  contextTokens: number;
  maxOutputTokens: number;
  capabilities: Capability[];
  priced: boolean;
  efforts: Effort[];
}

/** Every space that contributed, the highest class, and the label `private` of anything in the context. */
export interface ContextPolicy {
  spaces: string[];
  dataClass: DataClass;
  private: boolean;
}

/** What the provider last said about its limits, where it says anything. */
export interface QuotaSeen {
  requestsLeft?: number;
  tokensLeft?: number;
  resetsAt?: number;
  seenAt: number;
}
export interface ProfileState {
  provider: string;
  profile: string;
  /** The first of these that is true; `cooling` is also said when the vendor as a whole is out. */
  state: 'ok' | 'cooling' | 'quota' | 'sign_in_lost' | 'paused';
  until?: number;
  quota?: QuotaSeen;
  /** What is left of the credit that the owner entered for this profile. */
  creditLeftMicro?: number;
}
export interface ModelHealth {
  component: string;
  state: 'ok' | 'retired' | 'unverified' | 'unpriced' | 'quota' | 'sign_in_lost' | 'misconfigured';
  detail: string;
}

/** May put the chain in another order, or leave entries out. An entry that was not in the chain is ignored. */
export type ChainOrder = (chain: ModelRef[], req: { policy: ContextPolicy; effort?: Effort }) => ModelRef[];

/** L04's filter (R-114): the subset of a chain whose providers every contributing space allows for this context. */
export type AllowedChain = (chain: ModelRef[], p: ContextPolicy) => ModelRef[];

/** The part of L04's `ModelControl` port this lane reads and hooks. */
export interface ModelControl {
  profiles(): ProfileState[];
  health(): ModelHealth[];
  orderChain(fn: ChainOrder): void;
}

/** A row L04's `prices.credits()` returns: the credit the owner loaded for a profile and what is left. */
export interface Credit {
  provider: string;
  profile: string | null;
  loadedMicro: number;
  leftMicro: number;
}
export interface Prices {
  credits(): Credit[];
}

// ---- Consumed from L03 (daemon/src/engine/usage.ts): the readers, narrowed ----

/** A window of time for a usage query. */
export interface Period {
  from: number;
  to: number;
}
/** Reads settled plus held cost (micro-dollars) for a provider over a period; L03 owns the real one. */
export interface UsageReader {
  costForProvider(provider: string, period?: Period): number;
}

// ---- Owned by this lane (kept after the repoint) ----

export type Role = 'talk' | 'write_out' | 'background' | 'vision';
export type ScopeKind = 'message' | 'thread' | 'automation' | 'bot' | 'space' | 'everyone';

/** A choice at one scope: an ordered list of refs and the switching mode for that list. */
export interface Choice {
  refs: ModelRef[];
  mode: 'fixed' | 'balanced';
  /** Balanced only: move before a limit when a profile is within this percent of its credit. */
  headroomPct?: number;
}

export interface ScopeRef {
  kind: ScopeKind;
  id?: string;
}

/** The resolver's answer: the ordered chain, the mode, the scope it came from, and a one-line reason. */
export interface Resolved {
  chain: ModelRef[];
  mode: Choice['mode'];
  from: ScopeKind;
  why: string;
}
