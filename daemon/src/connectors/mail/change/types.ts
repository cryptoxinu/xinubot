import type { Credentials } from '../../../connections/types.ts';
import type { Standing } from '../types.ts';

export interface LabelChange {
  add: readonly string[];
  remove: readonly string[];
}
/**
 * What changes one mail at a provider, each asked once, under the signal of the credentials. Whoever calls it has just read
 * how the mail stands. It throws `EffectNotApplied` only when the service has clearly refused, or was never asked.
 */
export interface Changer {
  /** Null for a provider that knows folders alone. */
  label: ((c: Credentials, id: string, was: Standing, change: LabelChange) => Promise<void>) | null;
  /** Whether a name is one of the provider's own, which does something else than to label: `Trash` deletes. */
  isTaken(name: string): boolean;
  /** Gives the id that it has there, or null when the provider does not say it. */
  move(c: Credentials, id: string, to: 'inbox' | 'archive'): Promise<string | null>;
}
/** Names of labels are the same for a provider, whatever capitals they have. */
export const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const holds = (all: readonly string[], name: string): boolean => all.some((x) => isSame(x, name));
