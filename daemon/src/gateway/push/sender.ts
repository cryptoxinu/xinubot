import { randomUUID } from 'node:crypto';
import type {
  CardRecord,
  DeviceRecord,
  HeldGone,
  JsonObject,
  PushBody,
  ReminderCard,
  RunStateChanged,
} from '@xinu/proto';
import { validateBotRecord, validateRoster } from '@xinu/proto/validators';
import { mayPush } from '../../connections/cards.ts';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import { isGuest } from '../../store/guests.ts';
import type { EventRow, OwnerStateRow, Row, SqlDriver, Tx } from '../../store/index.ts';
import { cardRecord } from '../../store/index.ts';
import { isWaitingDraft } from '../asked.ts';
import { type MetaKey, readMeta, writeMeta } from '../meta.ts';
import type { NotifyPort } from '../ports.ts';
import { Visibility } from '../private.ts';
import { DEAD_MS } from '../stream.ts';
import { type Apns, type ApnsAnswer, type ApnsRetry, MAX_PAYLOAD } from './apns.ts';
import { type Gate, levelOf } from './gate.ts';
import { Macs } from './macs.ts';
import { seal } from './seal.ts';
import type { AttentionItem, PushLevel, PushMessage, PushOptions, PushSender } from './types.ts';
import {
  APP,
  GENERIC,
  cut,
  endOf,
  itemOfCard,
  messageOf,
  noticeOf,
  noticeOfFiring,
  subjectsOf,
} from './words.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** How long a push waits while the owner is in front of another device (contracts, section 11). */
export const HOLD_MS = 20_000;
/** So long the reading of an order takes at most. */
const ORDER_MS = 6000;
const ABOUT = 'subject IN (SELECT value FROM json_each(?))';
/** How long the news is worth telling when the thing itself has no end. */
const WORTH_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 30 * WORTH_MS;
/** What is taken back is gathered for so long, as Apple allows few pushes without a sound. */
const GATHER_MS = 1000;
/** Over the line of a Mac it costs nothing, and the owner may look at the notice. */
const GATHER_LINE_MS = 100;
/** So many ids fit into one of them. */
const IDS_AT_ONCE = 40;
/** Without a push key, or when nothing can be written: when it is tried again. */
const NO_KEY_MS = 60_000;
/** A stream that is dead still counts for so long. An answer waits until that is known. */
const LIVE_MS = DEAD_MS + 5000;
const BACKOFF_MS = 5000;
const MOST_BACKOFF_MS = 10 * 60_000;
const AT_ONCE = 8;
/** What a Mac slept through for longer than this comes without a sound, unless it waits for the owner. */
const LATE_MS = 10 * 60_000;
/** A Mac whose app has not run for so long is told nothing any more, until it runs again. */
const HEARD_MS = 7 * WORTH_MS;
/** A device that has not said that it knows better is told again after this, and each time after twice as long. */
const AGAIN_MS = 15 * 60_000;
/** So long after a wrong reminder rang there, the right words take its place. */
const RANG_MS = 5000;
/**
 * A device that holds a reminder rings by itself, and it cannot say so while its app is closed. So long after, the daemon
 * pushes it all the same: without a sound where it stands on the screen, and with one where it was lost.
 */
const MAKE_UP_MS = 2 * 60_000;
/** Later than this they are of no use any more. */
const RANG_WORTH_MS = 60 * 60_000;
/** The subject of a firing that a device says by itself and that is wrong by now. */
const HELD = 'held:';
/** The subject of the wake for a phone that has to set, take away or tell of an alarm (R-641). */
const ALARMS = 'alarms';
/** The answer for a notice that a Mac did not confirm. */
const UNHEARD = 'unheard';
/** Nobody knows whether it arrived. */
const UNCLEAR = 'unclear';
const ADDRESS_CHANGED = 'address_changed';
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
/** A Mac is reached over the line that its app keeps open, and only while that is there. */
interface OnLine {
  deviceId: string;
  line: Macs;
}
/** What `cardAgain` keeps of one delivery: `at` is null while it goes out. */
type Again = { from: number; to: { deviceId: string; at: number | null }[] };
/** The newest event that has been looked at. */
const SEEN = 'push_seen';
/** When this Mac listened last. */
const heardKey = (deviceId: string): MetaKey => `notices_heard:${deviceId}`;
const againKey = (id: string): `push_again:${string}` => `push_again:${id}`;

/**
 * Tells the phones what happens (rule 38), and the Macs whose app runs. What goes out is a row before it goes out, one
 * for each device and subject, so nothing is told twice and a start picks up what the last one left. It is noted as
 * `sending` before Apple is asked. One that ends without a clear answer goes out once more under its own ids, so that it
 * takes its own place, and the device makes no sound for one that it shows: nobody may miss what waits for them (R-707).
 * After that it counts as sent. A Mac says of each that it has it, so there nothing is unclear. A push is a
 * hint: it changes no run and no card, and the inbox is right without it. So a failure here is logged
 * and reaches nobody else.
 */
export class Sender implements PushSender, NotifyPort {
  readonly #h: () => Host;
  readonly #gate: Gate;
  readonly #apns: Apns;
  /** Those that listen, for the route on which they do. */
  readonly macs: Macs;
  readonly #going = new Set<string>();
  readonly #atWork = new Set<Promise<unknown>>();
  /** For each device the notices to take away with the next push without a sound. */
  readonly #back = new Map<string, Set<string>>();
  /** The same of what a device set by itself: before which event each of them was right. */
  readonly #backHeld = new Map<string, Map<string, number>>();
  #backTimer: { cancel(): void } | null = null;
  #timer: { cancel(): void } | null = null;
  #open = false;
  /** When nothing can be written: nothing goes out before this time. */
  #restUntil = 0;
  /** Whether something was committed that this part could not look at yet. */
  #isBehind = false;
  #lookTimer: { cancel(): void } | null = null;
  /** Why there is no key to go out with, and what Apple minds in the key or the build of the app. */
  #noKey: string | null = null;
  #minds: string | null = null;
  /** The `trouble` that the screens were told of. */
  #told: string | null = null;

  constructor(o: { host: () => Host; gate: Gate; apns: Apns }) {
    this.#h = o.host;
    this.#gate = o.gate;
    this.#apns = o.apns;
    this.macs = new Macs({
      clock: o.host().clock,
      came: (deviceId) => this.#listens(deviceId),
      left: (deviceId) => this.#note((t) => this.#heard(t, deviceId)),
    });
  }

  /** A sentence for the health page when nothing can go out, or null. */
  get trouble(): string | null {
    return this.#noKey ?? this.#minds;
  }

