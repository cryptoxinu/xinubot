/**
 * The body of the `/model` picker card (surfaces). A pure builder from the resolved choice and the profiles a space
 * allows to a plain card body; the card framework (L09a) renders it and the ordinary approval path carries its actions
 * (ST-10, ST-33). It lists only providers the space's policy allows, so the picker never offers a forbidden one.
 */
import type { ModelRef } from '../models/types.ts';
import { refLabel, roleLabel, scopeLabel } from './labels.ts';
import type { Resolved, Role, ScopeKind } from './types.ts';

export interface PickerOption {
  ref: ModelRef;
  label: string;
}
export interface ModelPickerCard {
  kind: 'model_picker';
  role: Role;
  scope: ScopeKind;
  title: string;
  current: string;
  options: PickerOption[];
  actions: ('set' | 'change_for_everyone')[];
}

export function modelPickerCard(a: {
  role: Role;
  scope: ScopeKind;
  resolved: Resolved;
  /** The refs the space's policy allows here, from `allowedChain` applied by the caller. */
  allowed: ModelRef[];
}): ModelPickerCard {
  return {
    kind: 'model_picker',
    role: a.role,
    scope: a.scope,
    title: `Model for ${roleLabel(a.role)} (${scopeLabel(a.scope)})`,
    current: a.resolved.why,
    options: a.allowed.map((ref) => ({ ref, label: refLabel(ref) })),
    actions: a.scope === 'everyone' ? ['set', 'change_for_everyone'] : ['set'],
  };
}
