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
      `SELECT binding, json_extract(config, '$.loginUrl') AS login_url FROM accounts
       WHERE id = ? AND kind = 'site' AND state <> 'removing'`,
    )
    .get([account]);
  if (row === undefined) throw new XinuError('not_found', 'there is no such site');
  const url = row['login_url'];
  return { binding: Number(row['binding']), loginUrl: typeof url === 'string' ? url : null };
}

/** After a sign-in that worked. */
export function writeLink(t: Tx, account: string, loginUrl: string, flow: readonly FlowStep[]): void {
  t.prepare(
    `UPDATE accounts SET config = json_set(config, '$.loginUrl', ?, '$.flow', json(?)) WHERE id = ? AND kind = 'site'`,
  ).run([loginUrl, JSON.stringify(flow), account]);
}
