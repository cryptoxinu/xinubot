/**
 * Where a scope's model choice lives. The bot-, space- and everyone-level defaults are config in the `home/` repo that
 * L11 owns; the thread-, automation- and message-level overrides are this lane's, in the `model_choices` table. This
 * file states the `SelectionStore` seam and an in-memory implementation that tests drive; the database-backed
 * implementation and the `home/` reader are wired when L11 and the migration land (L40-CR).
 *
 * The store carries a `revision` so a change-for-everyone can be applied as one operation against the revision it was
 * previewed on, and refused if the store moved on (L40-A7). `apply` is all-or-nothing and returns the inverse writes,
 * so an undo touches only the rows the apply touched.
 */
import type { Role, ScopeKind, Selection } from './contracts.ts';

export interface ScopeKey {
  kind: ScopeKind;
  id?: string;
  role: Role;
}

/** One row write: set `choice`, or clear it with `null`. */
export interface SelectionWrite {
  key: ScopeKey;
  choice: Selection | null;
}

export interface Applied {
  revision: number;
  /** The writes that put every touched row back as it was, for an exact undo. */
  inverse: SelectionWrite[];
}

export class StaleRevision extends Error {
  readonly code = 'stale' as const;
  constructor(expected: number, actual: number) {
    super(`the selection store moved on (expected revision ${expected}, now ${actual})`);
    this.name = 'StaleRevision';
  }
}

export interface SelectionStore {
  /** The choice set at exactly this scope and role, or null when none is. */
  read(key: ScopeKey): Selection | null;
  /** The revision a preview binds to, bumped on every applied change. */
  revision(): number;
  /** Apply writes all-or-nothing iff `expected` is the live revision, else throw `StaleRevision`; returns the inverse. */
  apply(expected: number, writes: SelectionWrite[]): Applied;
  /** The one cross-bot default for a role ("change for everyone"); null clears it. One write through `apply`. */
  everyone(role: Role, choice: Selection | null): void;
  /** Set or clear a thread-, automation- or message-level override. One write through `apply`. */
  override(
    key: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role },
    choice: Selection | null,
  ): void;
  /** Set or clear a per-bot choice. One write through `apply`. */
  setBot(bot: string, role: Role, choice: Selection | null): void;
}

const keyOf = (k: ScopeKey): string => `${k.kind}:${k.id ?? ''}:${k.role}`;

/** An in-memory store for tests and the resolver's unit tests; the real one is the DB plus the `home/` repo. */
export class InMemorySelectionStore implements SelectionStore {
  readonly #choices = new Map<string, Selection>();
  #rev = 0;

  constructor(seed: { key: ScopeKey; choice: Selection }[] = []) {
    for (const { key, choice } of seed) this.#choices.set(keyOf(key), choice);
  }

  read(key: ScopeKey): Selection | null {
    return this.#choices.get(keyOf(key)) ?? null;
  }

  revision(): number {
    return this.#rev;
  }

  apply(expected: number, writes: SelectionWrite[]): Applied {
    if (expected !== this.#rev) throw new StaleRevision(expected, this.#rev);
    const inverse: SelectionWrite[] = writes.map(({ key }) => ({
      key,
      choice: this.#choices.get(keyOf(key)) ?? null,
    }));
    for (const { key, choice } of writes) {
      if (choice === null) this.#choices.delete(keyOf(key));
      else this.#choices.set(keyOf(key), choice);
    }
    this.#rev += 1;
    return { revision: this.#rev, inverse };
  }

  everyone(role: Role, choice: Selection | null): void {
    this.apply(this.#rev, [{ key: { kind: 'everyone', role }, choice }]);
  }

  override(
    key: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role },
    choice: Selection | null,
  ): void {
    this.apply(this.#rev, [{ key, choice }]);
  }

  setBot(bot: string, role: Role, choice: Selection | null): void {
    this.apply(this.#rev, [{ key: { kind: 'bot', id: bot, role }, choice }]);
  }

  /** A plain snapshot, so a test can assert the exact state after a change-for-everyone and its undo. */
  snapshot(): Record<string, Selection> {
    return Object.fromEntries(this.#choices);
  }
}
