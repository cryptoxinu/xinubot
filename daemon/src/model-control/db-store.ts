/**
 * The durable `SelectionStore`, backed by the `model_choices` table (schema.ts). It is the production store behind the
 * Models surface; the in-memory one in `store.ts` stays for the resolver's unit tests. The revision and the writes of
 * one `apply` share a single transaction, so a change-for-everyone is all-or-nothing and never races another writer
 * between the revision check and the write (L40-A7).
 */
import type { Store, Tx } from '../store/index.ts';
import { MODEL_CHOICES_REVISION_ID } from './schema.ts';
import {
  type Applied,
  type ScopeKey,
  type SelectionStore,
  type SelectionWrite,
  StaleRevision,
} from './store.ts';
import type { Role, Selection } from './types.ts';

type Clock = { now(): number };
type Reader = Parameters<Parameters<Store['readTx']>[0]>[0];

const idOf = (k: ScopeKey): string => k.id ?? '';

function revisionOf(r: Reader): number {
  const row = r
    .prepare('SELECT revision FROM model_choices_meta WHERE id = ?')
    .get([MODEL_CHOICES_REVISION_ID]);
  return Number(row?.['revision'] ?? 0);
}

function readChoice(r: Reader, key: ScopeKey): Selection | null {
  const row = r
    .prepare('SELECT choice FROM model_choices WHERE scope_kind = ? AND scope_id = ? AND role = ?')
    .get([key.kind, idOf(key), key.role]);
  return row === undefined ? null : (JSON.parse(String(row['choice'])) as Selection);
}

export class SqliteSelectionStore implements SelectionStore {
  readonly #store: Pick<Store, 'tx' | 'readTx'>;
  readonly #clock: Clock;

  constructor(store: Pick<Store, 'tx' | 'readTx'>, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  /** The same choices inside a transaction that is open already, as the handler of a route has one. */
  within(t: Tx): SelectionStore {
    return new SqliteSelectionStore({ tx: (fn) => fn(t), readTx: (fn) => fn(t) }, this.#clock);
  }

  read(key: ScopeKey): Selection | null {
    return this.#store.readTx((r) => readChoice(r, key));
  }

  revision(): number {
    return this.#store.readTx(revisionOf);
  }

  apply(expected: number, writes: SelectionWrite[]): Applied {
    return this.#store.tx((t: Tx) => {
      const actual = revisionOf(t);
      if (expected !== actual) throw new StaleRevision(expected, actual);
      // Read every touched row as it is now, so an undo puts back exactly what was there (L40-A7).
      const inverse: SelectionWrite[] = writes.map(({ key }) => ({ key, choice: readChoice(t, key) }));
      const now = this.#clock.now();
      for (const { key, choice } of writes) {
        if (choice === null) {
          t.prepare('DELETE FROM model_choices WHERE scope_kind = ? AND scope_id = ? AND role = ?').run([
            key.kind,
            idOf(key),
            key.role,
          ]);
        } else {
          t.prepare(
            `INSERT INTO model_choices (scope_kind, scope_id, role, choice, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (scope_kind, scope_id, role) DO UPDATE SET choice = excluded.choice, updated_at = excluded.updated_at`,
          ).run([key.kind, idOf(key), key.role, JSON.stringify(choice), now, now]);
        }
      }
      const revision = actual + 1;
      t.prepare('UPDATE model_choices_meta SET revision = ? WHERE id = ?').run([
        revision,
        MODEL_CHOICES_REVISION_ID,
      ]);
      return { revision, inverse };
    });
  }

  everyone(role: Role, choice: Selection | null): void {
    this.apply(this.revision(), [{ key: { kind: 'everyone', role }, choice }]);
  }

  override(
    key: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role },
    choice: Selection | null,
  ): void {
    this.apply(this.revision(), [{ key, choice }]);
  }

  setBot(bot: string, role: Role, choice: Selection | null): void {
    this.apply(this.revision(), [{ key: { kind: 'bot', id: bot, role }, choice }]);
  }
}
