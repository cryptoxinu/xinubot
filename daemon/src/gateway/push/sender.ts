import { randomUUID } from 'node:crypto';
import type { CardRecord, DeviceRecord, JsonObject, PushBody, RunStateChanged } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import type { EventRow, OwnerStateRow, Row, SqlDriver, Tx } from '../../store/index.ts';
import { cardRecord } from '../../store/index.ts';
import { readMeta, writeMeta } from '../meta.ts';
import type { NotifyPort } from '../ports.ts';
import { Visibility } from '../private.ts';
import { type Apns, type ApnsAnswer, MAX_PAYLOAD } from './apns.ts';
import type { Gate } from './gate.ts';
import { seal } from './seal.ts';
import type { AttentionItem, PushLevel, PushMessage, PushOptions, PushSender } from './types.ts';
import { APP, GENERIC, cut, endOf, itemOfCard, messageOf } from './words.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** How long a push waits while the owner is in front of another device (contracts, section 11). */
export const HOLD_MS = 20_000;
/** How long the news is worth telling when the thing itself has no end. */
const WORTH_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 30 * WORTH_MS;
/** What is taken back is gathered for so long, as Apple allows few pushes without a sound. */
const GATHER_MS = 1000;
/** Without a push key: when it is looked for again. */
const NO_KEY_MS = 60_000;
const BACKOFF_MS = 5000;
const MOST_BACKOFF_MS = 10 * 60_000;
const AT_ONCE = 8;
const ENDED = new Set(['succeeded', 'failed', 'out_of_budget', 'outcome_unknown']);
const SYSTEM_LEVEL: Readonly<Record<PushLevel, string>> = {
  ...{ passive: 'passive', active: 'active', time_sensitive: 'time-sensitive' },
};

interface Address {
  deviceId: string;
  token: string;
  environment: string;
  topic: string;
  pushKey: string;
}
/** What `cardAgain` keeps of one delivery: `at` is null while it goes out. */
type Again = { from: number; to: { deviceId: string; at: number | null }[] };
/** The newest event that has been looked at. */
const SEEN = 'push_seen';
const againKey = (id: string): `push_again:${string}` => `push_again:${id}`;

/**
 * Tells the phones what happens (rule 38). What goes out is a row before it goes out, one for each device and subject,
 * so nothing is told twice and a start picks up what the last one left. A push is a hint: it changes no run and no
 * card, and the inbox is right without it.
 */
export class Sender implements PushSender, NotifyPort {
  readonly #h: () => Host;
  readonly #gate: Gate;
  readonly #apns: Apns;
  readonly #going = new Set<string>();
  readonly #atWork = new Set<Promise<unknown>>();
  /** For each device the notices to take away with the next push without a sound. */
  readonly #back = new Map<string, Set<string>>();
  #backTimer: { cancel(): void } | null = null;
  #timer: { cancel(): void } | null = null;
  #open = false;
  /** Whether Apple can be reached with the key we have; null: nothing was tried yet. */
  #trouble: string | null = null;

  constructor(o: { host: () => Host; gate: Gate; apns: Apns }) {
    this.#h = o.host;
    this.#gate = o.gate;
    this.#apns = o.apns;
  }

  /** A sentence for the health page when nothing can go out, or null. */
  get trouble(): string | null {
    return this.#trouble;
  }