  /** Goes on where the last start left off: what was committed after the last row it wrote is looked at now. */
  begin(): void {
    this.#open = true;
    this.#apns.open();
    this.#h().store.tx((t) => {
      const now = this.#h().clock.now();
      t.prepare("DELETE FROM pushes WHERE state <> 'waiting' AND created_at < ?").run([now - KEEP_MS]);
      // A Mac says that it has one, so one without that word goes out again and takes its own place there.
      t.prepare(
        `UPDATE pushes SET state = 'waiting', sent_at = NULL
         WHERE state = 'sending' AND device_id IN (SELECT id FROM devices WHERE kind = 'mac')`,
      ).run([]);
      // The last start ended before Apple had answered.
      t.prepare(
        `UPDATE pushes SET state = 'waiting', reason = 'unclear', sent_at = NULL WHERE state = 'sending'`,
      ).run([]);
      t.prepare("DELETE FROM meta WHERE key LIKE 'push_again:%' AND created_at < ?").run([now - KEEP_MS]);
      this.#catchUp(t);
      this.#outdated(t, null);
      this.#wake(t);
    });
    this.#pump();
    this.look();
  }

  /** Looks at all that was committed since the last time this part wrote down how far it is. */
  #catchUp(t: Tx): void {
    const now = this.#h().clock.now();
    const newest = Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
    const from = readMeta<number | null>(t, SEEN, null);
    if (from !== null) {
      const missed = t
        .prepare(
          `SELECT type, payload FROM events
           WHERE seq > ? AND at > ? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq`,
        )
        .all([from, now - WORTH_MS, JSON.stringify([...OF_INTEREST])]);
      for (const r of missed)
        this.#event(t, String(r['type']), JSON.parse(String(r['payload'])) as JsonObject);
    }
    writeMeta(t, SEEN, newest, now);
  }

  /** Whether there is a push key is known before the first notice needs it. It asks nobody but Xinu Host. */
  look(): void {
    this.#lookTimer?.cancel();
    this.#lookTimer = null;
    void this.#track(this.#look()).catch((e: unknown) => this.#h().log.error('push.look', e));
  }

  async #look(): Promise<void> {
    // Without a phone that wants notices nothing is missing.
    if (this.#h().store.readTx((r) => this.#phones(r)).length === 0) {
      this.#noKey = null;
      this.#tell();
    } else if (!(await this.#hasKey()) && this.#open)
      this.#lookTimer = this.#h().clock.setTimer(NO_KEY_MS, () => this.look());
  }

  async #hasKey(): Promise<boolean> {
    try {
      await this.#apns.ready();
      this.#noKey = null;
    } catch (e) {
      this.#noKey = e instanceof XinuError ? e.message : 'the push key cannot be read';
    }
    this.#tell();
    return this.#noKey === null;
  }

  /** A page that is open reads the health again when what is in the way of a notice comes, changes or goes. */
  #tell(): void {
    const { trouble } = this;
    if (!this.#open || trouble === this.#told) return;
    this.#told = trouble;
    const how = trouble === null ? { state: 'ok' } : { state: 'degraded', detail: trouble };
    this.#note((t) => t.append({ type: 'health.changed', payload: { component: 'push.key', ...how } }));
  }

  /** Lets go of Apple and waits for what was on its way. */
  async close(): Promise<void> {
    this.#open = false;
    this.#timer?.cancel();
    this.#backTimer?.cancel();
    this.#lookTimer?.cancel();
    this.#apns.close();
    this.macs.close();
    await Promise.allSettled(this.#atWork);
  }

  #track<T>(work: Promise<T>): Promise<T> {
    this.#atWork.add(work);
    const done = (): void => void this.#atWork.delete(work);
    work.then(done, done);
    return work;
  }

  /** What a commit of anybody asks of this part. It runs after the commit. What cannot be written now is made up for. */
  saw(rows: readonly EventRow[]): void {
    const newest = rows.at(-1)?.seq;
    if (this.#open && rows.some((e) => e.type === 'inbox.changed')) this.#count();
    if (!this.#open || newest === undefined || !rows.some((e) => OF_INTEREST.has(e.type))) return;
    try {
      this.#h().store.tx((t) => {
        if (this.#isBehind) return this.#catchUp(t);
        for (const e of rows) this.#event(t, e.type, e.payload as JsonObject);
        writeMeta(t, SEEN, newest, this.#h().clock.now());
      });
      this.#isBehind = false;
    } catch (e) {
      this.#isBehind = true;
      this.#rest(e);
    }
    this.#pump();
  }

  #heard(t: Tx, deviceId: string): void {
    const now = this.#h().clock.now();
    writeMeta(t, heardKey(deviceId), now, now);
  }

  /** The number on the icon of each Mac that listens. */
  #count(of?: string[]): void {
    try {
      this.macs.badges((deviceId) => this.#h().store.inbox(deviceId).badge, of);
    } catch (e) {
      this.#h().log.error('push.badge', e);
    }
  }

  /**
   * The app of this Mac runs again. What ended while nobody could tell it goes away first, then comes what waited for it.
   * Whatever goes wrong here ends the line, and the app opens another.
   */
  #listens(deviceId: string): void {
    if (!this.#open) return;
    const ended = this.#h().store.tx((t) => {
      this.#heard(t, deviceId);
      t.prepare(
        `UPDATE pushes SET due_at = ? WHERE device_id = ? AND state = 'waiting' AND subject GLOB '${HELD}*'`,
      ).run([this.#h().clock.now(), deviceId]);
      return t
        .prepare(
          `SELECT notice_id FROM pushes o WHERE device_id = ? AND state = 'taken_back' AND NOT EXISTS (
             SELECT 1 FROM pushes n WHERE n.device_id = o.device_id AND n.notice_id = o.notice_id AND n.state = 'sent')
           GROUP BY notice_id ORDER BY max(rowid) DESC LIMIT 200`,
        )
        .all([deviceId])
        .map((r) => String(r['notice_id']));
    });
    this.macs.gone(deviceId, ended);
    this.#count([deviceId]);
    this.#pump();
  }

  /** Nothing can be written now. Then nothing goes out either, as nobody would know later that it did. */
  #rest(e: unknown): void {
    this.#h().log.error('push.store', e);
    this.#restUntil = this.#h().clock.now() + NO_KEY_MS;
  }

  /** A read mark on any device takes the notices of the answers that it covers away on all of them. */
  sawState(rows: readonly OwnerStateRow[]): void {
    const read = rows.filter(({ key }) => key.startsWith('read:'));
    if (!this.#open || read.length === 0) return;
    this.#h().store.tx((t) => {
      for (const { key, value } of read) {
        const thread = key.slice('read:'.length);
        const mark = (value as { seq?: number } | null)?.seq ?? 0;
        const told = t
          .prepare(
            `SELECT DISTINCT subject FROM pushes
             WHERE thread_id = ? AND subject LIKE 'run:%' AND state IN ('waiting', 'sending', 'sent')`,
          )
          .all([thread])
          .map((r) => String(r['subject']))
          .filter((subject) => !isAfter(t, subject.slice('run:'.length), thread, mark));
        this.#end(t, 'subject IN (SELECT value FROM json_each(?))', JSON.stringify(told), 'read');
      }
    });
  }

  #event(t: Tx, type: string, p: JsonObject): void {
    if (type === 'card.created') {
      const card = p['card'] as unknown as CardRecord;
      if (card.state === 'open') this.#offer(t, itemOfCard(t, card), card);
    } else if (type === 'card.seen' || type === 'card.updated') {
      const card = p['card'] as unknown as CardRecord;
      const all = JSON.stringify(subjectsOf([card.id]));
      if (type === 'card.seen') this.#end(t, ABOUT, all, 'seen');
      else if (card.state !== 'open') this.#end(t, ABOUT, all, card.state);
      else if (card.kind === 'call') this.#call(t, card);
      if (type === 'card.seen' || card.state !== 'open') this.#endOwn(t, card);
      // A Mac can supply the first choices long after the run started waiting.
      else if (
        card.kind === 'files' &&
        card.body.waits === true &&
        card.body.candidates.length > 0 &&
        !t.prepare('SELECT 1 FROM pushes WHERE subject = ? LIMIT 1').get([`card:${card.id}`])
      )
        this.#offer(t, itemOfCard(t, card), card);
      // Whoever it is for has asked who writes only after it was written, and no run waits for it.
      else if (card.kind === 'draft' && isWaitingDraft(t, card.id, true))
        this.#offer(t, itemOfCard(t, card), card);
    } else if (type === 'computer.changed') this.#end(t, 'notice_id = ?', p['id'] as string, 'answered');
    else if (type === 'run.state') this.#run(t, p as unknown as RunStateChanged);
    else if (type === 'device.enrolled') this.#device(t, p, 'enrolled');
    else if (type === 'device.changed' && p['change'] === 'revoked') this.#device(t, p, 'revoked');
    else if (type === 'automation.changed') {
      this.#outdated(t, { bot: p['bot'] as string, slug: p['slug'] as string });
      this.#wake(t);
    } else if (type === 'purge.applied') {
      this.#forgotten(t, p['refs'] as string[]);
      this.#reworded(t, p['seqs'] as number[]);
    }
  }

  /**
   * A reminder was changed, moved, done or removed, and a device whose app is closed would still ring for it as it was. Each
   * such firing has a row until the device says that it knows (R-612). Null: looks at all, at a start.
   */
  #outdated(t: Tx, of: { bot: string; slug: string } | null): void {
    const held = this.#h().optional('heldFirings');
    if (held === null) return;
    const now = this.#h().clock.now();
    for (const deviceId of [...this.#phones(t), ...this.#listening(t)]) {
      // An open app hears of the change itself and reads its list again, unless its stream is dead.
      const isOpen = !this.macs.isOpen(deviceId) && this.#h().port('presence').connected(deviceId);
      for (const { firingId, dueAt } of held.outdated(t, deviceId, of))
        t.prepare(
          `INSERT INTO pushes (id, device_id, subject, notice_id, level, state, due_at, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'passive', 'waiting', ?, ?, ?)
           ON CONFLICT (device_id, subject) DO UPDATE SET state = 'waiting', reason = NULL, tries = 0, sent_at = NULL,
             due_at = excluded.due_at, expires_at = excluded.expires_at WHERE state <> 'sending'`,
        ).run([
          ...[randomUUID(), deviceId, `${HELD}${firingId}`, noticeOfFiring(firingId)],
          ...[isOpen ? Math.min(now + LIVE_MS, dueAt + RANG_MS) : now, dueAt + RANG_WORTH_MS, now],
        ]);
    }
  }

  /**
   * A phone whose app is closed is woken without a sound while something about its alarms waits for it: only its app can set one
   * or take one away, and only it knows what stands there. Until it has said so the usual reminder comes.
   */
  #wake(t: Tx): void {
    const alarms = this.#h().optional('alarms');
    if (alarms === null) return;
    const now = this.#h().clock.now();
    for (const deviceId of this.#phones(t)) {
      const waits = alarms.waits(t, deviceId);
      if (waits === null) continue;
      // An open app hears of the change itself, unless its stream is dead.
      const due = this.#h().port('presence').connected(deviceId) ? now + LIVE_MS : now;
      t.prepare(
        `INSERT INTO pushes (id, device_id, subject, notice_id, level, state, due_at, expires_at, created_at)
         VALUES (?1, ?2, '${ALARMS}', '${ALARMS}', 'passive', 'waiting', ?3, ?4, ?5)
         ON CONFLICT (device_id, subject) DO UPDATE SET state = 'waiting', reason = NULL, tries = 0, sent_at = NULL,
           due_at = ?3, expires_at = ?4, created_at = ?5 WHERE state <> 'waiting' OR created_at < ?6`,
      ).run([randomUUID(), deviceId, due, waits.until, now, waits.since]);
    }
  }

  /** A device that holds a reminder rang by itself, and nothing went out to it. What it shows is over all the same. */
  #endOwn(t: Tx, card: CardRecord): void {
    if (card.kind !== 'reminder') return;
    for (const deviceId of [...this.#phones(t), ...this.#listening(t)]) {
      if (deviceId === card.resolvedBy || !new Visibility(t, deviceId).thread(card.threadId)) continue;
      const row = t
        .prepare("SELECT 1 AS n FROM pushes WHERE device_id = ? AND subject = ? AND state <> 'ended'")
        .get([deviceId, `card:${card.id}`]);
      if (row === undefined) this.#takeBack(deviceId, noticeOf(card), false);
    }
  }

  /** What the owner had forgotten stands on no lock screen: the card, or the answer of the run it was said in. */
  #forgotten(t: Tx, refs: string[]): void {
    const runs = t
      .prepare(
        'SELECT DISTINCT run_id FROM messages WHERE run_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))',
      )
      .all([JSON.stringify(refs)])
      .map((r) => `run:${String(r['run_id'])}`);
    const subjects = [...runs, ...subjectsOf(refs), ...refs.map((id) => `run:${id}`)];
    this.#end(t, ABOUT, JSON.stringify(subjects), 'forgotten');
  }

  /**
   * Words went out of a card or an answer that itself stays, as those of a password that is in the vault now (R-545). What
   * is on a screen has them still, so it goes. What waits is read anew when it goes out, unless it was read just now.
   */
  #reworded(t: Tx, seqs: number[]): void {
    const about = t
      .prepare(
        `SELECT DISTINCT iif(card IS NULL, 'run:' || m.run_id, 'card:' || card) AS subject
         FROM (SELECT json_extract(payload, '$.card.id') AS card,
             ifnull(json_extract(payload, '$.message.id'), json_extract(payload, '$.messageId')) AS message
           FROM events WHERE seq IN (SELECT value FROM json_each(?)))
         LEFT JOIN messages m ON m.id = message AND m.role = 'bot'
         WHERE card IS NOT NULL OR m.run_id IS NOT NULL`,
      )
      .all([JSON.stringify(seqs)])
      .flatMap((r) => {
        const subject = String(r['subject']);
        return subject.startsWith('card:') ? subjectsOf([subject.slice('card:'.length)]) : [subject];
      });
    const where = `subject IN (SELECT value FROM json_each(?1, '$.about'))
      AND (state <> 'waiting' OR id IN (SELECT value FROM json_each(?1, '$.going')))`;
    this.#end(t, where, JSON.stringify({ about, going: [...this.#going] }), 'reworded');
  }

  /** Each step of a call that waits for the owner is told once, and is over as soon as the call goes on. */
  #call(t: Tx, card: CardRecord): void {
    const item = itemOfCard(t, card);
    const past = subjectsOf([card.id]).filter((subject) => subject !== item.subject);
    this.#end(t, ABOUT, JSON.stringify(past), 'answered');
    this.#offer(t, item, card);
  }

  #run(t: Tx, p: RunStateChanged): void {
    const { runId, state, needs } = p;
    const run = runRow(t, runId);
    const heard = run === undefined ? null : heardAs(t, run);
    if (run === undefined || heard === null) return;
    if (needs === 'draft_review') {
      const card = t
        .prepare(
          "SELECT * FROM cards WHERE run_id = ? AND kind = 'draft' AND state = 'open' ORDER BY rowid DESC LIMIT 1",
        )
        .get([runId]);
      if (card !== undefined) this.#offer(t, itemOfCard(t, cardRecord(card)), cardRecord(card));
      return;
    }
    const isAsked = heard === 'answer';
    // Of work nobody asked for just now, only a result speaks. One without anything to say is `nothing_to_do`.
    if (isAsked ? !ENDED.has(state) : state !== 'succeeded') return;
    const [bot, space, threadId] = [String(run['bot']), String(run['space']), talkOf(t, run)];
    const item = {
      id: runId,
      bot,
      space,
      kind: heard,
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
    if (card.kind === 'files' && !card.body.candidates.length) return;
    // A connection that is lost again and again rings once a day.
    if (card.kind === 'sign_in' && card.body.name !== undefined && !mayPush(t, this.#h().clock, card.id))
      return;
    const now = this.#h().clock.now();
    const held = card.kind === 'reminder' ? this.#h().optional('heldFirings') : null;
    const alarms = card.kind === 'reminder' ? this.#h().optional('alarms') : null;
    this.#put(t, item, {
      ...{ threadId: card.threadId, noticeId: noticeOf(card), expiresAt: endOf(card) },
      but:
        card.kind === 'reminder'
          ? readMeta<string | null>(t, `place_rang:${card.body.firingId}`, null)
          : null,
      // A device that holds this reminder rings by itself, and so does a phone with its alarm, so that it rings once.
      ...(card.kind === 'reminder'
        ? {
            notBefore: (deviceId) =>
              held?.speaks(deviceId, card.body) === true || alarms?.speaker(t, card.body) === deviceId
                ? card.body.dueAt + MAKE_UP_MS
                : 0,
          }
        : {}),
      // The words of the owner may order it whole, and then it goes by itself in this moment.
      ...(card.kind === 'call' ? { notBefore: () => now + ORDER_MS } : {}),
    });
  }

  /** The app of this device says that these stand there. */
  rang(t: Tx, deviceId: string, firingIds: readonly string[]): void {
    t.prepare(
      `UPDATE pushes SET state = 'ended', reason = 'rang' WHERE device_id = ? AND state = 'waiting'
       AND subject GLOB 'card:*' AND notice_id IN (SELECT value FROM json_each(?))`,
    ).run([deviceId, JSON.stringify(firingIds.map(noticeOfFiring))]);
  }

  askBack({ computer, gen, space, bot }: Parameters<NotifyPort['askBack']>[0]): void {
    const subject = `computer:${computer}:${gen}`;
    const item = { id: computer, bot, space, kind: 'hand_back', subject, asked: true };
    this.#h().store.tx((t) =>
      this.#put(t, item, { threadId: null, noticeId: computer, expiresAt: null, but: null }),
    );
    this.#pump();
  }

  /** One row for each phone and each Mac that may know of it. One that is there already stays as it is. */
  #put(
    t: Tx,
    item: AttentionItem,
    o: {
      threadId: string | null;
      noticeId: string;
      expiresAt: number | null;
      but: string | null;
      notBefore?: (deviceId: string) => number;
    },
  ): void {
    const now = this.#h().clock.now();
    const said = this.#gate.ask(item);
    if (said.as === 'card') return;
    // Held without a time: it stays for the one who holds it to send. L19a gives a time.
    if (said.as === 'hold' && said.until === undefined) return;
    const level = said.as === 'send' ? said.level : (levelOf(item) ?? 'active');
    const hold = this.#someoneIsThere(item.kind) ? HOLD_MS : 0;
    const due = Math.max(now + hold, said.as === 'hold' ? (said.until ?? now) : now);
    for (const deviceId of [...this.#phones(t), ...this.#listening(t)]) {
      if (deviceId === o.but) continue;
      if (o.threadId !== null && !new Visibility(t, deviceId).thread(o.threadId)) continue;
      const at = Math.max(due, o.notBefore?.(deviceId) ?? 0);
      t.prepare(
        `INSERT INTO pushes (id, device_id, subject, notice_id, thread_id, level, state, due_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?) ON CONFLICT (device_id, subject) DO NOTHING`,
      ).run([
        ...[randomUUID(), deviceId, item.subject, o.noticeId, o.threadId, level],
        ...[at, o.expiresAt ?? at + WORTH_MS, now],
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

  /** The Macs whose app ran in the last days. What comes while one sleeps waits for it. */
  #listening(r: Reader): string[] {
    const since = this.#h().clock.now() - HEARD_MS;
    return r
      .prepare("SELECT id FROM devices WHERE kind = 'mac' AND state = 'enrolled' ORDER BY id")
      .all()
      .map((row) => String(row['id']))
      .filter((id) => this.macs.isOpen(id) || (readMeta<number | null>(r, heardKey(id), null) ?? 0) > since);
  }

  /** What waits is never sent, and what is on a screen goes. One that is going out now is taken back after it went. */
  #end(t: Tx, where: string, key: string, reason: string): void {
    const rows = t
      .prepare(
        `SELECT id, device_id, notice_id, state, reason FROM pushes
         WHERE state IN ('waiting', 'sending', 'sent') AND ${where}`,
      )
      .all([key]);
    for (const row of rows) {
      const id = String(row['id']);
      // One that waits for its second try may have arrived with the first.
      const isShown =
        row['state'] === 'sent' ||
        (row['state'] === 'waiting' && row['reason'] === UNCLEAR) ||
        (row['state'] === 'sending' && !this.#going.has(id));
      t.prepare('UPDATE pushes SET state = ?, reason = ? WHERE id = ?').run([
        ...[isShown ? 'taken_back' : 'ended', reason, id],
      ]);
      const [deviceId, noticeId] = [String(row['device_id']), String(row['notice_id'])];
      // Words that have to go may still be there when nobody knows that the newer one arrived.
      const isSure = hasToGo(reason);
      if (isShown && !isReplaced(t, id, !isSure)) this.#takeBack(deviceId, noticeId, isSure);
    }
  }

  /**
   * `isSure`: also from an app that seems to be open. Else its stream tells it the same, at once. Of words that went out
   * of a card or an answer the stream names the events, and not the notice. A Mac hears of every one: its line tells it
   * while the app is locked too, when there is no stream.
   */
  #takeBack(deviceId: string, noticeId: string, isSure: boolean): void {
    if (!isSure && !this.macs.isOpen(deviceId) && this.#h().port('presence').connected(deviceId)) return;
    const ids = this.#back.get(deviceId) ?? new Set<string>();
    this.#back.set(deviceId, ids.add(noticeId));
    const { clock } = this.#h();
    if (this.macs.isOpen(deviceId)) clock.setTimer(GATHER_LINE_MS, () => this.#sendBack(deviceId));
    else this.#backTimer ??= clock.setTimer(GATHER_MS, () => this.#sendBack());
  }

  /** One under whose id another goes out right now waits: when that one arrives there is nothing to take away. */
  #sendBack(to?: string): void {
    if (to === undefined) this.#backTimer = null;
    if (!this.#open) return;
    const all = [...new Set([...this.#back.keys(), ...this.#backHeld.keys()])]
      .filter((deviceId) => to === undefined || deviceId === to)
      .map((deviceId) => ({
        deviceId,
        notices: this.#back.get(deviceId) ?? new Set<string>(),
        held: [...(this.#backHeld.get(deviceId) ?? [])],
      }));
    for (const { deviceId } of all) {
      this.#back.delete(deviceId);
      this.#backHeld.delete(deviceId);
    }
    for (const { deviceId, notices, held } of all) {
      const going = new Set(
        this.#h()
          .store.readTx((r) =>
            r
              .prepare("SELECT notice_id FROM pushes WHERE device_id = ? AND state = 'sending'")
              .all([deviceId]),
          )
          .map((r) => String(r['notice_id'])),
      );
      for (const id of notices) if (going.has(id)) this.#takeBack(deviceId, id, true);
      const now: [id: string, before: number | null][] = [
        ...[...notices].filter((id) => !going.has(id)).map((id): [string, null] => [id, null]),
        ...held,
      ];
      for (let i = 0; i < now.length; i += IDS_AT_ONCE) {
        const some = now.slice(i, i + IDS_AT_ONCE);
        const ids = some.flatMap(([id, before]) => (before === null ? [id] : []));
        void this.#track(this.#quietly(deviceId, ids, groupsOf(some))).catch((e: unknown) =>
          this.#h().log.error('push.take_back', e),
        );
      }
    }
  }

  /** Once and without a retry: the app takes them away itself when it is opened. */
  async #quietly(deviceId: string, ids: string[], held: HeldGone[]): Promise<void> {
    if (this.macs.isOpen(deviceId)) return this.macs.gone(deviceId, ids);
    const to = this.#h().store.readTx((r) => addressOf(r, deviceId));
    if (to === null) return;
    const id = randomUUID();
    const badge = this.#h().store.inbox(deviceId).badge;
    const body: PushBody = {
      kind: 'withdraw',
      title: '',
      body: '',
      url: '',
      badge,
      ids,
      ...(held.length === 0 ? {} : { held }),
    };
    const payload = { aps: { 'content-available': 1 }, x: seal(to, id, body) } as unknown as JsonObject;
    const expiresAt = this.#h().clock.now() + WORTH_MS;
    await this.#apns.send({ ...to, id, type: 'background', expiresAt, payload });
  }

  /** Sends all that is due, some at a time, and wakes again for the next. It throws nothing at a timer. */
  #pump(): void {
    if (!this.#open) return;
    const { clock } = this.#h();
    this.#timer?.cancel();
    this.#timer = null;
    try {
      if (this.#restUntil <= clock.now()) this.#sendDue();
    } catch (e) {
      this.#rest(e);
    }
    const rest = this.#restUntil - clock.now();
    if (rest > 0) this.#timer = clock.setTimer(rest, () => this.#pump());
  }

  #sendDue(): void {
    const { store, clock } = this.#h();
    const now = clock.now();
    if (this.#isBehind) {
      store.tx((t) => this.#catchUp(t));
      this.#isBehind = false;
    }
    // What is for a Mac that does not listen waits until it does, and holds nothing up.
    const rows = store.readTx((r) =>
      r
        .prepare(
          `SELECT * FROM pushes WHERE state = 'waiting' AND device_id NOT IN (
             SELECT id FROM devices WHERE kind = 'mac' AND id NOT IN (SELECT value FROM json_each(?)))
           ORDER BY due_at, rowid LIMIT 200`,
        )
        .all([JSON.stringify(this.macs.here)]),
    );
    const free = rows.filter((r) => !this.#going.has(String(r['id'])));
    for (const row of free.filter((r) => Number(r['due_at']) <= now)) {
      // A Mac that sleeps with an open line lets its notices wait for some seconds, and those of a phone go on.
      if (this.#going.size - this.macs.unheard >= AT_ONCE) break;
      const id = String(row['id']);
      this.#going.add(id);
      void this.#track(this.#deliver(row))
        .catch((e: unknown) => {
          this.#h().log.error('push.failed', e);
          this.#later(id, NO_KEY_MS, 'failed', false);
        })
        .catch((e: unknown) => this.#rest(e))
        .finally(() => {
          this.#going.delete(id);
          this.#pump();
        });
    }
    const next = free.find((r) => Number(r['due_at']) > now);
    if (next !== undefined) this.#timer = clock.setTimer(Number(next['due_at']) - now, () => this.#pump());
  }

  async #deliver(row: Row): Promise<void> {
    const { store, clock } = this.#h();
    const [id, deviceId, subject] = [String(row['id']), String(row['device_id']), String(row['subject'])];
    if (subject.startsWith(HELD)) return this.#correct(row, subject.slice(HELD.length));
    if (subject === ALARMS) return this.#wakes(row);
    const { to, m } = store.readTx((r) => ({
      to: this.#to(r, deviceId),
      m: this.#message(r, subject, deviceId),
    }));
    const expiresAt = Number(row['expires_at']);
    const onLine = to !== null && 'line' in to;
    // A Mac can have its window open on a desk where nobody sits. There the app itself knows whether it is read.
    const isLive = !onLine && subject.startsWith('run:') && this.#h().port('presence').connected(deviceId);
    const why =
      to === null
        ? 'no_address'
        : m === null
          ? 'gone'
          : expiresAt <= clock.now()
            ? 'expired'
            : isLive && row['reason'] === 'live'
              ? 'live'
              : null;
    if (why !== null || to === null || m === null) return this.#settle(id, 'ended', why ?? 'gone');
    // Perhaps nobody is at the other end of that stream any more.
    if (isLive) return this.#wait(id, LIVE_MS);
    const level = store.readTx((r) => this.#isQuiet(r, subject, deviceId))
      ? 'passive'
      : (row['level'] as PushLevel);
    const isLate = onLine && level === 'active' && Number(row['due_at']) + LATE_MS < clock.now();
    // A device sets a reminder by itself too, and the first try of any other may have arrived.
    const isFirst = row['reason'] !== UNCLEAR;
    const mayStand = m.kind === 'reminder' || !isFirst;
    // Only a phone waits for the key. Its registration or the message may have changed in the meantime.
    const current = (t: Tx): boolean =>
      onLine ||
      (expiresAt > clock.now() &&
        sameAddress(to, addressOf(t, deviceId)) &&
        JSON.stringify(this.#message(t, subject, deviceId)) === JSON.stringify(m));
    const answer = await this.#out(
      to,
      id,
      mayStand ? { ...m, once: true } : m,
      { level: isLate ? 'passive' : level, expiresAt, replaces: String(row['notice_id']) },
      subject,
      () => this.#begins(id, current),
    );
    // The second try is the last.
    if (isFirst && answer?.was === 'unknown' && this.#later(id, BACKOFF_MS, UNCLEAR, true)) return;
    this.#after(row, answer);
  }

  /** One phone sounds this reminder as an alarm, so it makes no sound elsewhere, and none there once it rang (R-641). */
  #isQuiet(r: Reader, subject: string, deviceId: string): boolean {
    const firing = firingOf(r, subject);
    const alarms = this.#h().optional('alarms');
    const speaker = firing === null ? null : (alarms?.speaker(r, firing) ?? null);
    if (firing === null || speaker === null) return false;
    return speaker !== deviceId || alarms?.of(r, deviceId, firing)?.isOver === true;
  }

  /** It goes out again and again, as Apple promises nothing for one without a sound, until nothing waits for the phone. */
  #wakes(row: Row): void {
    const { store } = this.#h();
    const [id, deviceId] = [String(row['id']), String(row['device_id'])];
    const waits = store.readTx((r) => this.#h().optional('alarms')?.waits(r, deviceId) ?? null);
    if (waits === null) return this.#settle(id, 'ended', 'known');
    void this.#track(this.#quietly(deviceId, [], [])).catch((e: unknown) =>
      this.#h().log.error('push.alarms', e),
    );
    this.#later(id, AGAIN_MS * 2 ** Math.min(Number(row['tries']), 10), UNHEARD, true);
  }

  /** What Apple or the Mac said about one that went out. Null: it did not. */
  #after(row: Row, answer: ApnsAnswer | null): void {
    if (answer === null) return;
    const id = String(row['id']);
    if (answer.was === 'cancelled') return this.#settle(id, 'ended', 'gone');
    if (answer.was === 'taken' || answer.was === 'unknown')
      this.#settle(id, 'sent', answer.was === 'taken' ? null : UNCLEAR);
    else if (answer.was === 'gone' || answer.was === 'refused')
      this.#settle(id, 'refused', answer.was === 'gone' ? 'gone' : answer.reason);
    else {
      // One on its last try must not get another if the next answer is unclear.
      const reason = row['reason'] === UNCLEAR ? UNCLEAR : answer.reason;
      // Give a new address one immediate try, even for an alert close to expiry. Further changes back off.
      const wait =
        reason === ADDRESS_CHANGED && row['reason'] !== ADDRESS_CHANGED
          ? 0
          : Math.min(MOST_BACKOFF_MS, BACKOFF_MS * 2 ** Math.min(Number(row['tries']), 10));
      this.#later(id, Math.max(answer.after ?? 0, wait), reason, true);
      // It ended meanwhile, and the Mac may show it all the same. It hears of the end when it listens again.
      if (answer.reason === UNHEARD)
        this.#h().store.tx((t) =>
          t.prepare("UPDATE pushes SET state = 'taken_back' WHERE id = ? AND state = 'ended'").run([id]),
        );
    }
  }

  /**
   * Of a reminder that a device would say by itself though it is wrong by now. Until its time the device is told without a
   * sound, again and again, as Apple promises nothing for those: it may hold one back for hours, and it brings none to an app
   * that its owner has swiped away. When the device has not said that it knows and the old time is there, the right words take
   * the place of the wrong ones, without a sound of their own.
   */
  async #correct(row: Row, firingId: string): Promise<void> {
    const { store, clock } = this.#h();
    const held = this.#h().optional('heldFirings');
    const [id, deviceId, noticeId] = [String(row['id']), String(row['device_id']), String(row['notice_id'])];
    const found = store.readTx((r) => ({
      to: this.#to(r, deviceId),
      wrong: held?.waits(r, deviceId, firingId) ?? null,
      words: held?.instead(r, deviceId, firingId) ?? null,
    }));
    const { to, wrong, words } = found;
    if (to === null || wrong === null) return this.#settle(id, 'ended', to === null ? 'no_address' : 'known');
    const [now, rang] = [clock.now(), wrong.dueAt + RANG_MS];
    const isOver = Number(row['expires_at']) <= now;
    if (now >= rang && !isOver) {
      if (words === null) return this.#settle(id, 'ended', 'gone');
      const m: PushMessage = {
        kind: 'notice',
        title: 'A reminder',
        body: cut(words),
        url: 'xinubot://reminder',
      };
      const how: PushOptions = { level: 'passive', expiresAt: Number(row['expires_at']), replaces: noticeId };
      return this.#after(row, await this.#out(to, id, m, how, null, () => this.#begins(id)));
    }
    if ('line' in to) {
      const isGot = await to.line.takeBack(deviceId, randomUUID(), [
        { before: wrong.before, ids: [noticeId] },
      ]);
      if (isGot) {
        store.tx((t) => held?.knows(t, deviceId, [firingId]));
        return this.#settle(id, 'ended', 'known');
      }
    } else {
      const ids = this.#backHeld.get(deviceId) ?? new Map<string, number>();
      this.#backHeld.set(deviceId, ids.set(noticeId, wrong.before));
      this.#backTimer ??= clock.setTimer(GATHER_MS, () => this.#sendBack());
    }
    const again = now + AGAIN_MS * 2 ** Math.min(Number(row['tries']), 10);
    this.#later(id, Math.min(again, Math.max(rang, now + RANG_MS)) - now, UNHEARD, true);
  }

  #to(r: Reader, deviceId: string): Address | OnLine | null {
    return this.macs.isOpen(deviceId) ? { deviceId, line: this.macs } : addressOf(r, deviceId);
  }

  /**
   * Written before Apple is asked. False when it was answered or seen since it was read, so that it need not go out, or
   * when a newer one went out while it waited for another try: its words would take the place of the newer ones.
   */
  #begins(id: string, current?: (t: Tx) => boolean): boolean {
    return this.#h().store.tx((t) => {
      t.prepare(
        `UPDATE pushes AS o SET state = 'ended', reason = 'replaced' WHERE id = ? AND state = 'waiting' AND EXISTS (
           SELECT 1 FROM pushes n WHERE n.device_id = o.device_id AND n.notice_id = o.notice_id
             AND n.rowid > o.rowid AND n.state IN ('sending', 'sent'))`,
      ).run([id]);
      // Leave a changed message waiting so the pump reads it afresh without counting a delivery attempt.
      if (current !== undefined && !current(t)) return false;
      const { changes } = t
        .prepare(
          "UPDATE pushes SET state = 'sending', reason = NULL, sent_at = ? WHERE id = ? AND state = 'waiting'",
        )
        .run([this.#h().clock.now(), id]);
      return changes > 0;
    });
  }

  #wait(id: string, ms: number): void {
    this.#h().store.tx((t) =>
      t
        .prepare("UPDATE pushes SET due_at = ?, reason = 'live' WHERE id = ? AND state = 'waiting'")
        .run([this.#h().clock.now() + ms, id]),
    );
  }

  /** Whether it was answered, seen or forgotten while it went out is settled in the same transaction. */
  #settle(id: string, state: 'sent' | 'ended' | 'refused', reason: string | null): void {
    this.#h().store.tx((t) => {
      const now = this.#h().clock.now();
      const { changes } = t
        .prepare(
          "UPDATE pushes SET state = ?, reason = ?, sent_at = ? WHERE id = ? AND state IN ('waiting', 'sending')",
        )
        .run([state, reason, state === 'sent' ? now : null, id]);
      if (state !== 'sent') return;
      const row = t.prepare('SELECT device_id, notice_id, state, reason FROM pushes WHERE id = ?').get([id]);
      // One that went out twice at once was noted by the other.
      if (row === undefined || (changes === 0 && row['state'] === 'sent')) return;
      const [deviceId, noticeId] = [String(row['device_id']), String(row['notice_id'])];
      // It has taken the place of an older one that was to go.
      if (changes > 0) {
        if (reason === null) this.#back.get(deviceId)?.delete(noticeId);
        return;
      }
      // Asked while it still has the time at which it went out. Words that have to go do so in any case, for nobody knows
      // which of the two came last.
      const stays = !hasToGo(row['reason']) && isReplaced(t, id, true);
      t.prepare("UPDATE pushes SET state = 'taken_back', sent_at = ? WHERE id = ?").run([now, id]);
      // Its stream told the app of the end before the notice was there.
      if (!stays) this.#takeBack(deviceId, noticeId, true);
    });
  }

  /** `isCertain`: Apple was asked and has surely not taken it. Else only one for which that was not begun goes later. */
  #later(id: string, ms: number, reason: string, isCertain: boolean): boolean {
    const due = this.#h().clock.now() + ms;
    return this.#h().store.tx((t) => {
      // There is no next time after its end.
      const { changes } = t
        .prepare(
          `UPDATE pushes SET tries = tries + 1, sent_at = NULL, due_at = ?1, reason = iif(?1 < expires_at, ?2, 'expired'),
           state = iif(?1 < expires_at, 'waiting', 'ended') WHERE id = ?3 AND (state = 'waiting' OR (?4 AND state = 'sending'))`,
        )
        .run([due, reason, id, Number(isCertain)]);
      return changes > 0;
    });
  }

  #message(r: Reader, subject: string, deviceId: string): PushMessage | null {
    const m = this.#words(r, subject, deviceId);
    const firing = m?.kind === 'reminder' ? firingOf(r, subject) : null;
    const alarm = firing === null ? null : this.#h().optional('alarms')?.of(r, deviceId, firing);
    // The phone compares it with its own record, and makes no sound for what this very alarm has said. Without it, it sounds.
    return m === null || alarm == null ? m : { ...m, alarm: alarm.number };
  }
  #words(r: Reader, subject: string, deviceId: string): PushMessage | null {
    return messageOf(r, subject, new Visibility(r, deviceId), (slug) => {
      const h = this.#h();
      const bot = h
        .optional('botList')
        ?.list(r)
        .find((b) => b.slug === slug);
      if (!validateBotRecord(bot) || bot.state !== 'active' || bot.look?.gone === true) return undefined;
      const roster = h.store.ownerState({ key: 'roster' })[0]?.value;
      if (roster != null && (!validateRoster(roster) || roster.hidden.includes(slug))) return undefined;
      return bot;
    });
  }

  /** A resend can claim an existing row under a different APNs id. Look up the claim by device and subject. */
  #retryMessage(to: Address, subject: string): PushMessage | typeof ADDRESS_CHANGED | null {
    return this.#h().store.readTx((r) => {
      const sending = r
        .prepare("SELECT 1 FROM pushes WHERE device_id = ? AND subject = ? AND state = 'sending'")
        .get([to.deviceId, subject]);
      if (sending === undefined) return null;
      const current = addressOf(r, to.deviceId);
      if (current === null) return null;
      const message = this.#message(r, subject, to.deviceId);
      if (message === null) return null;
      return sameAddress(to, current) ? message : ADDRESS_CHANGED;
    });
  }

  /** `begins` is asked in the last moment before it goes out. On a no nothing does, and the answer is null. */
  async #out(
    to: Address | OnLine,
    id: string,
    m: PushMessage,
    o: PushOptions,
    subject: string | null,
    begins: () => boolean,
  ): Promise<ApnsAnswer | null> {
    const { store, log } = this.#h();
    const body: PushBody = { ...m, badge: store.inbox(to.deviceId).badge };
    if ('line' in to) {
      if (!begins()) return null;
      const notice = { id, notice: o.replaces ?? id, level: o.level, body };
      const isGot = await to.line.show(to.deviceId, notice);
      log.info('push.sent', { id, deviceId: to.deviceId, was: isGot ? 'taken' : UNHEARD });
      return isGot ? { was: 'taken' } : { was: 'again', reason: UNHEARD };
    }
    const payload = payloadOf(to, id, body, o.level);
    const hasKey = await this.#hasKey();
    if (!hasKey) return { was: 'again', after: NO_KEY_MS, reason: 'no_key' };
    if (!begins()) return null;
    const request = {
      ...{ ...to, id, type: 'alert' as const, expiresAt: o.expiresAt, payload },
      ...(o.replaces === undefined ? {} : { collapse: o.replaces }),
    };
    const answer = await this.#apns.send(request, (): ApnsRetry => {
      if (subject === null) return request;
      if (o.expiresAt <= this.#h().clock.now()) return { was: 'cancelled' };
      try {
        const current = this.#retryMessage(to, subject);
        if (current === null) return { was: 'cancelled' };
        if (current === ADDRESS_CHANGED) return { was: 'again', reason: ADDRESS_CHANGED };
        const badge = store.inbox(to.deviceId).badge;
        const fresh = { ...current, badge, ...(m.once ? { once: true } : {}) };
        return { payload: payloadOf(to, id, fresh, o.level) };
      } catch (e) {
        // The first request was refused and the second never went out. It is safe to try later.
        log.error('push.failed', e);
        return { was: 'again', reason: 'failed', after: NO_KEY_MS };
      }
    });
    if (answer.was === 'taken') this.#minds = null;
    if ('about' in answer)
      this.#minds =
        answer.about === 'key'
          ? 'Apple does not accept the push key'
          : 'Apple takes no notices for this build of the app';
    this.#tell();
    // Nothing of the words, and not the address, which names the phone at Apple.
    log.info('push.sent', { id, deviceId: to.deviceId, was: answer.was });
    if (answer.was === 'gone') this.#forget(to, answer.since);
    return answer;
  }

  /** An address that Apple gave up. One that the phone registered since then is a new one and stays. */
  #forget(to: Address, since?: number): void {
    this.#note((t) => {
      const { changes } = t
        .prepare('DELETE FROM push_tokens WHERE token = ? AND (? IS NULL OR created_at <= ?)')
        .run([to.token, since ?? null, since ?? null]);
      // The app is gone from there, and with it what it had set by itself.
      if (changes > 0) this.#h().optional('heldFirings')?.distrust(t, to.deviceId);
    });
  }

  /** What is written after Apple was asked. That it went out stays true when this fails. */
  #note(fn: (t: Tx) => void): void {
    try {
      this.#h().store.tx(fn);
    } catch (e) {
      this.#h().log.error('push.store', e);
    }
  }

  async send(deviceId: string, m: PushMessage, o: PushOptions): Promise<void> {
    // A direct push has no subject from which to establish who is speaking.
    if (m.bot !== undefined || m.picture !== undefined)
      throw new XinuError('invalid_argument', 'a direct push cannot name a bot or a picture');
    const to = this.#h().store.readTx((r) => this.#to(r, deviceId));
    if (to === null) return;
    const { clock } = this.#h();
    const id = randomUUID();
    for (let tries = 0; o.expiresAt > clock.now() && this.#open; tries++) {
      const answer = await this.#out(to, id, m, o, null, () => true);
      if (answer?.was !== 'again') return;
      const ms = Math.max(answer.after ?? 0, Math.min(MOST_BACKOFF_MS, BACKOFF_MS * 2 ** tries));
      await new Promise<void>((resolve) => clock.setTimer(ms, resolve));
    }
  }

  /**
   * CHANGES 35: under one delivery id it goes out once, whatever is asked again and when. What was on its way when the
   * daemon stopped goes out once more as the same notice, and counts from the time it was begun.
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
      // An OK is asked of whoever can give it, a Mac included. Any other card may have been sent from that Mac itself.
      const macs = card.kind === 'approval' ? this.macs.here : [];
      const to = [...this.#phones(t), ...macs].filter(
        (id) => able.has(id) && new Visibility(t, id).thread(card.threadId),
      );
      const list: Again = { from: clock.now(), to: to.map((deviceId) => ({ deviceId, at: null })) };
      writeMeta(t, key, list, clock.now());
      return { list, isNew: true };
    });
    if (!claim.isNew)
      return claim.list.to.map((x) => ({ deviceId: x.deviceId, at: x.at ?? claim.list.from }));
    const out = await Promise.all(
      claim.list.to.map((x) =>
        this.#again(cardId, x.deviceId).catch((e: unknown) => {
          this.#h().log.error('push.failed', e);
          return null;
        }),
      ),
    );
    const sent = out.filter((x) => x !== null);
    this.#note((t) => writeMeta(t, key, { from: claim.list.from, to: sent }, clock.now()));
    return sent;
  }

  /** It has a row like any other, so that whatever ends the card meanwhile or later takes it away again. */
  async #again(cardId: string, deviceId: string): Promise<{ deviceId: string; at: number } | null> {
    const { store, clock } = this.#h();
    const subject = `card:${cardId}`;
    const found = store.readTx((r) => ({
      to: this.#to(r, deviceId),
      m: this.#message(r, subject, deviceId),
      card: r.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]),
    }));
    if (found.to === null || found.m === null || found.card === undefined) return null;
    const card = cardRecord(found.card);
    const at = clock.now();
    const expiresAt = endOf(card) ?? at + WORTH_MS;
    const how = { level: 'time_sensitive' as const, expiresAt, replaces: noticeOf(card) };
    const words = JSON.stringify(found.m);
    const id = randomUUID();
    const claim: { row: string | null; before: Row | undefined } = { row: null, before: undefined };
    const answer = await this.#out(found.to, id, found.m, how, subject, () =>
      store.tx((t) => {
        // Answered or forgotten since its words were read.
        if (JSON.stringify(this.#message(t, subject, deviceId)) !== words) return false;
        claim.before = t
          .prepare('SELECT * FROM pushes WHERE device_id = ? AND subject = ?')
          .get([deviceId, subject]);
        const row = t
          .prepare(
            `INSERT INTO pushes (id, device_id, subject, notice_id, thread_id, level, state, due_at, expires_at, sent_at, created_at)
             VALUES (?, ?, ?, ?, ?, 'time_sensitive', 'sending', ?, ?, ?, ?)
             ON CONFLICT (device_id, subject) DO UPDATE SET state = 'sending', reason = NULL, sent_at = excluded.sent_at
             RETURNING id`,
          )
          .get([...[id, deviceId, subject, noticeOf(card), card.threadId], ...[at, expiresAt, at, at]]);
        claim.row = String(row?.['id']);
        return true;
      }),
    );
    if (answer === null || claim.row === null) return null;
    const isOut = answer.was === 'taken' || answer.was === 'unknown';
    try {
      if (isOut) this.#settle(claim.row, 'sent', answer.was === 'taken' ? null : UNCLEAR);
      else this.#undo(claim.row, claim.before);
    } catch (e) {
      // Its row says that it was going out, so the next start sends it once more.
      this.#h().log.error('push.store', e);
    }
    return isOut ? { deviceId, at } : null;
  }

  /** Apple has surely not taken it, so the row is again what it was; one that ended meanwhile stays ended. */
  #undo(id: string, before: Row | undefined): void {
    this.#h().store.tx((t) => {
      if (before === undefined) t.prepare("DELETE FROM pushes WHERE id = ? AND state = 'sending'").run([id]);
      else
        t.prepare(
          "UPDATE pushes SET state = ?, reason = ?, sent_at = ? WHERE id = ? AND state = 'sending'",
        ).run([before['state'] ?? null, before['reason'] ?? null, before['sent_at'] ?? null, id]);
    });
    this.#pump();
  }
}

