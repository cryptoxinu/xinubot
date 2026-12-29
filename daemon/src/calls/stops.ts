import { createHmac, randomBytes } from 'node:crypto';
import { type Reader, meta } from '../engine/rows.ts';
import type { Revocations } from '../ledger/port.ts';
import type { Tx } from '../store/index.ts';

/** What the line of the ledger is about. */
export const CALL_STOP = 'call_stop';

/** With the key of the installation: the few digits of a number would soon be found from a plain digest. */
const digestOf = (r: Reader, salt: string, number: string): string =>
  createHmac('sha256', meta(r, 'digest_key') ?? '')
    .update(`call_stop\n${salt}\n${number}`)
    .digest('base64url');

/** Whether somebody at this number has said that they do not want to be called. */
export const isStopped = (r: Reader, number: string): boolean =>
  r
    .prepare('SELECT salt, digest FROM call_stops')
    .all([])
    .some((s) => digestOf(r, String(s['salt']), number) === s['digest']);

const put = (t: Tx, salt: string, digest: string, now: number): void =>
  void t
    .prepare('INSERT OR IGNORE INTO call_stops (salt, digest, created_at) VALUES (?, ?, ?)')
    .run([salt, digest, now]);

/** For good: here, and in the ledger beside the backups, whose line is on the disk before this commits. */
export function stopNumber(t: Tx, ledger: Pick<Revocations, 'stopped'>, number: string, now: number): void {
  if (isStopped(t, number)) return;
  const salt = randomBytes(12).toString('base64url');
  const digest = digestOf(t, salt, number);
  put(t, salt, digest, now);
  ledger.stopped(t, CALL_STOP, `${salt}.${digest}`);
}

/** Does a line of the ledger again in a database that is older than it. */
export function stopAgain(t: Tx, line: string, now: number): void {
  const [salt = '', digest = ''] = line.split('.');
  if (salt !== '' && digest !== '') put(t, salt, digest, now);
}
