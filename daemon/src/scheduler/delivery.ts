import type { Labels } from '@xinu/proto';
import { type Audience, audienceOfThreads, isSameAudience } from '../engine/automation-visibility.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { threadRecord } from '../gateway/records.ts';
import type { EngineContent, EventRow, OwnerStateRow, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { titleInShort } from '../vault/short.ts';
import { goesOnThere } from '../voices/reply-to.ts';
import type { Automation, AutomationId } from './automation.ts';
import { freeTalks, isTaken } from './beside.ts';
import { askIfWanted } from './goes-on.ts';
import type { StoredHolds } from './holds.ts';
import { labelsOfAll } from './occurrences.ts';
import type { Parts } from './parts.ts';
import { REMINDER } from './reminder-job.ts';
import { type Occurrence, type Stored, audienceOf, findAutomation, patchStored, readStored } from './rows.ts';

const LONGEST_TITLE = 60;
/** The cards of a run that are a result. Any other asks something, or says how the work went. */
export const RESULTS = ['text', 'file', 'table', 'trip', 'digest', 'view'];

/** Has the form of a device's id, and no device gets it: what nobody can say for whom it was is shown to nobody. */
export const NOBODY = 'dev_00000000000000000000000000';
/** Whether what is said in this talk reaches those that it is for, and no other device. */
function isFor(r: Reader, threadId: string, its: Audience): boolean {
  const there = audienceOfThreads(r, [threadId]);
  return its === 'nobody' ? typeof there === 'object' && there.device === NOBODY : isSameAudience(there, its);
}
/**
 * The thread of an automation: the one it has, unless the owner has put that away or others see it too, else a new one for
 * the same devices as the talk that asked. Reminders that were made in no chat share one. `isRun`: a run is to begin there,
 * and one whose question still stands has its talk for itself.
 */
export function threadFor(
  p: Parts,
  t: Tx,
  s: Stored,
  a: Pick<Automation, 'name' | 'job'>,
  { isRun = false }: { isRun?: boolean } = {},
): string {
  const now = findAutomation(t, s) ?? s;
  const [own, its] = [now.threadId, audienceOf(t, now)];
  const isMine = (id: string): boolean => isOpenThread(t, id) && isFor(t, id, its);
  if (own !== null && isMine(own)) {
    if (!isRun || !isTaken(t, own)) return own;
    const free = freeTalks(t, s).find(isMine);
    if (free !== undefined) {
      patchStored(t, s, { threadId: free });
      return free;
    }
  }
  const privateTo = its === 'space' ? null : its === 'nobody' ? NOBODY : its.device;
  const whose = privateTo === null ? '' : `/${privateTo}`;
  const shared = a.job?.runner === REMINDER ? `reminders_thread:${s.bot}/${s.space}${whose}` : null;
  const known = shared === null ? null : meta(t, shared);
  if (known !== null && isOpenThread(t, known) && isFor(t, known, its)) {
    patchStored(t, s, { threadId: known });
    return known;
  }
  const id = p.newId('thr');
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, ?, ?, ?, 1, ?, '[]', ?, ?)`,
  ).run([
    id,
    s.bot,
    s.space,
    shared === null ? t.clean(titleInShort(a.name, LONGEST_TITLE), null) : 'Reminders',
    ...[JSON.stringify(NONE), privateTo, p.clock.now()],
  ]);
  // The one that all reminders share is of no work, and no model runs there.
  if (shared === null) goesOnThere(t, id, now.originThread, p.clock.now());
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.created', threadId: id, payload: { thread } });
  patchStored(t, s, { threadId: id });
  if (shared !== null)
    t.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([
      ...[shared, id, p.clock.now()],
    ]);
  return id;
}
export const isOpenThread = (r: Reader, id: string): boolean =>
  r.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND archived_at IS NULL').get([id]) !== undefined;

function insertDelivery(p: Parts, t: Tx, key: string, occurrence: string, card: string): boolean {
  const now = p.clock.now();
  return (
    t
      .prepare(
        `INSERT OR IGNORE INTO deliveries (occurrence_id, card_id, dedupe_key, delivered_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run([occurrence, card, key, now, now]).changes === 1
  );
}

