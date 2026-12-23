/**
 * The one resolver (R-148, behaviour rules 1-2). Given a role and the scopes from narrow to wide, it takes the choice
 * at the narrowest scope that has one, applies L04's provider-policy filter first (R-114), and returns the ordered
 * chain, the switching mode, the scope it came from and a one-line reason. It never offers a provider a contributing
 * space forbids, and it never invents a model id: the refs come from the stored choice, whose ids are L04's catalogue.
 */
import type { AllowedChain, ContextPolicy, Resolved, Role, ScopeRef } from './contracts.ts';
import { refLabel, roleLabel, scopeLabel } from './labels.ts';
import type { SelectionStore } from './store.ts';

export interface ResolveInput {
  role: Role;
  /** Narrow to wide: e.g. message, thread, automation, bot, space, everyone. Order decides precedence. */
  scopes: ScopeRef[];
  policy: ContextPolicy;
}

export function resolve(a: ResolveInput, deps: { store: SelectionStore; allowed: AllowedChain }): Resolved {
  for (const scope of a.scopes) {
    const choice = deps.store.read({
      kind: scope.kind,
      ...(scope.id === undefined ? {} : { id: scope.id }),
      role: a.role,
    });
    if (choice === null) continue;
    const chain = deps.allowed(choice.refs, a.policy);
    if (chain.length === 0) {
      const what = `${a.policy.dataClass}${a.policy.private ? ', private,' : ''} data of ${a.policy.spaces.join(', ') || 'no known space'}`;
      return {
        chain,
        mode: choice.mode,
        from: scope.kind,
        why: `no provider in the choice for ${scopeLabel(scope.kind)} may see ${what}`,
      };
    }
    return {
      chain,
      mode: choice.mode,
      from: scope.kind,
      why: `${roleLabel(a.role)}: ${refLabel(chain[0]!)} (${scopeLabel(scope.kind)})`,
    };
  }
  return {
    chain: [],
    mode: 'fixed',
    from: 'everyone',
    why: `no model choice is set for ${roleLabel(a.role)}`,
  };
}
