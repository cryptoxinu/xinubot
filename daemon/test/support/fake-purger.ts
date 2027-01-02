import type { DataPurger } from '../../src/memory/purge/purger.ts';
import type { MemoryLedgerEntry, RevocationLedger } from '../../src/ports.ts';
import { dropRef } from '../../src/store/blob-rows.ts';
import { type Store, type Tx, openOf } from '../../src/store/index.ts';

/**
 * Stands for memory (L12), with messages and their files as its only place: a purge blanks them and lets their files go,
 * a forget hides them, an undo shows them again. As the real one it notes a tombstone first, asks for its line, and only then removes; and a repeat of what
 * it knows ends the work without a new tombstone.
 */
export class FakePurger implements Pick<DataPurger, 'reapply' | 'onRecord'> {
  readonly #recorded: ((t: Tx, refs: readonly string[]) => void)[] = [];
  readonly #store: () => Store;
  readonly #ledger: () => RevocationLedger | null;
  /** In order, what a start or a client made it do again. */
  readonly again: string[] = [];
  /** Throws once at the next `reapply`. */
  failsOnce = false;
  /** Each `reapply` waits for this first. */
  held: Promise<void> | null = null;
  remaining: string[] = [];
  unresolved: string[] = [];

  constructor(o: { store: () => Store; ledger: () => RevocationLedger | null }) {
    this.#store = o.store;
    this.#ledger = o.ledger;
  }

  onRecord(fn: (t: Tx, refs: readonly string[]) => void): void {
    this.#recorded.push(fn);
  }

  /** The owner removes these messages for good. */
  async purge(tombstoneId: string, refs: string[], at = 0): Promise<void> {
    const e: MemoryLedgerEntry = {
      ...{ v: 1, kind: 'purge', tombstoneId, at, refs, digests: [], gitObjects: [], keepOldSets: false },
    };
    this.#note(e);
    await this.#ledger()?.append(e);
    this.#remove(e);
  }
  async forget(tombstoneId: string, refs: string[], undone = false): Promise<void> {
    const kind = undone ? ('forget_undone' as const) : ('forget' as const);
    const e: MemoryLedgerEntry = { v: 1, kind, tombstoneId, at: 0, refs };
    this.#note(e);
    await this.#ledger()?.append(e);
    this.#remove(e);
  }

  entries(): MemoryLedgerEntry[] {
    return this.#store()
      .readTx((r) => r.prepare("SELECT value FROM meta WHERE key LIKE 'fake_tomb:%' ORDER BY rowid").all())
      .map((x) => JSON.parse(String(x['value'])) as MemoryLedgerEntry);
  }
  async reapply(
    e: MemoryLedgerEntry,
  ): Promise<{ tombstoneId: string; remaining: string[]; unresolved: string[] }> {
    await this.held;
    if (this.failsOnce) {
      this.failsOnce = false;
      throw new Error('it could not be removed');
    }
    const id = e.kind === 'service_delete' ? e.id : e.tombstoneId;
    this.again.push(`${e.kind} ${id}`);
    this.#note(e);
    if (e.kind !== 'service_delete') await this.#ledger()?.append(e);
    this.#remove(e);
    return { tombstoneId: id, remaining: this.remaining, unresolved: this.unresolved };
  }

  #note(e: MemoryLedgerEntry): void {
    if (e.kind === 'service_delete') return;
    this.#store().tx((t) => {
      if (e.kind === 'purge') {
        for (const fn of this.#recorded) fn(t, e.refs);
      }
      t.prepare('INSERT OR IGNORE INTO meta (key, value, created_at) VALUES (?, ?, 0)').run([
        `fake_tomb:${e.kind}:${e.tombstoneId}`,
        JSON.stringify(e),
      ]);
    });
  }
  #remove(e: MemoryLedgerEntry): void {
    if (e.kind === 'service_delete') return;
    const visible = e.kind === 'forget' ? '0' : '1';
    this.#store().tx((t) => {
      for (const ref of e.refs)
        if (e.kind === 'purge') {
          const { db } = openOf(t);
          const files = db.prepare(
            `SELECT json_extract(b.value, '$.blob') AS sha256 FROM messages m, json_each(m.blocks) b
             WHERE m.id = ? AND json_extract(b.value, '$.blob') IS NOT NULL`,
          );
          for (const { sha256 } of files.all([ref])) dropRef(openOf(t), String(sha256));
          db.prepare("UPDATE messages SET blocks = '[]' WHERE id = ?").run([ref]);
        } else
          t.prepare(
            `INSERT INTO meta (key, value, created_at) VALUES (?, ?, 0)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          ).run([`fake_shown:${ref}`, visible]);
    });
  }
}