/** What code has to say: each card with its row, in one transaction, once however often this is called (rule 24). */
export function deliver(
  p: Parts,
  t: Tx,
  { s, a, all }: { s: Stored; a: Automation; all: readonly Occurrence[] },
  cards: readonly EngineContent[],
  more: { labels?: Labels; key?: string } = {},
): string[] {
  const [o] = all;
  if (o === undefined) return [];
  return cards.map((content, i) => {
    const key = more.key ?? `${o.id}:${i}`;
    const there = t.prepare('SELECT card_id FROM deliveries WHERE dedupe_key = ?').get([key]);
    if (there !== undefined) return String(there['card_id']);
    const id = p.newId('crd');
    insertDelivery(p, t, key, o.id, id);
    return t.putCard({
      ...{ id, threadId: threadFor(p, t, s, a), createdBy: 'engine' },
      labels: labelsOfAll(all, unionLabels(s.labels, more.labels ?? NONE)),
      ...content,
    });
  });
}
const resultsOf = (r: Reader, runId: string): { id: string; state: string }[] =>
  r
    .prepare(
      `SELECT c.id, c.state FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE r.root_id = ? AND c.kind IN (SELECT value FROM json_each(?)) ORDER BY c.id`,
    )
    .all([runId, JSON.stringify(RESULTS)])
    .map((c) => ({ id: String(c['id']), state: String(c['state']) }));
export const openResults = (r: Reader, runId: string): string[] =>
  resultsOf(r, runId)
    .filter((c) => c.state === 'open')
    .map((c) => c.id);
/** Whether a message of this run that was to go by itself waits for the owner. It is no result, and not nothing either. */
export const leftWaiting = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM drafts d JOIN runs r ON r.id = d.run_id
       WHERE r.root_id = ? AND d.state = 'open' AND d.context ->> '$.toGo.held' = 1`,
    )
    .get([runId]) !== undefined;
/** What a run has shown the owner, by the cards. */
export function deliveredBy(p: Parts, t: Tx, o: Occurrence, runId: string): string[] {
  const cards = resultsOf(t, runId);
  cards.forEach((c, i) => insertDelivery(p, t, `${o.id}:${i}`, o.id, c.id));
  return cards.map((c) => c.id);
}

/** After results went out: they count until the owner opens one, and towards the number that the owner gave it. */
export function count(
  t: Tx,
  h: StoredHolds,
  id: AutomationId,
  a: Automation,
  results: number,
): 'enough' | null {
  const s = readStored(t, id);
  const isTold = a.delivery.notify === 'push' || a.delivery.notify === 'inbox';
  const unread = isTold ? s.unread + 1 : s.unread;
  patchStored(t, id, { results: s.results + results, unread });
  if (isTold) askIfWanted(t, h, { ...s, unread }, a);
  return a.stopAfterResults !== undefined && s.results + results >= a.stopAfterResults ? 'enough' : null;
}

/**
 * The automations of which the owner has opened or answered something, by a card or by the read mark of a thread
 * (rule 27). A push that was shown is no such sign.
 */
export function openedIn(
  r: Reader,
  events: readonly EventRow[],
  states: readonly OwnerStateRow[] = [],
): { ids: AutomationId[]; cards: string[] } {
  const threads = states.filter((x) => x.key.startsWith('read:')).map((x) => x.key.slice('read:'.length));
  const cards = events.flatMap((e) => {
    if (e.type !== 'card.seen' && e.type !== 'card.updated') return [];
    const { card } = e.payload as { card: { id: string; resolvedBy?: string | null } };
    return e.type === 'card.seen' || typeof card.resolvedBy === 'string' ? [card.id] : [];
  });
  if (threads.length + cards.length === 0) return { ids: [], cards };
  const ids = r
    .prepare(
      `SELECT DISTINCT a.bot, a.slug FROM automations a WHERE a.unread_count > 0 AND (
         a.thread_id IN (SELECT value FROM json_each(?1)) OR EXISTS (
           SELECT 1 FROM cards c LEFT JOIN deliveries d ON d.card_id = c.id LEFT JOIN runs r ON r.id = c.run_id
             JOIN occurrences o ON o.id = ifnull(d.occurrence_id, r.occurrence_id)
           WHERE c.id IN (SELECT value FROM json_each(?2)) AND o.bot = a.bot AND o.automation = a.slug))`,
    )
    .all([JSON.stringify(threads), JSON.stringify(cards)])
    .map((x) => ({ bot: String(x['bot']), slug: String(x['slug']) }));
  return { ids, cards };
}
export function opened(p: Parts, t: Tx, found: { ids: AutomationId[]; cards: string[] }): void {
  t.prepare(
    'UPDATE deliveries SET seen_at = ? WHERE seen_at IS NULL AND card_id IN (SELECT value FROM json_each(?))',
  ).run([p.clock.now(), JSON.stringify(found.cards)]);
  for (const id of found.ids) {
    if (findAutomation(t, id) === null) continue;
    patchStored(t, id, { unread: 0 });
  }
}
