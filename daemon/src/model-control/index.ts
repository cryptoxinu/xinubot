/**
 * Model control (lane L40, R-148). The control layer above L04's model layer: one resolver that explains which model,
 * which profile and why, from narrow scope to wide; the Fixed and Balanced switching orders registered with L04's
 * `modelControl.orderChain`; change for everyone with preview and undo; the per-vendor switch matrix; the usage view;
 * and the CLI and `/model` card presentation. It reuses L04's profiles, chain, breakers, prices and usage; it copies
 * none of them. The types it consumes are L04's (`../models/types.ts`) and L03's (`../engine/usage.ts`); the types it
 * owns are in `./types.ts`.
 */
export * from './types.ts';
export { resolve, selectionAt, type ResolveInput, type ResolveDeps } from './resolver.ts';
export { fixedOrder, balancedOrder, switchReason, type SwitchDeps, type BalancedDeps } from './switching.ts';
export {
  previewEveryone,
  applyEveryone,
  type EveryonePlan,
  type BotChange,
  type PreviewDeps,
  type Undo,
} from './everyone.ts';
export {
  switchPolicy,
  type ProfileKind,
  type SwitchEnd,
  type SwitchReason,
  type SwitchPolicy,
  type SwitchDecision,
} from './matrix.ts';
export { usageView, type ProfileUsage } from './usage-view.ts';
export {
  InMemorySelectionStore,
  StaleRevision,
  type SelectionStore,
  type ScopeKey,
  type SelectionWrite,
  type Applied,
} from './store.ts';
export { SqliteSelectionStore } from './db-store.ts';
export { MODEL_CHOICES_SQL, MODEL_CHOICES_REVISION_ID, modelChoicesMigration } from './schema.ts';
export { refLabel, roleLabel, scopeLabel } from './labels.ts';
export { formatMicro, renderProfiles, renderResolved, renderUsage } from './cli.ts';
export { modelPickerCard, type ModelPickerCard, type PickerOption } from './model-command.ts';
export { modelControlModule, type ModelChoice } from './module.ts';