  /** Goes on where the last start left off: what was committed after the last row it wrote is looked at now. */
  begin(): void {
    this.#open = true;
    const missed = this.#h().store.tx((t) => {
      const now = this.#h().clock.now();
      t.prepare("DELETE FROM pushes WHERE state <> 'waiting' AND created_at < ?").run([now - KEEP_MS]);
      t.prepare("DELETE FROM meta WHERE key LIKE 'push_again:%' AND created_at < ?").run([now - KEEP_MS]);
      const newest = Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
      const from = readMeta<number | null>(t, SEEN, null);
      if (from === null) writeMeta(t, SEEN, newest, now);
      return from === null
        ? []
        : t
            .prepare(
              `SELECT seq, type, thread_id, payload, at FROM events
               WHERE seq > ? AND at > ? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq`,
            )
            .all([from, now - WORTH_MS, JSON.stringify([...OF_INTEREST])]);
    });
    this.saw(
      missed.map((r) => ({
        ...{ seq: Number(r['seq']), type: String(r['type']), at: Number(r['at']) },
        payload: JSON.parse(String(r['payload'])) as JsonObject,
      })) as unknown as EventRow[],
    );
    this.#pump();
  }

  /** Lets go of Apple and waits for what was on its way. A row without its answer is told again after the next start. */
  async close(): Promise<void> {
    this.#open = false;
    this.#timer?.cancel();
    this.#backTimer?.cancel();
    this.#apns.close();
    await Promise.allSettled(this.#atWork);
  }

  #track<T>(work: Promise<T>): Promise<T> {
    this.#atWork.add(work);
    const done = (): void => void this.#atWork.delete(work);
    work.then(done, done);
    return work;
  }

  /** What a commit of anybody asks of this part. It runs after the commit. */
  saw(rows: readonly EventRow[]): void {
    const newest = rows.at(-1)?.seq;
    if (!this.#open || newest === undefined || !rows.some((e) => OF_INTEREST.has(e.type))) return;
    this.#h().store.tx((t) => {
      for (const e of rows) this.#event(t, e);
      writeMeta(t, SEEN, newest, this.#h().clock.now());
    });
    this.#pump();
  }

  /** A read mark on any device takes the notice of an answer away on all of them. */
  sawState(rows: readonly OwnerStateRow[]): void {
    const read = rows.flatMap(({ key }) => (key.startsWith('read:') ? [key.slice('read:'.length)] : []));
    if (!this.#open || read.length === 0) return;
    this.#h().store.tx((t) => {
      for (const thread of read) this.#end(t, "subject LIKE 'run:%' AND thread_id = ?", thread, 'read');
    });
  }

  #event(t: Tx, e: EventRow): void {
    const p = e.payload as JsonObject;
    if (e.type === 'card.created') {
      const card = p['card'] as unknown as CardRecord;
      if (card.state === 'open') this.#offer(t, itemOfCard(t, card), card);
    } else if (e.type === 'card.seen' || e.type === 'card.updated') {
      const card = p['card'] as unknown as CardRecord;
      if (e.type === 'card.seen') this.#end(t, 'subject = ?', `card:${card.id}`, 'seen');
      else if (card.state !== 'open') this.#end(t, 'subject = ?', `card:${card.id}`, card.state);
    } else if (e.type === 'run.state') this.#run(t, p as unknown as RunStateChanged);
    else if (e.type === 'device.enrolled') this.#device(t, p, 'enrolled');
    else if (e.type === 'device.changed' && p['change'] === 'revoked') this.#device(t, p, 'revoked');
  }

  #run(t: Tx, p: RunStateChanged): void {
    const { runId, state, needs } = p;
    const run = t
      .prepare('SELECT bot, space, source, parent_id, thread_id FROM runs WHERE id = ?')
      .get([runId]);
    if (run === undefined || run['parent_id'] !== null) return;
    if (needs === 'draft_review') {
      const card = t
        .prepare(
          "SELECT * FROM cards WHERE run_id = ? AND kind = 'draft' AND state = 'open' ORDER BY rowid DESC LIMIT 1",
        )
        .get([runId]);
      if (card !== undefined) this.#offer(t, itemOfCard(t, cardRecord(card)), cardRecord(card));
      return;
    }
    const isAsked = run['source'] === 'owner';
    // Of work nobody asked for just now, only a result speaks. One without anything to say is `nothing_to_do`.
    if (isAsked ? !ENDED.has(state) : run['source'] !== 'automation' || state !== 'succeeded') return;
    const [bot, space, threadId] = [String(run['bot']), String(run['space']), String(run['thread_id'])];
    const item = {
      id: runId,
      bot,
      space,
      kind: isAsked ? 'answer' : 'result',
      subject: `run:${runId}`,
      asked: isAsked,
    };
    this.#put(t, item, { threadId, noticeId: threadId, expiresAt: null, but: null });
  }

  #device(t: Tx, p: JsonObject, how: 'enrolled' | 'revoked'): void {
    const { id } = p['device'] as unknown as DeviceRecord;
    const item = { id, bot: null, space: null, kind: 'device', subject: `device:${id}:${how}`, asked: false };
    this.#put(t, item, { threadId: null, noticeId: `${id}:${how}`, expiresAt: null, but: id });
  }

  #offer(t: Tx, item: AttentionItem, card: CardRecord): void {
    this.#put(t, item, { threadId: card.threadId, noticeId: card.id, expiresAt: endOf(card), but: null });
  }

  /** One row for each phone that may know of it. One that is there already stays as it is. */
  #put(
    t: Tx,
    item: AttentionItem,
    o: { threadId: string | null; noticeId: string; expiresAt: number | null; but: string | null },
  ): void {
    const now = this.#h().clock.now();
    const said = this.#gate.ask(item);
    if (said.as === 'card') return;
    // Held without a time: it stays for the one who holds it to send. L19a gives a time.
    if (said.as === 'hold' && said.until === undefined) return;
    const level = said.as === 'send' ? said.level : 'active';
    const hold = this.#someoneIsThere(item.kind) ? HOLD_MS : 0;
    const due = Math.max(now + hold, said.as === 'hold' ? (said.until ?? now) : now);
    for (const deviceId of this.#phones(t)) {
      if (deviceId === o.but) continue;
      if (o.threadId !== null && !new Visibility(t, deviceId).thread(o.threadId)) continue;
      t.prepare(
        `INSERT INTO pushes (id, device_id, subject, notice_id, thread_id, level, state, due_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?) ON CONFLICT (device_id, subject) DO NOTHING`,
      ).run([
        ...[randomUUID(), deviceId, item.subject, o.noticeId, o.threadId, level],
        ...[due, o.expiresAt ?? due + WORTH_MS, now],
      ]);
    }
  }

  /** Whether the owner is in front of a device now where they see it. An approval waits only for one that can approve. */
  #someoneIsThere(kind: string): boolean {
    return this.#h()
      .port('presence')
      .active()
      .some((d) => kind !== 'approval' || d.canApprove);
  }

  #phones(r: Reader): string[] {
    return r
      .prepare(
        `SELECT DISTINCT d.id FROM devices d JOIN push_tokens p ON p.device_id = d.id AND p.kind = 'alert'
         WHERE d.kind = 'phone' AND d.state = 'enrolled' ORDER BY d.id`,
      )
      .all()
      .map((r) => String(r['id']));
  }

  /** What waits is never sent, and what is on a screen goes. */
  #end(t: Tx, where: string, key: string, reason: string): void {
    t.prepare(`UPDATE pushes SET state = 'ended', reason = ? WHERE state = 'waiting' AND ${where}`).run([
      reason,
      key,
    ]);
    const shown = t
      .prepare(`SELECT device_id, notice_id FROM pushes WHERE state = 'sent' AND ${where}`)
      .all([key]);
    t.prepare(`UPDATE pushes SET state = 'taken_back', reason = ? WHERE state = 'sent' AND ${where}`).run([
      reason,
      key,
    ]);
    for (const s of shown) this.#takeBack(String(s['device_id']), String(s['notice_id']));
  }

  #takeBack(deviceId: string, noticeId: string): void {
    // Its stream tells an open app the same, at once.
    if (this.#h().port('presence').connected(deviceId)) return;
    const ids = this.#back.get(deviceId) ?? new Set<string>();
    this.#back.set(deviceId, ids.add(noticeId));
    this.#backTimer ??= this.#h().clock.setTimer(GATHER_MS, () => {
      this.#backTimer = null;
      const all = [...this.#back];
      this.#back.clear();
      for (const [id, notices] of all)
        void this.#track(this.#quietly(id, [...notices])).catch((e: unknown) =>
          this.#h().log.error('push.take_back', e),
        );
    });
  }

  /** Once and without a retry: the app takes them away itself when it is opened. */
  async #quietly(deviceId: string, ids: string[]): Promise<void> {
    const to = this.#h().store.readTx((r) => addressOf(r, deviceId));
    if (to === null) return;
    const id = randomUUID();
    const badge = this.#h().store.inbox(deviceId).badge;
    const body: PushBody = { kind: 'withdraw', title: '', body: '', url: '', badge, ids: ids.slice(0, 40) };
    const payload = { aps: { 'content-available': 1 }, x: seal(to, id, body) } as unknown as JsonObject;
    const expiresAt = this.#h().clock.now() + WORTH_MS;
    await this.#apns.send({ ...to, id, type: 'background', expiresAt, payload });
  }

  /** Sends all that is due, some at a time, and wakes again for the next. */
  #pump(): void {
    if (!this.#open) return;
    const { store, clock } = this.#h();
    const now = clock.now();
    const rows = store.readTx((r) =>
      r.prepare("SELECT * FROM pushes WHERE state = 'waiting' ORDER BY due_at, rowid LIMIT 200").all(),
    );
    const free = rows.filter((r) => !this.#going.has(String(r['id'])));
    for (const row of free.filter((r) => Number(r['due_at']) <= now)) {
      if (this.#going.size >= AT_ONCE) break;
      const id = String(row['id']);
      this.#going.add(id);
      void this.#track(this.#deliver(row))
        .catch((e: unknown) => {
          this.#h().log.error('push.failed', e);
          this.#later(id, NO_KEY_MS, 'failed');
        })
        .finally(() => {
          this.#going.delete(id);
          this.#pump();
        });
    }
    this.#timer?.cancel();
    const next = free.find((r) => Number(r['due_at']) > now);
    this.#timer =
      next === undefined ? null : clock.setTimer(Number(next['due_at']) - now, () => this.#pump());
  }

  async #deliver(row: Row): Promise<void> {
    const { store, clock } = this.#h();
    const [id, deviceId, subject] = [String(row['id']), String(row['device_id']), String(row['subject'])];
    const found = store.readTx((r) => ({ to: addressOf(r, deviceId), m: this.#message(r, subject) }));
    const why =
      found.to === null
        ? 'no_address'
        : found.m === null
          ? 'gone'
          : Number(row['expires_at']) <= clock.now()
            ? 'expired'
            : subject.startsWith('run:') && this.#h().port('presence').connected(deviceId)
              ? 'live'
              : null;
    if (why !== null || found.to === null || found.m === null)
      return this.#settle(id, 'ended', why ?? 'gone');
    const answer = await this.#out(found.to, id, found.m, {
      ...{ level: row['level'] as PushLevel, expiresAt: Number(row['expires_at']) },
      replaces: String(row['notice_id']),
    });
    if (answer.was === 'taken') this.#settle(id, 'sent', null);
    else if (answer.was === 'gone' || answer.was === 'refused')
      this.#settle(id, 'refused', answer.was === 'gone' ? 'gone' : answer.reason);
    else {
      // Of one that broke off nobody knows whether it came. It has the same place on the screen, so it shows once.
      const wait = Math.min(MOST_BACKOFF_MS, BACKOFF_MS * 2 ** Math.min(Number(row['tries']), 10));
      const asked = answer.was === 'again' ? answer.after : undefined;
      this.#later(id, Math.max(asked ?? 0, wait), answer.was === 'again' ? answer.reason : 'broke_off');
    }
  }

  /** Whether the card was answered or seen while it went out is settled in the same transaction. */
  #settle(id: string, state: 'sent' | 'ended' | 'refused', reason: string | null): void {
    this.#h().store.tx((t) => {
      const now = this.#h().clock.now();
      const { changes } = t
        .prepare("UPDATE pushes SET state = ?, reason = ?, sent_at = ? WHERE id = ? AND state = 'waiting'")
        .run([state, reason, state === 'sent' ? now : null, id]);
      if (changes > 0 || state !== 'sent') return;
      const row = t.prepare('SELECT device_id, notice_id FROM pushes WHERE id = ?').get([id]);
      if (row === undefined) return;
      t.prepare("UPDATE pushes SET state = 'taken_back', sent_at = ? WHERE id = ?").run([now, id]);
      this.#takeBack(String(row['device_id']), String(row['notice_id']));
    });
  }

  #later(id: string, ms: number, reason: string): void {
    if (!this.#open) return;
    const due = this.#h().clock.now() + ms;
    this.#h().store.tx((t) => {
      // There is no next time after its end.
      t.prepare(
        `UPDATE pushes SET tries = tries + 1, due_at = ?1, reason = iif(?1 < expires_at, ?2, 'expired'),
           state = iif(?1 < expires_at, 'waiting', 'ended') WHERE id = ?3 AND state = 'waiting'`,
      ).run([due, reason, id]);
    });
  }

  #message(r: Reader, subject: string): PushMessage | null {
    return messageOf(r, subject, (bot) => {
      const known =
        this.#h()
          .optional('botList')
          ?.list(r as Tx) ?? [];
      return known.find((b) => b.slug === bot)?.name ?? APP;
    });
  }

  async #out(to: Address, id: string, m: PushMessage, o: PushOptions): Promise<ApnsAnswer> {
    const { store, log } = this.#h();
    const body: PushBody = { ...m, badge: store.inbox(to.deviceId).badge };
    const payload = payloadOf(to, id, body, o.level);
    let answer: ApnsAnswer;
    try {
      answer = await this.#apns.send({
        ...{ ...to, id, type: 'alert', expiresAt: o.expiresAt, payload },
        ...(o.replaces === undefined ? {} : { collapse: o.replaces }),
      });
    } catch (e) {
      this.#trouble = e instanceof XinuError ? e.message : 'the push key cannot be read';
      return { was: 'again', after: NO_KEY_MS, reason: 'no_key' };
    }
    if (answer.was === 'taken') this.#trouble = null;
    if (answer.was === 'again' && /Token/.test(answer.reason))
      this.#trouble = 'Apple does not accept the push key';
    // Nothing of the words, and not the address, which names the phone at Apple.
    log.info('push.sent', { id, deviceId: to.deviceId, was: answer.was });
    if (answer.was === 'gone') this.#forget(to, answer.since);
    return answer;
  }

  /** An address that Apple gave up. One that the phone registered since then is a new one and stays. */
  #forget(to: Address, since?: number): void {
    this.#h().store.tx((t) =>
      t
        .prepare('DELETE FROM push_tokens WHERE token = ? AND (? IS NULL OR created_at <= ?)')
        .run([to.token, since ?? null, since ?? null]),
    );
  }

  async send(deviceId: string, m: PushMessage, o: PushOptions): Promise<void> {
    const to = this.#h().store.readTx((r) => addressOf(r, deviceId));
    if (to === null) return;
    const { clock } = this.#h();
    const id = randomUUID();
    for (let tries = 0; o.expiresAt > clock.now() && this.#open; tries++) {
      const answer = await this.#out(to, id, m, o);
      if (answer.was !== 'again' && answer.was !== 'unknown') return;
      const wait = Math.min(MOST_BACKOFF_MS, BACKOFF_MS * 2 ** tries);
      const ms = Math.max(wait, answer.was === 'again' ? (answer.after ?? 0) : 0);
      await new Promise<void>((resolve) => clock.setTimer(ms, resolve));
    }
  }

  /**
   * CHANGES 35: under one delivery id it goes out once, whatever is asked again and when. What was on its way when the
   * daemon stopped counts as sent at the time it was begun.
   */
  cardAgain(cardId: string, deliveryId: string): Promise<{ deviceId: string; at: number }[]> {
    return this.#track(this.#allAgain(cardId, deliveryId));
  }

  async #allAgain(cardId: string, deliveryId: string): Promise<{ deviceId: string; at: number }[]> {
    const { store, clock } = this.#h();
    const key = againKey(deliveryId);
    const claim = store.tx((t) => {
      const there = readMeta<Again | null>(t, key, null);
      if (there !== null) return { list: there, isNew: false };
      const row = t.prepare("SELECT * FROM cards WHERE id = ? AND state = 'open'").get([cardId]);
      if (row === undefined) return { list: { from: clock.now(), to: [] }, isNew: false };
      const card = cardRecord(row);
      const able = new Set(
        this.#h()
          .port('devices')
          .list()
          .filter((d) => card.kind !== 'approval' || d.canApprove)
          .map((d) => d.id),
      );
      const to = this.#phones(t).filter((id) => able.has(id) && new Visibility(t, id).thread(card.threadId));
      const list: Again = { from: clock.now(), to: to.map((deviceId) => ({ deviceId, at: null })) };
      writeMeta(t, key, list, clock.now());
      return { list, isNew: true };
    });
    if (!claim.isNew)
      return claim.list.to.map((x) => ({ deviceId: x.deviceId, at: x.at ?? claim.list.from }));
    const out = await Promise.all(claim.list.to.map((x) => this.#again(cardId, x.deviceId)));
    const sent = out.filter((x) => x !== null);
    store.tx((t) => writeMeta(t, key, { from: claim.list.from, to: sent }, clock.now()));
    return sent;
  }

  async #again(cardId: string, deviceId: string): Promise<{ deviceId: string; at: number } | null> {
    const { store, clock } = this.#h();
    const found = store.readTx((r) => ({
      to: addressOf(r, deviceId),
      m: this.#message(r, `card:${cardId}`),
      card: r.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]),
    }));
    if (found.to === null || found.m === null || found.card === undefined) return null;
    const card = cardRecord(found.card);
    const id = randomUUID();
    const at = clock.now();
    const expiresAt = endOf(card) ?? at + WORTH_MS;
    const answer = await this.#out(found.to, id, found.m, {
      level: 'time_sensitive',
      expiresAt,
      replaces: cardId,
    });
    if (answer.was !== 'taken' && answer.was !== 'unknown') return null;
    // It has a row like any other, so that an answer takes it away again.
    store.tx((t) =>
      t
        .prepare(
          `INSERT INTO pushes (id, device_id, subject, notice_id, thread_id, level, state, due_at, expires_at, sent_at, created_at)
           VALUES (?, ?, ?, ?, ?, 'time_sensitive', 'sent', ?, ?, ?, ?)
           ON CONFLICT (device_id, subject) DO UPDATE SET state = 'sent', reason = NULL, sent_at = excluded.sent_at`,
        )
        .run([...[id, deviceId, `card:${cardId}`, cardId, card.threadId], ...[at, expiresAt, at, at]]),
    );
    return { deviceId, at };
  }
}

