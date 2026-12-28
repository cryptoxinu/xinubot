import type { NoticeCard, VaultChip, VaultItem } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { forgetHost } from './asks.ts';
import { chip } from './chip.ts';
import { stopRekey } from './rekey.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The cards that list what is off "Always" without the owner's word: since a restore, and since a new value came. */
const WERE_ALWAYS = 'vault_were_always';
const RENEWED = 'vault_new_value';
type Code = typeof WERE_ALWAYS | typeof RENEWED;
const textFor = (code: Code, n: number): string => {
  const why =
    code === WERE_ALWAYS
      ? `${n === 1 ? 'This was' : 'These were'} on “Always” before the restore.`
      : `${n === 1 ? 'This was' : 'These were'} on “Always”, and there is a new value since.`;
  return `${why} Now your bots ask you each time. Your Face ID or Touch ID turns ${n === 1 ? 'it' : 'them'} on again.`;
};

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
    tell(t, WERE_ALWAYS, were);
  }
  t.prepare("UPDATE vault_items SET choice_state = 'asked' WHERE choice_state = 'held'").run();
}

/** A talk that is private to one device has a card of its own, as no other device may know what comes from there. */
function tell(t: Tx, code: Code, items: readonly string[], source?: string): void {
  // A new message is written after its items, so its private thread is not in vault_takes yet.
  const incoming =
    source && t.prepare('SELECT 1 FROM threads WHERE id = ? AND private_to IS NOT NULL').get([source])
      ? source
      : undefined;
  const talk = t.prepare(PRIVATE_TALK);
  const byTalk = Map.groupBy(items, (item) => incoming ?? (talk.get([item])?.['id'] as string | undefined));
  for (const [threadId, its] of byTalk) {
    const card = putNotice(t, {
      ...{ code, text: textFor(code, its.length), actions: ['open', 'ack'] },
      opens: { place: 'vault_turn_on' },
      ...{ chips: its.flatMap((item) => chip(t, item) ?? []) },
      ...(threadId === undefined ? {} : { threadId }),
    });
    // Only the absence of a home for the card needs a second record. Acknowledging a real card is final.
    if (card === null) {
      const keep = t.prepare('UPDATE vault_items SET choice_reminder = ? WHERE id = ?');
      for (const item of its) keep.run([code, item]);
    }
  }
}

/** An item left "Always" because its value is another one now. */
export function tellRenewed(t: Tx, item: string, source?: string): void {
  if (!openCards(t).some((c) => itemsOn(c).includes(item))) tell(t, RENEWED, [item], source);
}

const openCards = (r: Reader): { id: string; threadId: string; body: NoticeCard }[] =>
  r
    .prepare(
      `SELECT id, thread_id, body FROM cards
       WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') IN (?, ?) ORDER BY rowid`,
    )
    .all([WERE_ALWAYS, RENEWED])
    .map((c) => ({
      ...{ id: String(c['id']), threadId: String(c['thread_id']) },
      body: JSON.parse(String(c['body'])) as NoticeCard,
    }));
const itemsOn = ({ body }: { body: NoticeCard }): string[] => (body.chips ?? []).map((c) => c.item);

/** What waits for the owner to turn it on again, and which of it has a new value. Whoever closed the card wants to be asked. */
export function wereAlways(
  r: Reader,
  shows: (threadId: string) => boolean,
  items: readonly VaultItem[],
): { all: string[]; renewed: string[] } {
  const visible = new Set(items.map((i) => i.id));
  const waiting = new Map<string, string>();
  for (const c of openCards(r)) {
    if (!shows(c.threadId)) continue;
    for (const item of itemsOn(c)) if (visible.has(item)) waiting.set(item, c.body.code);
  }
  const talk = r.prepare(PRIVATE_TALK);
  for (const row of r
    .prepare(
      "SELECT id, choice_reminder FROM vault_items WHERE choice_reminder IS NOT NULL AND choice = 'ask' ORDER BY title, id",
    )
    .all()) {
    const id = String(row['id']);
    if (!visible.has(id)) continue;
    const thread = talk.get([id]);
    if (thread === undefined || shows(String(thread['id']))) waiting.set(id, String(row['choice_reminder']));
  }
  const all = [...waiting.keys()];
  return { all, renewed: all.filter((id) => waiting.get(id) === RENEWED) };
}

/** The owner has chosen for this item since the restore, so it is listed no more. With the last one the card is done. */
export function chosenSince(t: Tx, item: string, by: string): void {
  t.prepare('UPDATE vault_items SET choice_reminder = NULL WHERE id = ? AND choice_reminder IS NOT NULL').run(
    [item],
  );
  for (const c of openCards(t)) {
    if (!itemsOn(c).includes(item)) continue;
    const chips: VaultChip[] = (c.body.chips ?? []).filter((x) => x.item !== item);
    const body = { ...c.body, chips };
    if (chips.length === 0) t.updateCard(c.id, { body, state: 'resolved', resolvedBy: by });
    else t.updateCard(c.id, { body: { ...body, text: textFor(c.body.code as Code, chips.length) } });
  }
}
