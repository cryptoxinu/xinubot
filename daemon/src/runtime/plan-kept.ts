/** What stays known of a sign-in at a plan between two starts of its program: one row of `meta` each. No secret is in it. */
import type { PlanModel } from '../models/plan-door.ts';
import type { SqlDriver, Tx } from '../store/index.ts';

export interface Kept {
  /** What the vendor calls the plan, where its program says so. */
  plan?: string;
  /** Masked. */
  email?: string;
  models: PlanModel[];
  /** When the program last named them. */
  at: number;
  room?: { usedPct: number; fullAgainAt?: number };
}
type Reader = Pick<SqlDriver, 'prepare'>;

export interface KeptRows {
  read: (r: Reader, account: string) => Kept | null;
  write: (t: Tx, account: string, kept: Kept, now: number) => void;
  drop: (t: Tx, account: string) => void;
  /** The accounts of which something is kept. */
  accounts: (r: Reader) => string[];
}

/** `prefix`: of the keys of one program. */
export const keptRows = (prefix: string): KeptRows => ({
  read(r, account) {
    const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([prefix + account]);
    return row === undefined ? null : (JSON.parse(String(row['value'])) as Kept);
  },
  write(t, account, kept, now) {
    t.prepare(
      'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run([prefix + account, JSON.stringify(kept), now]);
  },
  drop(t, account) {
    t.prepare('DELETE FROM meta WHERE key = ?').run([prefix + account]);
  },
  accounts: (r) =>
    r
      .prepare('SELECT key FROM meta WHERE substr(key, 1, ?) = ?')
      .all([prefix.length, prefix])
      .map((row) => String(row['key']).slice(prefix.length)),
});
