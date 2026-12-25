import type { HealthChanged } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Store, Tx } from '../store/index.ts';
import { notePutBack, putBackSince } from './known.ts';
import type { FilesHere } from './service.ts';
import { dayInWords, inWords } from './whereabouts.ts';

export const BACKUP_STATES = [
  ...['ok', 'not_configured', 'running', 'late', 'destination_missing', 'destination_full', 'failed'],
  ...['prune_pending', 'superseded', 'second_copy', 'damaged'],
] as const;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A set is due when the last one is this old. The time between them counts, not the day of the calendar. */
export const DUE_MS = DAY;
/** Without a good set for this long it is late: one night was missed. */
export const LATE_MS = 26 * HOUR;
/** The owner hears of it after two nights, again after seven days, and then every fourteen. */
const TELL_MS = [50 * HOUR, 7 * DAY] as const;
const TELL_EVERY_MS = 14 * DAY;

/** When the owner had to hear last of what has gone on since then; null: not yet. */
export function toldBy(since: number, now: number): number | null {
  const [first, second] = TELL_MS.map((ms) => since + ms) as [number, number];
  if (now < first) return null;
  if (now < second) return first;
  return second + Math.floor((now - second) / TELL_EVERY_MS) * TELL_EVERY_MS;
}

/** Says each change of the state of a part once, as `health.changed`. */
export class Said {
  readonly #store: () => Store;
  readonly #last = new Map<string, string>();

  constructor(store: () => Store) {
    this.#store = store;
  }

  /** What is well at the first look is not news. */
  say(component: string, state: string, detail?: string): void {
    const before = this.#last.get(component) ?? 'ok';
    this.#last.set(component, state);
    if (before === state) return;
    const payload: HealthChanged = { component, state, ...(detail === undefined ? {} : { detail }) };
    this.#store().tx((t) => t.append({ type: 'health.changed', payload }));
  }
}

const TEXTS = {
  backup_failed: 'There is no new backup.',
  backup_data_damaged: 'The data on this Mac is damaged, so no new backup is made and the good ones stay.',
  backup_off:
    'Backups were turned off at the Mac. No copy is made until they are turned on again in Xinu Host.',
  backup_second_copy:
    'A second copy of this Mac makes backups in the same place, so this one has stopped making them. In Xinu Host, choose the place again on the Mac that should go on.',
  backup_second_copy_there:
    'A second copy of this Mac wanted to make backups in the same place and was turned away. If it still runs, turn Xinu Bot off there.',
  disk_failing:
    'Files on this Mac keep going bad. Each time I put them back from the backup, but this is how a disk fails. Have the disk of this Mac checked soon, and leave the backup disk connected.',
  backup_same_disk:
    'Backups are on the same disk as the data. If it fails, both are gone. Choose another disk.',
  backup_sets_stale: 'Older backups still hold what you removed, because no new backup has worked yet.',
  backup_superseded:
    'Another Mac has taken over from this one, so this one is paused and makes no more backups.',
  restore_test_failed: 'A test could not open all of the last backup.',
  restore_test_not_read: 'The last backup could not be tested.',
  restore_drill_due: 'Time to try your recovery key: open Xinu Host and run a drill.',
  restore_report:
    'This Mac was restored from a backup, and everything is paused. Xinu Host shows what changed. Nothing is sent until you resume.',
  ledger_from_client:
    'A paired device knew of something you had removed or revoked and this Mac did not. It is done now.',
} as const;
export type NoticeCode = keyof typeof TEXTS;

/** What came back by itself is no reason for a card, and one line of the next that is. */
function tell(t: Tx, n: { code: string; text: string; threadId?: string }, now: number): boolean {
  const back = putBackSince(t);
  const [files, were] = back === 1 ? ['damaged file', 'was'] : ['damaged files', 'were'];
  const line = back === 0 ? '' : ` ${back} ${files} ${were} put back from the backup.`;
  if (putNotice(t, { ...n, text: `${n.text}${line}` }) === null) return false;
  if (back > 0) notePutBack(t, 0, now);
  return true;
}

/** One card for each time that something goes wrong: none when one was made since `since`. One from the future is none. */
export function tellOnce(t: Tx, code: NoticeCode, since: number, now: number, more = ''): boolean {
  const there = t
    .prepare(
      `SELECT 1 FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? AND created_at BETWEEN ? AND ? LIMIT 1`,
    )
    .get([code, since, now]);
  if (there !== undefined) return false;
  return tell(t, { code, text: `${TEXTS[code]}${more === '' ? '' : ` ${more}`}` }, now);
}

/** Whoever holds the folder and the key holds all that is in the backups, so the owner hears of each choice (R-546). */
export function tellPlace(t: Tx, label: string, isNewKey: boolean, now: number): void {
  const key = isNewKey ? ', and only your new recovery key opens them' : '';
  const text = `Backups go to “${label}” from now on${key}. If you did not choose that, somebody else did at your Mac.`;
  tell(t, { code: 'backup_place', text }, now);
}

const NAMED_MOST = 3;
/**
 * Says of damaged files which they are, each in the talk where it stands, so that no word of a talk leaves it and the
 * card goes with the talk. When there are many talks one card counts them.
 */
export function tellFiles(t: Tx, code: FileNotice, files: FilesHere['toPutBack'], now: number): void {
  if (files.length === 0) return;
  const zone = ownerZone(t);
  const open = t.prepare('SELECT 1 FROM threads WHERE id = ? AND archived_at IS NULL');
  const talks = Map.groupBy(files, (f) => (f.thread !== null && open.get([f.thread]) ? f.thread : null));
  const isFew = talks.size <= NAMED_MOST;
  for (const [thread, those] of isFew ? talks : [[null, files] as const]) {
    const what = inWords(those, zone);
    const [are, them] = those.length === 1 ? ['is', 'it'] : ['are', 'them'];
    const where = isFew ? '' : ` in ${talks.size} talks`;
    const since = dayInWords(Math.max(...those.map((f) => f.since)), zone);
    const text =
      code === 'backup_file_lost'
        ? `no backup has ${them}. Everything else is backed up.`
        : `I could not put ${them} back. The backup still has ${them} from ${since}. Open Xinu Host to try again.`;
    const n = {
      ...{
        code,
        text: `${what[0]?.toUpperCase()}${what.slice(1)}${where} ${are} damaged on this Mac, and ${text}`,
      },
      ...(thread === null ? {} : { threadId: thread }),
    };
    tell(t, n, now);
  }
}
/** `backup_file_lost`: nobody has a good copy. `backup_file_damaged`: the backup has one, and it did not go into place. */
export type FileNotice = 'backup_file_lost' | 'backup_file_damaged';