const OF_INTEREST: ReadonlySet<string> = new Set([
  ...['card.created', 'card.seen', 'card.updated', 'run.state', 'device.enrolled', 'device.changed'],
  ...['purge.applied', 'automation.changed', 'computer.changed'],
]);

/** The firing that the card of this subject is about, or null for anything but a reminder. */
function firingOf(r: Reader, subject: string): ReminderCard | null {
  if (!subject.startsWith('card:')) return null;
  const row = r
    .prepare("SELECT body FROM cards WHERE id = ? AND kind = 'reminder'")
    .get([subject.slice('card:'.length)]);
  return row === undefined ? null : (JSON.parse(String(row['body'])) as ReminderCard);
}

const runRow = (r: Reader, id: string): Row | undefined =>
  r
    .prepare(
      'SELECT id, bot, space, source, link, link_step, parent_id, root_id, thread_id FROM runs WHERE id = ?',
    )
    .get([id]);
const isCalled = (run: Row): boolean =>
  isGuest({ link: String(run['link']), linkStep: String(run['link_step']) });
/** Where the owner reads what this run has said: what a guest says stands in the talk that it was called into. */
const talkOf = (r: Reader, run: Row): string =>
  String((isCalled(run) ? runRow(r, String(run['parent_id'])) : run)?.['thread_id']);
