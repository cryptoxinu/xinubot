import type { NoticeCard, VaultChip } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { forgetHost } from './asks.ts';
import { chip } from './chip.ts';
import { stopRekey } from './rekey.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The card that lists what was on "Always" before a restore. */
const WERE_ALWAYS = 'vault_were_always';
const textFor = (n: number): string =>
  `${n === 1 ? 'This was' : 'These were'} on “Always” before the restore. Now your bots ask you each time. Your Face ID or Touch ID turns ${n === 1 ? 'it' : 'them'} on again.`;

/** The talk that an item came from, where that is private to one device. */
const PRIVATE_TALK = `SELECT h.id FROM vault_takes k
  LEFT JOIN messages m ON m.id = k.source LEFT JOIN cards c ON c.id = k.source
  JOIN threads h ON h.id = ifnull(m.thread_id, c.thread_id)
  WHERE k.item_id = ? AND h.private_to IS NOT NULL ORDER BY h.id LIMIT 1`;

/**
 * The vault in the one step of a restore. Nothing is released without the owner afterwards: what was on "Always" is at
 * "Ask me", and one card lists it. Each choice, and each item that is gone, is told to Xinu Host again, whose newer word
 * wins, so that an older row never brings an "Always" back. A key that was about to change does not.
 *
 * After a rollback Xinu Host is the same, so what it still holds for "Always" may stay so. A key that was about to change
 * may be in force there by now, so it still waits here, and the vault asks which one holds.
 */
export function restoreVault(t: Tx, kind: 'restore' | 'rollback', now: number): void {
  forgetHost(t, now);
  t.prepare('DELETE FROM vault_asks').run();
  if (kind === 'restore') {
    stopRekey(t, now);
    const were = t
      .prepare("SELECT id FROM vault_items WHERE choice = 'always' AND state <> 'removed' ORDER BY title, id")
      .all()
      .map((r) => String(r['id']));
    t.prepare(
      `UPDATE vault_items SET choice = 'ask', choice_body = NULL, choice_key_id = NULL, choice_signature = NULL
       WHERE choice = 'always'`,
    ).run();
    // The key of the Mac that is gone opens nothing here. What has no other lock keeps it, for the day that Mac is back.
    t.prepare(
      "UPDATE vault_versions SET host_wrap = NULL WHERE json_extract(envelope, '$.owner') IS NOT NULL",
    ).run();
    tell(t, were);
  }
  t.prepare("UPDATE vault_items SET choice_state = 'asked' WHERE choice_state = 'held'").run();
}

/** A talk that is private to one device has a card of its own, as no other device may know what comes from there. */
function tell(t: Tx, items: readonly string[]): void {
  const talk = t.prepare(PRIVATE_TALK);
  const byTalk = Map.groupBy(items, (item) => talk.get([item])?.['id'] as string | undefined);
  for (const [threadId, its] of byTalk)
    putNotice(t, {
      ...{ code: WERE_ALWAYS, text: textFor(its.length), actions: ['open', 'ack'] },
      opens: { place: 'vault_turn_on' },
      ...{ chips: its.flatMap((item) => chip(t, item) ?? []) },
      ...(threadId === undefined ? {} : { threadId }),
    });
}

const openCards = (r: Reader): { id: string; threadId: string; body: NoticeCard }[] =>
  r
    .prepare(
      `SELECT id, thread_id, body FROM cards
       WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ? ORDER BY rowid`,
    )
    .all([WERE_ALWAYS])
    .map((c) => ({
      ...{ id: String(c['id']), threadId: String(c['thread_id']) },
      body: JSON.parse(String(c['body'])) as NoticeCard,
    }));
const itemsOn = ({ body }: { body: NoticeCard }): string[] => (body.chips ?? []).map((c) => c.item);

/** What waits for the owner to turn it on again. Whoever closed the card wants to be asked. */
export const wereAlways = (r: Reader, shows: (threadId: string) => boolean): string[] =>
  openCards(r)
    .filter((c) => shows(c.threadId))
    .flatMap(itemsOn);

/** The owner has chosen for this item since the restore, so it is listed no more. With the last one the card is done. */
export function chosenSince(t: Tx, item: string, by: string): void {
  for (const c of openCards(t)) {
    if (!itemsOn(c).includes(item)) continue;
    const chips: VaultChip[] = (c.body.chips ?? []).filter((x) => x.item !== item);
    const body = { ...c.body, chips };
    if (chips.length === 0) t.updateCard(c.id, { body, state: 'resolved', resolvedBy: by });
    else t.updateCard(c.id, { body: { ...body, text: textFor(chips.length) } });
  }
}
