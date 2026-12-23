/**
 * The one resolver (R-148, behaviour rules 1-2). Given a role and the ids of the scopes that apply now, it walks the
 * **one fixed order of scopes** (`SCOPE_ORDER`, narrow to wide) itself, so the answer never depends on the order a
 * caller happened to pass (L40-A8). It takes the choice at the narrowest scope that has one, applies L04's
 * provider-policy filter first (R-114), expands to concrete profiles through L04's `choices()`, and returns one of
 * four outcomes the owner must tell apart:
 *
 * - `ok`: a usable, policy-allowed chain, in order.
 * - `none`: no choice is set for this role at any scope.
 * - `not_allowed`: a choice exists but no provider in it is allowed for this context (a space forbids it).
 * - `exhausted`: a choice exists and is allowed, but every profile in it is unusable now (cooling, quota, lost).
 *
 * It never offers a provider a contributing space forbids and never invents a model id: the refs come from the stored
 * choice, whose ids are L04's catalogue. For the `vision` role with no vision choice set, it falls back to the `talk`
 * choice but keeps only models L04 says can see images.
 */
import {
  type AllowedChain,
  type ContextPolicy,
  type ModelControl,
  type ModelRef,
  type Resolved,
  type Role,
  SCOPE_ORDER,
  type ScopeKind,
  type Selection,
  type Skipped,
} from './contracts.ts';
import { refLabel, roleLabel, scopeLabel } from './labels.ts';
import type { SelectionStore } from './store.ts';

export interface ResolveInput {
  role: Role;
  /** The id of each keyed scope that applies now. `everyone` needs none and is always considered last. */
  scopeIds?: Partial<Record<Exclude<ScopeKind, 'everyone'>, string>>;
  policy: ContextPolicy;
}

export interface ResolveDeps {
  store: SelectionStore;
  allowed: AllowedChain;
  control: Pick<ModelControl, 'choices' | 'models' | 'profiles'>;
}

/**
 * Find the narrowest scope with a choice for a role, walking the one fixed order. Exported so change-for-everyone
 * computes a bot's effective choice the same way the resolver does (L40-A7, "one resolver").
 */
export function selectionAt(
  role: Role,
  scopeIds: ResolveInput['scopeIds'],
  store: SelectionStore,
): { selection: Selection; from: ScopeKind } | null {
  for (const kind of SCOPE_ORDER) {
    if (kind === 'everyone') {
      const choice = store.read({ kind, role });
      if (choice !== null) return { selection: choice, from: kind };
      continue;
    }
    const id = scopeIds?.[kind];
    if (id === undefined) continue;
    const choice = store.read({ kind, id, role });
    if (choice !== null) return { selection: choice, from: kind };
  }
  return null;
}

/** Whether a concrete ref may take a request now: its profile is `usable` and `choices()` did not pass it over. */
function usableRefs(
  refs: readonly ModelRef[],
  policy: ContextPolicy,
  control: ResolveDeps['control'],
): { usable: ModelRef[]; skipped: Skipped[] } {
  const profiles = control.profiles();
  const usable: ModelRef[] = [];
  const skipped: Skipped[] = [];
  for (const choice of control.choices(refs, policy)) {
    if (choice.skipped !== undefined) {
      skipped.push(choice.skipped);
      continue;
    }
    const st = profiles.find(
      (p) => p.provider === choice.ref.provider && p.profile === choice.ref.profile,
    );
    if (st !== undefined && !st.usable) {
      skipped.push({
        ref: choice.ref,
        why: st.state === 'sign_in_lost' ? 'auth' : st.state === 'quota' ? 'quota' : 'cooling',
        detail: `${choice.ref.profile ?? ''} is ${st.state}`,
        ...(st.until === undefined ? {} : { until: st.until }),
      });
      continue;
    }
    usable.push(choice.ref);
  }
  return { usable, skipped };
}

function fromSelection(
  selection: Selection,
  from: ScopeKind,
  role: Role,
  a: ResolveInput,
  deps: ResolveDeps,
  note = '',
): Resolved {
  const allowed = deps.allowed(selection.refs, a.policy);
  if (allowed.length === 0) {
    const what = `${a.policy.dataClass}${a.policy.private ? ', private,' : ''} data of ${a.policy.spaces.join(', ') || 'no known space'}`;
    return {
      outcome: 'not_allowed',
      chain: [],
      mode: selection.mode,
      from,
      why: `no provider in the choice for ${scopeLabel(from)} may see ${what}`,
    };
  }
  const { usable, skipped } = usableRefs(allowed, a.policy, deps.control);
  if (usable.length === 0) {
    return {
      outcome: 'exhausted',
      chain: [],
      mode: selection.mode,
      from,
      why: `every profile for ${roleLabel(role)} (${scopeLabel(from)}) is used up right now`,
      skipped,
    };
  }
  return {
    outcome: 'ok',
    chain: usable,
    mode: selection.mode,
    from,
    why: `${roleLabel(role)}${note}: ${refLabel(usable[0]!)} (${scopeLabel(from)})`,
    ...(skipped.length === 0 ? {} : { skipped }),
  };
}

export function resolve(a: ResolveInput, deps: ResolveDeps): Resolved {
  const found = selectionAt(a.role, a.scopeIds, deps.store);
  if (found !== null) return fromSelection(found.selection, found.from, a.role, a, deps);

  // Vision with no vision choice: fall back to the talk choice, kept to models that can see images.
  if (a.role === 'vision') {
    const talk = selectionAt('talk', a.scopeIds, deps.store);
    if (talk !== null) {
      const canSee = (ref: ModelRef): boolean =>
        ref.profile !== undefined &&
        deps.control
          .models(ref.profile)
          .some((m) => m.model === ref.model && m.capabilities.includes('images'));
      const refs = talk.selection.refs.filter(canSee);
      if (refs.length > 0) {
        return fromSelection(
          { ...talk.selection, refs },
          talk.from,
          'vision',
          a,
          deps,
          ' (from the talking choice, models that can see)',
        );
      }
    }
  }

  return {
    outcome: 'none',
    chain: [],
    mode: 'fixed',
    from: 'everyone',
    why: `no model choice is set for ${roleLabel(a.role)}`,
  };
}
