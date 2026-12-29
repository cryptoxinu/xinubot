import { allRows, isRoot } from '../connections/rows.ts';
import type { Connections } from '../connections/service.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/**
 * While this installation is being removed, every account goes as if the person had taken it away: Connections tells each
 * service, and the sign-ins of the models are among them (R-249). Asked again and again, so one that is added meanwhile
 * goes too.
 */
export function endAccounts(t: Tx, connections: Pick<Connections, 'remove'>): void {
  for (const a of allRows(t)) if (isRoot(a) && a.state !== 'removing') connections.remove(t, a.id);
}
/** The row of an account goes last, after its service was told or could not be. */
export const hasEnded = (r: Reader): boolean => allRows(r).length === 0;
