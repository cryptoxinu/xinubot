/**
 * The types this lane (L40, model control) owns. Everything it consumes from the model layer (`ModelRef`,
 * `ProfileState`, `ModelHealth`, `Choice`, `ChainOrder`, `AllowedChain`, `ModelControl`, `Prices`, `ContextPolicy`,
 * `Skipped`, `Effort`) is L04's and imported from `../models/types.ts`; the usage readers are L03's
 * (`../engine/usage.ts`). The local selection type is named `Selection`, distinct from L04's `Choice`, so nothing
 * collides (L40-A2). This file replaces the temporary stand-in `contracts.ts` that part 1 carried before L04/L05/L06
 * were merged (change request L40-CR, now closed).
 */
import type { ModelRef, Skipped } from '../models/types.ts';

/** The four things a model is chosen for. */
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
 * The resolver's answer. `outcome` separates the four things the owner must tell apart (L40-A8):
 * - `ok`: there is a usable, policy-allowed chain; `chain` is it, in order.
 * - `none`: no choice is set for this role at any scope.
 * - `not_allowed`: a choice was found, but no provider in it is allowed for this context (a space forbids it).
 * - `exhausted`: a choice was found and allowed, but every profile in it is unusable right now.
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