/** The owner has called others with that message, and its own bot has nothing to say to it. */
const isLeftToGuests = (r: Reader, run: Row): boolean =>
  r
    // What was asked beside its work leaves its own end as it is.
    .prepare('SELECT link, link_step FROM runs WHERE parent_id = ? AND root_id <> id')
    .all([String(run['id'])])
    .some(isCalled) &&
  r.prepare("SELECT 1 FROM messages WHERE run_id = ? AND role = 'bot' LIMIT 1").get([String(run['id'])]) ===
    undefined;

/**
 * What the end of a run is to the owner: the answer to them, a result that came later, or nothing. What bots say to each
 * other calls nobody. The news of it goes on in the talk of the run that asked, and speaks there; a task in another
 * space speaks for itself, as the one that asked may not tell of it (R-437). A guest whom the owner has called answers them.
 */
function heardAs(r: Reader, run: Row): 'answer' | 'result' | null {
  if (isCalled(run)) return 'answer';
  if (isLeftToGuests(r, run)) return null;
  let at = run;
  while (at['link'] === 'result' || at['link'] === 'report') {
    const before = runRow(r, String(at['parent_id']));
    if (before === undefined) return null;
    at = before;
  }
  if (at['parent_id'] !== null)
    return at['link'] === 'handoff' && runRow(r, String(at['parent_id']))?.['space'] !== at['space']
      ? 'result'
      : null;
  if (at['source'] === 'owner') return at === run ? 'answer' : 'result';
  return at['source'] === 'automation' ? 'result' : null;
}

