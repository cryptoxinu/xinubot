import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';

/** What was written or fetched, read back from where it lies now. */
export interface Stored {
  sha256: string;
  size: number;
}

/**
 * The place outside this Mac's data where the sealed files go. Names are those of `isStoredName`. In a release every call
 * goes through Xinu Host, which alone may read the folder that the owner chose.
 */
export interface Destination {
  stat(): Promise<{ present: boolean; freeBytes: number | null; sameVolumeAsData: boolean }>;
  /**
   * All files whose names begin so, or none and an error: one that cannot be read never looks like an empty one. A file
   * that is not whole yet is not among them.
   */
  list(prefix: string): Promise<{ name: string; size: number }[]>;
  /** One that is not there is no error. */
  remove(name: string): Promise<void>;
  /** Copies a file of `backup/outbox/`: it is there under its name only when it is whole and on the disk. */
  put(name: string, fromOutbox: string): Promise<Stored>;
  /** Copies into a folder of ours. `not_found` when there is no such file. */
  get(name: string, toInbox: string): Promise<Stored>;
}

export type BackupTrouble =
  | 'busy'
  | 'not_configured'
  | 'destination_missing'
  | 'destination_full'
  | 'destination_unreadable'
  | 'destination_silent'
  | 'other_key'
  | 'superseded'
  | 'second_copy'
  | 'snapshot_slow'
  | 'copy_damaged'
  | 'home_damaged'
  | 'blob_missing'
  | 'not_as_written'
  | 'host_short'
  | 'restore_open'
  | 'stopped';

const SAYS: Readonly<Record<BackupTrouble, [ErrorCode, string]>> = {
  busy: ['conflict', 'a backup or a test is under way'],
  not_configured: ['unsupported', 'no place for backups was chosen yet'],
  destination_missing: ['tool_failed', 'the place for backups is not there'],
  destination_full: ['disk_low', 'the place for backups is full'],
  destination_unreadable: ['tool_failed', 'the place for backups cannot be read or written right now'],
  destination_silent: ['timeout', 'the place for backups does not answer'],
  other_key: ['conflict', 'the place holds backups under another recovery key'],
  superseded: ['conflict', 'another Mac has taken over from this one'],
  second_copy: ['conflict', 'a second copy of this installation writes backups to the same place'],
  snapshot_slow: ['timeout', 'the copy of the database took too long'],
  copy_damaged: ['tool_failed', 'the copy of the database is damaged'],
  home_damaged: ['tool_failed', 'the history of the files in home/ is damaged'],
  blob_missing: ['tool_failed', 'a file that the database names is missing or damaged'],
  not_as_written: ['tool_failed', 'the place for backups does not hold what was written there'],
  host_short: ['host_busy', 'this computer is short of memory, and other work on it goes first'],
  restore_open: ['conflict', 'a copy is on its way back here, and no backup is made before it is in place'],
  stopped: ['conflict', 'the backup was stopped'],
};

export function trouble(reason: BackupTrouble): XinuError {
  const [code, text] = SAYS[reason];
  return new XinuError(code, text, { reason });
}
export const reasonOf = (e: unknown): string | undefined => {
  const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
  return typeof reason === 'string' ? reason : undefined;
};
