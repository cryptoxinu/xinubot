/** What stays known of a sign-in at the owner's ChatGPT plan between two starts of the program. No secret is in it. */
import type { JsonObject } from '@xinu/proto';
import type { PlanModel } from '../../models/plan-door.ts';
import type { SqlDriver, Tx } from '../../store/index.ts';

export interface Kept {
  plan: string;
  /** Masked. */
  email?: string;
  models: PlanModel[];
  /** When the program last named them. */
  at: number;
  room?: { usedPct: number; fullAgainAt?: number };
}
type Reader = Pick<SqlDriver, 'prepare'>;

const PREFIX = 'codex_plan:';

export function readKept(r: Reader, account: string): Kept | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([PREFIX + account]);
  return row === undefined ? null : (JSON.parse(String(row['value'])) as Kept);
}
export function writeKept(t: Tx, account: string, kept: Kept, now: number): void {
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([PREFIX + account, JSON.stringify(kept as unknown as JsonObject), now]);
}
export function dropKept(t: Tx, account: string): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([PREFIX + account]);
}
/** The accounts of which something is kept. */
export function keptAccounts(r: Reader): string[] {
  return r
    .prepare('SELECT key FROM meta WHERE substr(key, 1, ?) = ?')
    .all([PREFIX.length, PREFIX])
    .map((row) => String(row['key']).slice(PREFIX.length));
}
