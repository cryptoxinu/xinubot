/**
 * Where a scope's model choice lives. The bot-, space- and everyone-level defaults are config in the `home/` repo that
 * L11 owns; the thread-, automation- and message-level overrides are this lane's, in the `model_choices` table. This
 * file states the `SelectionStore` seam and an in-memory implementation that tests drive; the database-backed
 * implementation and the `home/` reader are wired when L11 and the migration land (L40-CR).
 */
import type { Choice, Role, ScopeKind } from './contracts.ts';

export interface ScopeKey {
  kind: ScopeKind;
  id?: string;
  role: Role;
}

export interface SelectionStore {
  /** The choice set at exactly this scope and role, or null when none is. */
  read(key: ScopeKey): Choice | null;
  /** The one cross-bot default for a role ("change for everyone"); null clears it (used by undo). */
  everyone(role: Role, choice: Choice | null): void;
  /** Set or clear a thread-, automation- or message-level override. */
  override(
    key: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role },
    choice: Choice | null,
  ): void;
  /** Set or clear a per-bot choice (used by change-for-everyone to keep or clear it). */
  setBot(bot: string, role: Role, choice: Choice | null): void;
}

const keyOf = (k: ScopeKey): string => `${k.kind}:${k.id ?? ''}:${k.role}`;

/** An in-memory store for tests and for the resolver's unit tests; the real one is DB plus the `home/` repo. */
export class InMemorySelectionStore implements SelectionStore {
  readonly #choices = new Map<string, Choice>();

  constructor(seed: { key: ScopeKey; choice: Choice }[] = []) {
    for (const { key, choice } of seed) this.#choices.set(keyOf(key), choice);
  }

  read(key: ScopeKey): Choice | null {
    return this.#choices.get(keyOf(key)) ?? null;
  }

  everyone(role: Role, choice: Choice | null): void {
    const k = keyOf({ kind: 'everyone', role });
    if (choice === null) this.#choices.delete(k);
    else this.#choices.set(k, choice);
  }

  override(
    key: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role },
    choice: Choice | null,
  ): void {
    const k = keyOf(key);
    if (choice === null) this.#choices.delete(k);
    else this.#choices.set(k, choice);
  }

  setBot(bot: string, role: Role, choice: Choice | null): void {
    const k = keyOf({ kind: 'bot', id: bot, role });
    if (choice === null) this.#choices.delete(k);
    else this.#choices.set(k, choice);
  }

  /** A plain snapshot, so a test can assert the exact state after a change-for-everyone and its undo. */
  snapshot(): Record<string, Choice> {
    return Object.fromEntries(this.#choices);
  }
}
