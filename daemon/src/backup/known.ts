import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { metaOf, putMeta } from './claim.ts';

/** What `meta` keeps of the backups of this Mac. */
export interface Place {
  label: string;
  fingerprint: string;
  /** When the owner chose it. */
  at: number;
}
export interface Tested {
  at: number;
  set: string;
}

export const DRILL_EVERY_MS = 90 * 24 * 60 * 60 * 1000;
export const FIRST_DRILL_MS = 7 * 24 * 60 * 60 * 1000;

const read = <T>(r: Reader, key: string): T | null => {
  const text = metaOf(r, key);
  return text === null ? null : (JSON.parse(text) as T);
};
const numberOf = (r: Reader, key: string): number | null => read<number>(r, key);

export const placeOf = (r: Reader): Place | null => read<Place>(r, 'backup_destination');
export const lastGoodAt = (r: Reader): number | null => numberOf(r, 'backup_last_good_at');
export const lastTested = (r: Reader): Tested | null => read<Tested>(r, 'restore_last_tested_at');
export const lastDrillAt = (r: Reader): number | null => numberOf(r, 'restore_last_drill_at');
export const drillDueAt = (r: Reader): number | null => numberOf(r, 'restore_drill_due_at');
/** Why the last run failed; null: it was good. */
export const lastFailure = (r: Reader): string | null => metaOf(r, 'backup_last_why');
export const noteFailure = (t: Tx, why: string | null, now: number): void =>
  putMeta(t, 'backup_last_why', why, now);
/** Runs that failed one after another, and when the last of them did. A good one ends it. */
export interface Tries {
  count: number;
  at: number;
}
export const failedTries = (r: Reader): Tries | null => read<Tries>(r, 'backup_tries');
export const noteTries = (t: Tx, tries: Tries | null, now: number): void =>
  putMeta(t, 'backup_tries', tries === null ? null : JSON.stringify(tries), now);
/** The sets of this Mac that were begun and whose runs did not end well, oldest first. Some of them are whole. */
export const unfinishedSets = (r: Reader): string[] => read<string[]>(r, 'backup_unfinished') ?? [];
export const noteUnfinished = (t: Tx, sets: readonly string[], now: number): void =>
  putMeta(t, 'backup_unfinished', sets.length === 0 ? null : JSON.stringify(sets), now);
/** Why the last test failed; null: it did not. A later one that passes ends that. */
export const testFailure = (r: Reader): string | null => metaOf(r, 'restore_test_why');
export const noteTestFailure = (t: Tx, why: string | null, now: number): void =>
  putMeta(t, 'restore_test_why', why, now);
/** The second lock of an export (R-532), which is public. An export does not ask the Keychain. */
export const exportPubOf = (r: Reader): string | null => metaOf(r, 'export_recovery_pub');
export function noteExportPub(t: Tx, pub: string | null, now: number): void {
  if (exportPubOf(t) !== pub) putMeta(t, 'export_recovery_pub', pub, now);
}
/** So many more runs remove nothing: the ledger had to be made again, and may lack a line or say one twice. */
export const RUNS_AFTER_REBUILD = 2;
export const removesNothing = (r: Reader): number => numberOf(r, 'ledger_rebuilt') ?? 0;
export const noteRemovesNothing = (t: Tx, runs: number, now: number): void =>
  putMeta(t, 'ledger_rebuilt', runs === 0 ? null : runs, now);
/** The purges with `keepOldSets` whose sets have their marks. From then on the owner's word on each set counts. */
export const keepsDone = (r: Reader): string[] => read<string[]>(r, KEEPS) ?? [];
export const noteKeepsDone = (t: Tx, purges: readonly string[], now: number): void =>
  putMeta(t, KEEPS, purges.length === 0 ? null : JSON.stringify(purges), now);
