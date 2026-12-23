/**
 * Model control (lane L40, R-148). The control layer above L04's model layer: one resolver that explains which model,
 * which profile and why, from narrow scope to wide; the Fixed and Balanced switching orders registered with L04's
 * `modelControl.orderChain`; change for everyone with preview and undo; the per-vendor switch matrix; the usage view;
 * and the CLI and `/model` card presentation. It reuses L04's profiles, chain, breakers, prices and usage; it copies
 * none of them. See `contracts.ts` for the stand-in that is deleted when L04/L05/L06/L11 merge.
 */
export * from './contracts.ts';
export { resolve, type ResolveInput } from './resolver.ts';
export { fixedOrder, balancedOrder, switchReason, type BalancedDeps } from './switching.ts';
export { previewEveryone, applyEveryone, type EveryonePlan, type BotChange, type Undo } from './everyone.ts';
export { switchPolicy, type ProfileKind, type SwitchEnd, type SwitchPolicy } from './matrix.ts';
export { usageView, type ProfileUsage } from './usage-view.ts';
export { InMemorySelectionStore, type SelectionStore, type ScopeKey } from './store.ts';
export { refLabel, roleLabel, scopeLabel } from './labels.ts';
export { formatMicro, renderProfiles, renderResolved, renderUsage } from './cli.ts';
export { modelPickerCard, type ModelPickerCard, type PickerOption } from './model-command.ts';
