/**
 * SMALL PORTS for the interfaces this lane consumes from L04 (the model layer) and L03 (usage), shaped to their real
 * declarations on `t3/multi-provider-model-layer` (`7828ead`, `daemon/src/models/types.ts`) and
 * `t3/reliable-action-effects` (`2d33e16`). L04/L05 are not merged into this branch, so the control layer states the
 * subset it reads here (change request L40-CR). When they land this consumed half is deleted and the imports repoint;
 * nothing here is a second implementation, only the shapes the control layer reads.
 *
 * The types L40 itself owns (roles, scopes, the local `Selection`, the resolver result, the usage view) live at the
 * bottom and stay after the repoint. The local selection type is named `Selection`, distinct from L04's `Choice`, so
 * the repoint cannot collide (L40-A2).
 */

// ---- Consumed from L04 (daemon/src/models/types.ts) ----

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
  /** Whether a request would be sent there now. True for a sign-in refused once: the next good answer ends that. */
  usable: boolean;
  /** Gone once its time of reset has passed. What a provider said, and no budget. */
  quota?: QuotaSeen;
  /** What is left of the credit the owner entered for this profile. */
  creditLeftMicro?: number;
  /** The same for credit entered for the provider as a whole, which all its profiles share (one allowance). */
  sharedCreditLeftMicro?: number;
}

export interface ModelHealth {
  component: string;
  state: 'ok' | 'retired' | 'unverified' | 'unpriced' | 'quota' | 'sign_in_lost' | 'misconfigured';
  detail: string;
}

/** Why an entry of a chain got no request, or no answer. */
export interface Skipped {
  ref: ModelRef;
  why:
    | 'policy'
    | 'paused'
    | 'auth'
    | 'cooling'
    | 'quota'
    | 'limit'
    | 'left_out'
    | 'price'
    | 'unsupported'
    | 'model'
    | 'failed';
  detail: string;
  until?: number;
}

/**
 * Gives the entries to try, in order. An entry without a profile may come back as several with one. What the chain does
 * not cover is ignored, and each model of each profile is asked once at most. What it leaves out it may explain.
 */
export type ChainOrder = (
  chain: readonly ModelRef[],
  req: { policy: ContextPolicy; effort?: Effort },
) => readonly ModelRef[] | { refs: readonly ModelRef[]; skipped: readonly Skipped[] };

/** L04's filter (R-114): the subset of a chain whose providers every contributing space allows for this context. */
export type AllowedChain = (chain: readonly ModelRef[], p: ContextPolicy) => readonly ModelRef[];

/** One concrete way to a model. `skipped` says why a request would pass it over now. */
export interface Choice {
  ref: ModelRef;
  skipped?: Skipped;
}

/** The part of L04's `ModelControl` port this lane reads and hooks. */
export interface ModelControl {
  profiles(): ProfileState[];
  /** What one profile offers. Two of one provider can differ. */
  models(profile: string): ModelInfo[];
  /** The chain with its profiles written out: an entry without one stands for each of its provider's, in order. */
  choices(chain: readonly ModelRef[], policy: ContextPolicy): Choice[];
  health(): ModelHealth[];
  /** Runs once for each request, before the first attempt. The policy filter runs after it, on every attempt. */
  orderChain(fn: ChainOrder): void;
}

// ---- Consumed from L03 (daemon/src/engine/usage.ts): the readers, narrowed (used by usage-view, A3/Part 2) ----

/** A window of time for a usage query. */
export interface Period {
  from: number;
  to: number;
}
/** Reads settled cost (micro-dollars) for a provider over a period; L03 owns the real one. */
export interface UsageReader {
  costForProvider(provider: string, period?: Period): number;
}

// ---- Owned by this lane (kept after the repoint) ----

export type Role = 'talk' | 'write_out' | 'background' | 'vision';

/** The one fixed order of scopes, narrow to wide. The resolver walks exactly this order (L40-A8). */
export const SCOPE_ORDER = ['message', 'thread', 'automation', 'bot', 'space', 'everyone'] as const;
export type ScopeKind = (typeof SCOPE_ORDER)[number];
/** Every scope but `everyone` is keyed and needs an id. */
export const KEYED_SCOPES: readonly ScopeKind[] = ['message', 'thread', 'automation', 'bot', 'space'];

/** A choice at one scope: an ordered list of refs and the switching mode for that list. L40's own type. */
export interface Selection {
  refs: ModelRef[];
  mode: 'fixed' | 'balanced';
  /** Balanced only: move before a limit when a profile is within this percent of its credit. */
  headroomPct?: number;
}

export interface ScopeRef {
  kind: ScopeKind;
  id?: string;
}

/**
 * The resolver's answer. `outcome` separates the three things the owner must tell apart (L40-A8):
 * - `ok`: there is a usable, policy-allowed chain; `chain` is it, in order.
 * - `none`: no choice is set for this role at any scope.
 * - `not_allowed`: a choice was found, but no provider in it is allowed for this context (a space forbids it).
 * - `exhausted`: a choice was found and allowed, but every profile in it is unusable right now (cooling, quota, lost).
 */
export interface Resolved {
  outcome: 'ok' | 'none' | 'not_allowed' | 'exhausted';
  chain: ModelRef[];
  mode: Selection['mode'];
  from: ScopeKind;
  why: string;
  /** For `not_allowed`/`exhausted`: why each ref was passed over, when L04's `choices()` says. */
  skipped?: Skipped[];
}
