import type { HealthChanged } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Store, Tx } from '../store/index.ts';

export const BACKUP_STATES = [
  ...['ok', 'not_configured', 'running', 'late', 'destination_missing', 'destination_full', 'failed'],
  ...['prune_pending', 'superseded'],
] as const;

/** Without a good set for this long it is late: one night was missed. */
export const LATE_MS = 26 * 60 * 60 * 1000;
/** After two nights the owner hears of it. */
export const TELL_MS = 50 * 60 * 60 * 1000;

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
  backup_failed: 'There has been no good backup for two nights.',
  backup_same_disk:
    'Backups are on the same disk as the data. If it fails, both are gone. Choose another disk.',
  backup_sets_stale: 'Older backups still hold what you removed, because no new backup has worked yet.',
  backup_superseded:
    'Another Mac has taken over from this one, so this one is paused and makes no more backups.',
  restore_test_failed: 'The weekly test could not open the last backup.',
  restore_drill_due: 'Time to try your recovery key: open Xinu Host and run a drill.',
  restore_report:
    'This Mac was restored from a backup, and everything is paused. Xinu Host shows what changed. Nothing is sent until you resume.',
  ledger_from_client:
    'A paired device knew of something you had removed or revoked and this Mac did not. It is done now.',
} as const;
export type NoticeCode = keyof typeof TEXTS;

/** One card for each time that something goes wrong: none when one was made since `since`. */
export function tellOnce(t: Tx, code: NoticeCode, since: number, more = ''): boolean {
  const there = t
    .prepare(
      `SELECT 1 FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? AND created_at >= ? LIMIT 1`,
    )
    .get([code, since]);
  if (there !== undefined) return false;
  return putNotice(t, { code, text: `${TEXTS[code]}${more === '' ? '' : ` ${more}`}` }) !== null;
}
