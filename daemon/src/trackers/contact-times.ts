import { sha256Hex } from '@xinu/proto/signing';
import { parseHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** The newest of a space are kept. Whoever wrote longer ago than all of these is named by nobody. */
const MOST_KEPT = 5000;

/** That somebody wrote to the owner, or met them. */
export interface ContactTime {
  kind: 'mail' | 'event';
  accountId: string;
  /** The mail or the event, as evidence names it. */
  ref: string;
  at: number;
}

/** An address as it stands in the table: nobody can read it there. Null for a number or a name. */
const digestOf = (space: string, handle: string): string | null => {
  const address = parseHandle('email', handle)?.value;
  return address === undefined ? null : sha256Hex(`contact\n${space}\n${address}`);
};

/** Notes when these people were last heard from. An older time never takes the place of a newer one. */
export function noteContact(
  t: Tx,
  w: ContactTime & { space: string; handles: readonly string[]; now: number },
): void {
  const put = t.prepare(
    `INSERT INTO contact_times (space, address, kind, account_id, ref, at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (space, address, kind, account_id) DO UPDATE SET ref = excluded.ref, at = excluded.at
       WHERE excluded.at > contact_times.at`,
  );
  // A clock that is wrong elsewhere makes no contact of tomorrow.
  const at = Math.min(w.at, w.now);
  for (const handle of new Set(w.handles)) {
    const address = digestOf(w.space, handle);
    if (address !== null) put.run([w.space, address, w.kind, w.accountId, w.ref, at, w.now]);
  }
  t.prepare(
    `DELETE FROM contact_times WHERE space = ?1 AND rowid NOT IN (
       SELECT rowid FROM contact_times WHERE space = ?1 ORDER BY at DESC, rowid DESC LIMIT ${MOST_KEPT})`,
  ).run([w.space]);
}

/** When one of these addresses was last heard from, after `since`. */
export function newestContact(
  r: Reader,
  space: string,
  handles: readonly string[],
  since: number,
): ContactTime | null {
  const digests = handles.flatMap((h) => digestOf(space, h) ?? []);
  if (digests.length === 0) return null;
  const row = r
    .prepare(
      `SELECT * FROM contact_times WHERE space = ? AND at > ? AND address IN (SELECT value FROM json_each(?))
       ORDER BY at DESC, ref LIMIT 1`,
    )
    .get([space, since, JSON.stringify(digests)]);
  return row === undefined
    ? null
    : {
        ...{ kind: row['kind'] === 'event' ? 'event' : 'mail', accountId: String(row['account_id']) },
        ...{ ref: String(row['ref']), at: Number(row['at']) },
      };
}
