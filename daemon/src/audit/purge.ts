import type { Tx } from '../store/index.ts';

/** Takes the content of rows and leaves a marker in their place. The chain runs over the digests, so it still checks. */
export function purgeRows(t: Tx, rows: readonly number[], tombstoneId: string): void {
  const blank = t.prepare("UPDATE audit_log SET body = json_object('purged', ?), salt = '' WHERE n = ?");
  for (const n of rows) blank.run([tombstoneId, n]);
}
