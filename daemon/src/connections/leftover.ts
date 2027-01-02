import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

const LEFT = 'connections_left';

/**
 * Connections whose sign-in is still on this Mac, while a way back of an update took their rows away (rule 42 of L34). The
 * order stands until each is deleted here. The service hears nothing of it.
 */
export const leftBundles = (r: Reader): string[] => JSON.parse(metaOf(r, LEFT) ?? '[]') as string[];

export function forgetBundles(t: Tx, ids: readonly string[], now: number): void {
  if (ids.length > 0) note(t, [...new Set([...leftBundles(t), ...ids])], now);
}
export function bundleForgotten(t: Tx, id: string, now: number): void {
  note(
    t,
    leftBundles(t).filter((one) => one !== id),
    now,
  );
}
const note = (t: Tx, ids: readonly string[], now: number): void =>
  putMeta(t, LEFT, ids.length === 0 ? null : JSON.stringify(ids), now);