const OF_INTEREST: ReadonlySet<string> = new Set([
  ...['card.created', 'card.seen', 'card.updated', 'run.state', 'device.enrolled', 'device.changed'],
]);

/** The newest address of the app on this phone. */
function addressOf(r: Reader, deviceId: string): Address | null {
  const row = r
    .prepare(
      `SELECT p.* FROM push_tokens p JOIN devices d ON d.id = p.device_id AND d.state = 'enrolled'
       WHERE p.device_id = ? AND p.kind = 'alert' ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
    )
    .get([deviceId]);
  return row === undefined
    ? null
    : {
        ...{ deviceId, token: String(row['token']), environment: String(row['environment']) },
        ...{ topic: String(row['topic']), pushKey: String(row['push_key']) },
      };
}

/** In clear text a push says that something is there. All else is in the box, cut until the whole fits. */
export function payloadOf(to: Address, id: string, body: PushBody, level: PushLevel): JsonObject {
  const aps = {
    ...{ alert: { title: APP, body: GENERIC }, 'mutable-content': 1, sound: 'default' },
    'interruption-level': SYSTEM_LEVEL[level],
  };
  for (let most = body.body.length; ; most = Math.floor(most / 2)) {
    const payload = { aps, x: seal(to, id, { ...body, body: cut(body.body, Math.max(most, 1)) }) };
    if (Buffer.byteLength(JSON.stringify(payload)) <= MAX_PAYLOAD || most <= 1)
      return payload as unknown as JsonObject;
  }
}