const KEEPS = 'backup_keeps_done';
/** The damaged files that the owner has heard of, each with what was said: that it is lost, or that the backup has it. */
export type Told = Readonly<Record<string, 'lost' | 'here'>>;
export const toldFiles = (r: Reader): Told => read<Told>(r, 'backup_files_told') ?? {};
export const noteTold = (t: Tx, files: Told, now: number): void =>
  putMeta(t, 'backup_files_told', Object.keys(files).length === 0 ? null : JSON.stringify(files), now);

/** Lost files that the owner has let go: nobody counts or asks about them any more. */
export const letGoFiles = (r: Reader): string[] => read<string[]>(r, LET_GO) ?? [];
export const noteLetGo = (t: Tx, files: readonly string[], now: number): void =>
  putMeta(t, LET_GO, files.length === 0 ? null : JSON.stringify(files), now);
export const LET_GO = 'backup_files_let_go';
/** So many damaged files came back from the destination by themselves since the last notice said so. */
export const putBackSince = (r: Reader): number => numberOf(r, 'backup_files_put_back') ?? 0;
export const notePutBack = (t: Tx, files: number, now: number): void =>
  putMeta(t, 'backup_files_put_back', files === 0 ? null : files, now);

/** How often damage was repaired by itself, and which files it was: a disk that fails looks like this. */
interface Repairs {
  at: number[];
  files: Record<string, number>;
}
const REPAIRS = 'backup_repairs';
const REPAIRS_COUNT_MS = 90 * 24 * 60 * 60 * 1000;
/** The third time is no accident any more, and neither are so many files at once. */
const TIMES = 3;
const AT_ONCE = 10;
/** Counts one repair. True: it is time to tell the owner of the disk, and the count begins anew. */
export function noteRepair(t: Tx, files: readonly string[], now: number): boolean {
  const before = read<Repairs>(t, REPAIRS) ?? { at: [], files: {} };
  const next: Repairs = {
    at: [...before.at.filter((at) => Math.abs(now - at) < REPAIRS_COUNT_MS), now],
    files: { ...before.files, ...Object.fromEntries(files.map((f) => [f, (before.files[f] ?? 0) + 1])) },
  };
  const fails =
    next.at.length >= TIMES || files.length >= AT_ONCE || files.some((f) => (next.files[f] ?? 0) >= TIMES);
  putMeta(t, REPAIRS, fails ? null : JSON.stringify(next), now);
  return fails;
}

/**
 * The owner chose a place, or another one. Under another key everything that was proven belongs to the old one: a set, a
 * test and a drill are asked for again (rule 40).
 */
export function choosePlace(t: Tx, p: Omit<Place, 'at'>, now: number): void {
  const before = placeOf(t);
  if (before?.fingerprint !== p.fingerprint) {
    noteExportPub(t, null, now);
    for (const key of ['backup_last_good_at', 'restore_last_tested_at', 'restore_last_drill_at'])
      putMeta(t, key, null, now);
    if (drillDueAt(t) !== null) putMeta(t, 'restore_drill_due_at', now + FIRST_DRILL_MS, now);
  }
  // The owner means this Mac, whatever a second copy of it has written there meanwhile (rule 34).
  putMeta(t, 'backup_wrote', null, now);
  // Other sets may lie there, without the marks.
  noteKeepsDone(t, [], now);
  putMeta(t, 'backup_destination', JSON.stringify({ ...p, at: now } satisfies Place), now);
}

export function noteTested(t: Tx, set: string, now: number): void {
  putMeta(t, 'restore_last_tested_at', JSON.stringify({ at: now, set } satisfies Tested), now);
}
export function noteDrill(t: Tx, now: number): void {
  putMeta(t, 'restore_last_drill_at', now, now);
  putMeta(t, 'restore_drill_due_at', now + DRILL_EVERY_MS, now);
}

/** A sentence for the audit log, which never names the folder. */
export const chosen = (p: Omit<Place, 'at'>): JsonObject => ({ did: 'configure', key: p.fingerprint });
