import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { Signed } from './reach.ts';
import type { SystemId } from './rows.ts';

/*
 * The owner has signed the sheet of a system whose packages nobody could run before, and then its tests did not hold. The
 * bot repairs it, and is not asked to bring the same sheet again: what they signed stands for a week, for this name alone.
 */

const STREAM = 'signed';
const KEPT_MS = 7 * 24 * 3_600_000;
const accountOf = ({ bot, slug }: SystemId): string => `sys:${bot}/${slug}`;

export function keepSigned(t: Tx, clock: Clock, id: SystemId, right: Signed): void {
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([accountOf(id), STREAM, JSON.stringify(right), clock.now()]);
}
export function signedBefore(r: Reader, id: SystemId, now: number): Signed | undefined {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ? AND created_at > ?')
    .get([accountOf(id), STREAM, now - KEPT_MS]);
  return row === undefined ? undefined : (JSON.parse(String(row['position'])) as Signed);
}
/** Of one system that is in force now, or of all that these keys had signed. */
export function dropSigned(t: Tx, id: SystemId | null, keys: ReadonlySet<string> = new Set()): void {
  if (id !== null) {
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([accountOf(id), STREAM]);
    return;
  }
  const all = t
    .prepare("SELECT account_id, position FROM cursors WHERE stream = ? AND account_id GLOB 'sys:*'")
    .all([STREAM]);
  for (const x of all) {
    const { keyId } = JSON.parse(String(x['position'])) as Signed;
    if (keyId !== undefined && keys.has(keyId))
      t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([
        String(x['account_id']),
        STREAM,
      ]);
  }
}