/** Whether the answer of this run came after the mark. One without words came when the run ended. */
function isAfter(r: Reader, runId: string, threadId: string, mark: number): boolean {
  const type =
    r.prepare("SELECT 1 FROM messages WHERE run_id = ? AND role = 'bot' LIMIT 1").get([runId]) === undefined
      ? 'run.state'
      : 'message.created';
  const path = type === 'run.state' ? '$.runId' : '$.message.runId';
  return (
    r
      .prepare(
        'SELECT 1 FROM events WHERE thread_id = ? AND seq > ? AND type = ? AND payload ->> ? = ? LIMIT 1',
      )
      .get([threadId, mark, type, path, runId]) !== undefined
  );
}

/** Those that a device set by itself, by the event before which they were right. */
function groupsOf(some: readonly [id: string, before: number | null][]): HeldGone[] {
  const groups = new Map<number, string[]>();
  for (const [id, before] of some)
    if (before !== null) groups.set(before, [...(groups.get(before) ?? []), id]);
  return [...groups].map(([before, ids]) => ({ before, ids }));
}

/** Whether it ended because its words may not be read any more. */
const hasToGo = (reason: unknown): boolean => reason === 'forgotten' || reason === 'reworded';

/** Whether a newer one stands in its place on that phone. `isLikely`: also one that nobody knows the end of yet. */
function isReplaced(r: Reader, id: string, isLikely: boolean): boolean {
  const newer = r
    .prepare(
      `SELECT n.state, n.reason FROM pushes o JOIN pushes n
         ON n.device_id = o.device_id AND n.notice_id = o.notice_id AND n.id <> o.id
         AND (n.sent_at, n.rowid) > (o.sent_at, o.rowid)
       WHERE o.id = ? AND n.state IN ('sending', 'sent')`,
    )
    .all([id]);
  return newer.some((n) => isLikely || (n['state'] === 'sent' && n['reason'] === null));
}

function sameAddress(to: Address, current: Address | null): boolean {
  return (
    current !== null &&
    current.token === to.token &&
    current.pushKey === to.pushKey &&
    current.environment === to.environment &&
    current.topic === to.topic
  );
}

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
