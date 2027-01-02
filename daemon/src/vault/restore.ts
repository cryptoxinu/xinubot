import type { Json, NoticeCard, VaultChip, VaultItem } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { forgetHost } from './asks.ts';
import { chip } from './chip.ts';
import { stopRekey } from './rekey.ts';
import { vaultTalk } from './visibility.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The cards that list what is off "Always" without the owner's word: since a restore, since a new value came, and since
 * the device that signed for it is gone. */
const WERE_ALWAYS = 'vault_were_always';
export const RENEWED = 'vault_new_value';
export const DEVICE_GONE = 'vault_device_gone';
const CODES = [WERE_ALWAYS, RENEWED, DEVICE_GONE] as const;
export type Code = (typeof CODES)[number];
export const isReminder = (code: string): boolean => (CODES as readonly string[]).includes(code);
const SINCE: Readonly<Record<Code, string>> = {
  vault_were_always: ' before the restore.',
  vault_new_value: ', and there is a new value since.',
  vault_device_gone: ', approved on a device that has since been removed or set up again.',
};
const textFor = (code: Code, n: number): string => {
  const why = `${n === 1 ? 'This was' : 'These were'} on “Always”${SINCE[code]}`;
  return `${why} Now your bots ask you each time. Your Face ID or Touch ID turns ${n === 1 ? 'it' : 'them'} on again.`;
};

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
    tell(t, WERE_ALWAYS, were);
  }
  t.prepare("UPDATE vault_items SET choice_state = 'asked' WHERE choice_state = 'held'").run();
}

/** A talk that is private to one device has a card of its own, as no other device may know what comes from there. */
function tell(t: Tx, code: Code, items: readonly string[]): void {
  const byTalk = Map.groupBy(items, (item) => vaultTalk(t, item));
  for (const [threadId, its] of byTalk) {
    // Of what no device can see no card says anything. The list of the vault does, once a device sees it.
    const card =
      threadId === null
        ? null
        : putNotice(t, {
            ...{ code, text: textFor(code, its.length), actions: ['open', 'ack'] },
            opens: { place: 'vault_turn_on' },
            ...{ chips: its.flatMap((item) => chip(t, item) ?? []) },
            ...(threadId === '' ? {} : { threadId }),
          });
    // Only the absence of a home for the card needs a second record. Acknowledging a real card is final.
    if (card === null) {
      const keep = t.prepare('UPDATE vault_items SET choice_reminder = ? WHERE id = ?');
      for (const item of its) keep.run([code, item]);
    }
  }
}

/** Undo can change the audience of a reminder while the item is already at Ask.
 * Move only a reminder that is still open. Acknowledging one remains final. */
export function tellRenewed(t: Tx, item: string, leftAlways: boolean): void {
  const open = openCards(t).find((c) => itemsOn(c).includes(item));
  if (open === undefined) {
    if (leftAlways) tell(t, RENEWED, [item]);
    return;
  }
  const talk = vaultTalk(t, item);
  const thread = talk === '' ? noticeThread(t) : talk;
  const now = chip(t, item);
  if (open.threadId === thread && now !== null) {
    const chips = (open.body.chips ?? []).map((c) => (c.item === item ? now : c));
    updateReminder(t, open, chips, null);
    return;
  }
  chosenSince(t, item, null);
  tell(t, open.body.code as Code, [item]);
}

/** All that left "Always" at once for one reason is on one card. What an open card lists stays on that one. */
export function tellEnded(t: Tx, why: Code, items: readonly string[]): void {
  const listed = new Set(openCards(t).flatMap(itemsOn));
  for (const item of items) if (listed.has(item)) tellRenewed(t, item, true);
  tell(
    t,
    why,
    items.filter((item) => !listed.has(item)),
  );
}

interface Reminder {
  id: string;
  threadId: string;
  body: NoticeCard;
}

const openCards = (r: Reader): Reminder[] =>
  r
    .prepare(
      `SELECT id, thread_id, body FROM cards
       WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') IN (?, ?, ?) ORDER BY rowid`,
    )
    .all([...CODES])
    .map((c) => ({
      ...{ id: String(c['id']), threadId: String(c['thread_id']) },
      body: JSON.parse(String(c['body'])) as NoticeCard,
    }));
const itemsOn = ({ body }: { body: NoticeCard }): string[] => (body.chips ?? []).map((c) => c.item);

/** Earlier versions left open notices in the talk of an undone value. After migrations the surviving
 * source is known. Update each card once, so no intermediate event repeats another misplaced chip. */
export function reconcileReminders(t: Tx): void {
  const shared = t.prepare('SELECT 1 FROM threads WHERE id = ? AND private_to IS NULL');
  for (const card of openCards(t)) {
    // A newer shared talk is no reason to move an existing shared card.
    const audience = shared.get([card.threadId]) === undefined ? card.threadId : '';
    const keep: VaultChip[] = [];
    const move: string[] = [];
    for (const item of itemsOn(card)) {
      const talk = vaultTalk(t, item);
      if (talk !== audience) move.push(item);
      else {
        const current = chip(t, item);
        if (current !== null) keep.push(current);
      }
    }
    updateReminder(t, card, keep, null);
    tell(t, card.body.code as Code, move);
  }
}

function updateReminder(t: Tx, card: Reminder, chips: VaultChip[], by: string | null): void {
  const body = { ...card.body, chips };
  if (chips.length === 0) t.updateCard(card.id, { body, state: 'resolved', resolvedBy: by });
  else if (chips.length !== card.body.chips?.length)
    t.updateCard(card.id, { body: { ...body, text: textFor(body.code as Code, chips.length) } });
  else {
    const stored = t.cleanJson(chips as unknown as Json, card.threadId);
    if (JSON.stringify(stored) !== JSON.stringify(card.body.chips)) t.updateCard(card.id, { body });
  }
}

/** What waits for the owner to turn it on again, and why. Whoever closed the card wants to be asked. */
export function wereAlways(
  r: Reader,
  shows: (threadId: string) => boolean,
  items: readonly VaultItem[],
): { all: string[]; renewed: string[]; deviceGone: string[] } {
  const visible = new Set(items.map((i) => i.id));
  const waiting = new Map<string, string>();
  for (const c of openCards(r)) {
    if (!shows(c.threadId)) continue;
    for (const item of itemsOn(c)) if (visible.has(item)) waiting.set(item, c.body.code);
  }
  for (const row of r
    .prepare(
      "SELECT id, choice_reminder FROM vault_items WHERE choice_reminder IS NOT NULL AND choice = 'ask' ORDER BY title, id",
    )
    .all()) {
    const id = String(row['id']);
    if (visible.has(id)) waiting.set(id, String(row['choice_reminder']));
  }
  const all = [...waiting.keys()];
  const since = (code: Code): string[] => all.filter((id) => waiting.get(id) === code);
  return { all, renewed: since(RENEWED), deviceGone: since(DEVICE_GONE) };
}

/** The owner has chosen for this item since the restore, so it is listed no more. With the last one the card is done. */
export function chosenSince(t: Tx, item: string, by: string | null): void {
  t.prepare('UPDATE vault_items SET choice_reminder = NULL WHERE id = ? AND choice_reminder IS NOT NULL').run(
    [item],
  );
  for (const c of openCards(t)) {
    if (!itemsOn(c).includes(item)) continue;
    updateReminder(
      t,
      c,
      (c.body.chips ?? []).filter((x) => x.item !== item),
      by,
    );
  }
}
