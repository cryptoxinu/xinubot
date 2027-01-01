import type { Json } from '@xinu/proto';
import type { SqlDriver, Tx } from '../store/index.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { ComputerId } from './types.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** What of a computer outlives the process: that the owner has it, and which runs stand still because of it. */
export interface ComputerRow {
  gen: number;
  since: number;
  /** Nobody but the owner lets the bot in again (rule 32). */
  barred: boolean;
  /** Somebody of the owner's had it when this was written, in whatever scope. */
  closed: boolean;
  /** The owner gave the Mac back, but the guest has yet to confirm it. */
  thawPending?: true;
  /** The runs that stand still until it is given back. */
  runs: string[];
  /** The one among them that the owner has paused by itself. */
  paused?: string;
  /** The owner was asked whether it goes back, and is asked once. */
  asked?: true;
  /** For that question: its name, and the bot that was at work. */
  name: string;
  bot?: string;
}

const key = (id: string): `computer:${string}` => `computer:${id}`;

export const fresh = (now: number): ComputerRow => ({
  ...{ gen: 0, since: now, barred: false, closed: false, runs: [], name: '' },
});
export const readRow = (r: Reader, id: string): ComputerRow | null =>
  readMeta<Json>(r, key(id), null) as unknown as ComputerRow | null;
export const writeRow = (t: Tx, id: string, row: ComputerRow, now: number): void =>
  writeMeta(t, key(id), { ...row }, now);
export const dropRow = (t: Tx, id: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([key(id)]);
export const allRows = (r: Reader): [ComputerId, ComputerRow][] =>
  r
    .prepare("SELECT key, value FROM meta WHERE key LIKE 'computer:%'")
    .all()
    .map((x) => [
      String(x['key']).slice('computer:'.length) as ComputerId,
      JSON.parse(String(x['value'])) as ComputerRow,
    ]);
