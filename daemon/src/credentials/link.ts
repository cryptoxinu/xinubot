import type { FlowStep } from './fill.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';

/** What the row of a site says of how to sign in there: where, and how the site calls its fields. No value. */
export interface SignInLink {
  /** Rises when the account becomes another one. */
  binding: number;
  loginUrl: string | null;
}

export function linkOf(r: Reader, account: string): SignInLink {
  const row = r
    .prepare(
      `SELECT binding, paused, json_extract(config, '$.loginUrl') AS login_url FROM accounts
       WHERE id = ? AND kind = 'site' AND state <> 'removing'`,
    )
    .get([account]);
  if (row === undefined) throw new XinuError('not_found', 'there is no such site');
  // A pause ends what is under way, and nothing begins until it is over (R-619).
  if (row['paused'] === 1) throw new XinuError('paused', 'the owner has paused this site');
  const url = row['login_url'];
  return { binding: Number(row['binding']), loginUrl: typeof url === 'string' ? url : null };
}

/**
 * After a sign-in that worked. False: the account is another one since, and nothing is written. `binding` is the one that the
 * account got or kept by this sign-in. An address with a part that looks like chance is not kept: it can open something by
 * itself, and the next time it is another one.
 */
export function writeLink(
  t: Tx,
  account: string,
  { loginUrl, flow, binding }: { loginUrl: string; flow: readonly FlowStep[]; binding: number },
): boolean {
  const { changes } = t
    .prepare(
      `UPDATE accounts SET config = json_set(config, '$.loginUrl', ?, '$.flow', json(?))
       WHERE id = ? AND kind = 'site' AND state <> 'removing' AND binding = ?`,
    )
    .run([
      hasChance(new URL(loginUrl).pathname) ? null : loginUrl,
      ...[JSON.stringify(flow), account, binding],
    ]);
  return Number(changes) > 0;
}
const hasChance = (path: string): boolean =>
  path.split('/').some((part) => {
    const kinds = [/\d/, /[a-z]/, /[A-Z]/].filter((k) => k.test(part)).length;
    return part.length >= 40 || (part.length >= 16 && kinds >= 2 && /\d/.test(part));
  });
