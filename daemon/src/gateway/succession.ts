import type { SqlDriver, Tx } from '../store/index.ts';
import { readMeta, writeMeta } from './meta.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/**
 * A device that took the place of one from before a restore, until its first signed call. Until then the app may not know
 * that both sides said yes: it can have ended before it heard, and then it stands where it was and scans again. So the
 * secret of its former row stays, and the same key may claim that place once more.
 */
type Successor = { former: string; device: string };

const all = (r: Reader): Successor[] => readMeta<Successor[]>(r, 'successors', []);

export const successorOf = (r: Reader, former: string): string | null =>
  all(r).find((s) => s.former === former)?.device ?? null;

export const formerOf = (r: Reader, device: string): string | null =>
  all(r).find((s) => s.device === device)?.former ?? null;

export function noteSuccessor(t: Tx, s: Successor, now: number): void {
  writeMeta(t, 'successors', [...all(t).filter((x) => x.former !== s.former), s], now);
}

export function forgetSuccessor(t: Tx, device: string, now: number): void {
  const left = all(t).filter((s) => s.device !== device);
  writeMeta(t, 'successors', left, now);
}
