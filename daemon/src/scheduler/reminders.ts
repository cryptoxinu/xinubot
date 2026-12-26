import type { ReminderAnswer } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { holdsSecret, titleInShort } from '../vault/short.ts';
import {
  type Automation,
  type AutomationId,
  type TimeTrigger,
  automationText,
  parseAutomation,
} from './automation.ts';
import { type Holds, holdWords, inForce } from './holds.ts';
import { nextFiring, zoneOf } from './missed.ts';
import { fire, move, setNext, settleAhead, skipWaiting } from './occurrences.ts';
import type { Parts } from './parts.ts';
import { REMINDER, REMINDER_CHARS, keyIn, reminderParams } from './reminder-job.ts';
import {
  type Authority,
  type Occurrence,
  type Stored,
  automationsWhere,
  findAutomation,
  occurrencesWhere,
  readStored,
} from './rows.ts';
import type { Asked, Versions } from './versions.ts';
import { type When, type WhenAsked, snoozeUntil, whenOf } from './when.ts';
import { cronWords, timeWords, whenWords } from './words.ts';

/** Of one bot, those that are not done (rule 48). */
const MOST_OPEN = 200;
const NAME_CHARS = 60;
/** A reminder that came once and that nobody touched since is put away after this. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
const UNDO = 'undo';

export interface NewReminder {
  space: string;
  text: string;
  when: WhenAsked;
  /** What was being read when a bot made it. */
  source?: string;
  /** The same for the same call, so that one that is made again after a crash is there once. */
  slug?: string;
}
export type ReminderEdit = Partial<Pick<NewReminder, 'text'>> & WhenAsked;
/** One as a bot reads it. */
export interface Reminder {
  slug: string;
  text: string;
  nextAt: number | null;
  every?: string;
  tz: string;
  late?: boolean;
  /** Why it does not come now. */
  held?: string;
}
/** What the last act on one was, so that it can be taken back. */
type Last =
  | { did: 'made' }
  | { did: 'over' | 'snoozed'; key: string; dueAt: number; ahead: boolean; more?: string }
  | { did: 'edited'; before: string; next: { at: number; key: string } | null; waiting: string[] }
  | { did: 'removed'; waiting: string[] };

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const gone = (what: string): never => {
  throw new XinuError('conflict', what);
};

/** Reminders: automations that only code runs, each made, moved and ended without a signature (rules 48 to 52). */
export class Reminders {
  readonly #p: Parts;
  readonly #versions: Versions;
  readonly #holds: Pick<Holds, 'end'>;
  readonly #pulse: () => void;

  constructor(p: Parts, o: { versions: Versions; holds: Pick<Holds, 'end'>; pulse: () => void }) {
    this.#p = p;
    this.#versions = o.versions;
    this.#holds = o.holds;
    this.#pulse = o.pulse;
  }

  /** What it would be, checked. The same answer decides whether it asks, whose words it is, and what is kept. */
  plan(r: Reader, m: NewReminder): { a: Automation; when: When } {
    const when = whenOf(m.when, ownerZone(r), this.#p.clock.now());
    return { a: this.#automation(m, when), when };
  }
  #automation(m: NewReminder, { trigger, expiresAt }: When): Automation {
    const text = m.text.trim();
    if (text === '' || text.length > REMINDER_CHARS) refuse(`give a text of 1 to ${REMINDER_CHARS}`, 'text');
    if (holdsSecret(text)) refuse('a password or a code does not belong in a reminder', 'text');
    const every = trigger.kind === 'cron' ? (cronWords(trigger.expr) ?? trigger.expr) : undefined;
    const slug = m.slug ?? `r-${this.#p.newId('occ').slice('occ_'.length).toLowerCase()}`;
    return {
      ...{ name: titleInShort(text.replaceAll(/\s+/g, ' '), NAME_CHARS), slug, trigger },
      job: {
        runner: REMINDER,
        params: {
          text,
          ...(every === undefined ? {} : { every }),
          ...(m.source === undefined ? {} : { source: m.source.slice(0, 300) }),
        },
      },
      delivery: { space: m.space, notify: 'push' },
      ...{ tools: [], budget: { perRunMicro: 0, perDayMicro: 0 }, model: 'background' },
      ...{ missed: 'run_once', priority: 'normal', provenance: 'user' },
      ...(expiresAt === undefined ? {} : { expiresAt }),
    };
  }

  make(t: Tx, m: NewReminder, from: Asked): ReminderAnswer {
    const there = m.slug === undefined ? null : findAutomation(t, { bot: from.bot, slug: m.slug });
    if (there !== null) return this.answer(t, there);
    const { a, when } = this.plan(t, m);
    return this.put(t, a, from, { by: 'free' }, when);
  }
  /** One as it was planned, and as the owner signed it when it had to be. */
  put(t: Tx, a: Automation, from: Asked, why: Authority, first: Pick<When, 'from'> = {}): ReminderAnswer {
    const id = { bot: from.bot, slug: a.slug };
    const open = t
      .prepare(
        "SELECT count(*) AS n FROM automations WHERE bot = ? AND enabled = 1 AND substr(slug, 1, 2) = 'r-'",
      )
      .get([from.bot])?.['n'];
    if (Number(open) >= MOST_OPEN)
      throw new XinuError('conflict', `this bot has ${MOST_OPEN} reminders that are not done`, {
        reason: 'too_many',
      });
    this.#versions.check(t, a, from);
    this.#versions.put(t, a, from, why);
    this.#begins(t, id, a, first);
    this.#keep(t, id, { did: 'made' });
    return this.answer(t, id);
  }
  /** A rule whose first day lies further ahead begins on that day. */
  #begins(t: Tx, id: AutomationId, a: Automation, { from }: Pick<When, 'from'>): void {
    const now = this.#p.clock.now();
    const next = nextFiring(a.trigger as TimeTrigger, ownerZone(t), Math.max(from ?? now, now));
    if (next === null) return refuse('that time never comes', 'at');
    if (a.expiresAt !== undefined && next.at >= a.expiresAt) refuse('it ends before it comes once', 'until');
    setNext(t, id, a, next);
  }

  /** One line of ours, with the day, the time and the zone in words. */
  answer(r: Reader, id: AutomationId): ReminderAnswer {
    const { s, a } = this.#read(r, id);
    const owner = ownerZone(r);
    const nextAt = this.nextAt(r, s);
    const zone = zoneOf(a.trigger as TimeTrigger, owner);
    const line =
      nextAt === null
        ? 'This reminder is over.'
        : a.trigger.kind === 'cron'
          ? `Reminder set: ${whenWords(a.trigger, owner)}. The next is on ${timeWords(nextAt, zone)}.`
          : `Reminder set for ${timeWords(nextAt, zone)}.`;
    return { bot: id.bot, slug: id.slug, line, ...(nextAt === null ? {} : { nextAt }) };
  }
  /** The next time that it comes, a snooze counted in. */
  nextAt(r: Reader, s: Stored): number | null {
    if (!s.enabled) return null;
    const times = [s.nextDueAt, ...this.#waiting(r, s).map((o) => o.dueAt)].filter((x) => x !== null);
    return times.length === 0 ? null : Math.min(...times);
  }
  #read(r: Reader, id: AutomationId): { s: Stored; a: Automation } {
    const s = readStored(r, id);
    const a = inForce(this.#p, r, s);
    if (a?.job?.runner !== REMINDER) throw new XinuError('not_found', 'no such reminder');
    return { s, a };
  }
  readonly #waiting = (r: Reader, id: AutomationId): Occurrence[] =>
    occurrencesWhere(r, "bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL", [
      ...[id.bot, id.slug],
    ]);

  list(r: Reader, bot: string, spaces: readonly string[]): Reminder[] {
    return automationsWhere(r, "bot = ? AND enabled = 1 AND substr(slug, 1, 2) = 'r-'", [bot]).flatMap(
      (s) => {
        const a = inForce(this.#p, r, s);
        if (a?.job?.runner !== REMINDER || !spaces.includes(s.space)) return [];
        const { text, every } = reminderParams(a.job.params);
        const nextAt = this.nextAt(r, s);
        const tz = a.trigger.kind === 'cron' ? a.trigger.tz : 'owner';
        const held = s.holds.map((h) => holdWords(h.cause)).join(' ');
        return [
          {
            ...{ slug: s.slug, text, nextAt, tz },
            ...(every === undefined ? {} : { every }),
            ...(held === '' ? {} : { held }),
          },
        ];
      },
    );
  }

  // -- What the owner does with one that has come, or that a device holds and that has not come here yet

  /** The firing that this id names. One that the clock has not brought yet is taken out of its hands (rule 49). */
  #firing(t: Tx, s: Stored, a: Automation, firingId: string | undefined, why: string) {
    const key = firingId === undefined ? this.#newest(t, s) : keyIn(s, firingId);
    if (key === null) throw new XinuError('not_found', 'no such firing of this reminder');
    const [o] = occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [s.bot, s.slug, key]);
    if (o !== undefined) return { id: o.id, key, dueAt: o.dueAt, ahead: false };
    if (s.nextDueAt === null || s.nextKey !== key)
      throw new XinuError('not_found', 'no such firing of this reminder');
    const at = s.nextDueAt;
    const owner = ownerZone(t);
    const id = settleAhead(this.#p, t, s, { at, key }, why);
    setNext(t, s, a, nextFiring(a.trigger as TimeTrigger, owner, Math.max(at, this.#p.clock.now()), key));
    return { id, key, dueAt: at, ahead: true };
  }
  readonly #newest = (r: Reader, s: Stored): string | null =>
    occurrencesWhere(
      r,
      "bot = ? AND automation = ? AND state IN ('done', 'due')",
      [s.bot, s.slug],
      'due_at DESC, id DESC LIMIT 1',
    )[0]?.key ?? s.nextKey;

  /** The card of this firing has its answer, on whichever device it was given. */
  #settleCard(t: Tx, occurrence: string, deviceId: string | null): void {
    const cards = t
      .prepare(
        `SELECT c.id FROM cards c JOIN deliveries d ON d.card_id = c.id
         WHERE d.occurrence_id = ? AND c.state = 'open' ORDER BY c.id`,
      )
      .all([occurrence]);
    for (const c of cards) t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: deviceId });
  }
  /** Those that a snooze of this firing planned and that have not come. */
  readonly #snoozes = (t: Tx, s: Stored, occurrence: string): Occurrence[] =>
    this.#waiting(t, s).filter((o) => o.key.startsWith(`z:${occurrence}:`));

  /** One that comes once is over; of one that repeats, this firing is. */
  done(t: Tx, id: AutomationId, firingId: string | undefined, deviceId: string): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) return this.answer(t, id);
    const f = this.#firing(t, s, a, firingId, 'done');
    this.#settleCard(t, f.id, deviceId);
    for (const o of this.#snoozes(t, s, f.id)) move(this.#p, t, o.id, 'skipped', { reason: 'done' });
    const [own] = occurrencesWhere(t, 'id = ?', [f.id]);
    if (own?.state === 'due') move(this.#p, t, f.id, 'skipped', { reason: 'done' });
    if (a.trigger.kind === 'once') this.#versions.disable(t, id, 'done');
    this.#keep(t, id, { did: 'over', key: f.key, dueAt: f.dueAt, ahead: f.ahead });
    return this.answer(t, id);
  }

  /** It comes again at that time. A second snooze of the same firing moves the first (rule 49). */
  snooze(t: Tx, id: AutomationId, o: { firingId?: string; until: string; deviceId: string }): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) gone('this reminder is done');
    this.#wakes(t, s, 'owner');
    const at = snoozeUntil(o.until, ownerZone(t), this.#p.clock.now());
    const f = this.#firing(t, s, a, o.firingId, 'snoozed');
    // A snooze of a snooze goes back to the firing that both are of.
    const root = /^z:(.+):\d+$/.exec(f.key)?.[1] ?? f.id;
    this.#settleCard(t, f.id, o.deviceId);
    const [own] = occurrencesWhere(t, 'id = ?', [f.id]);
    const [there] = own?.state === 'due' ? [own] : this.#snoozes(t, s, root);
    let more = there?.key;
    if (there !== undefined) t.prepare('UPDATE occurrences SET due_at = ? WHERE id = ?').run([at, there.id]);
    else {
      const n = t
        .prepare(
          'SELECT count(*) AS n FROM occurrences WHERE bot = ? AND automation = ? AND substr(trigger_key, 1, ?) = ?',
        )
        .get([s.bot, s.slug, root.length + 3, `z:${root}:`])?.['n'];
      more = `z:${root}:${Number(n) + 1}`;
      fire(this.#p, t, s, { key: more, dueAt: at, labels: s.labels });
    }
    this.#keep(t, id, {
      ...{ did: 'snoozed', key: f.key, dueAt: f.dueAt, ahead: f.ahead },
      ...(more === undefined ? {} : { more }),
    });
    this.#pulse();
    return this.answer(t, id);
  }

  /** One that rests since a restore and that the owner sets anew comes again. A free one could be made anew, too. */
  #wakes(t: Tx, s: Stored, by: Asked['by']): void {
    if (by === 'owner' || s.authority?.by === 'free') this.#holds.end(t, s, 'restore');
  }
  edit(t: Tx, id: AutomationId, e: ReminderEdit, from: Asked): ReminderAnswer {
    this.#wakes(t, readStored(t, id), from.by);
    const { s, a } = this.#read(t, id);
    const { text: said, ...asked } = e;
    const text = said ?? reminderParams(a.job?.params ?? {}).text;
    const isMoved = asked.at !== undefined || asked.every !== undefined;
    if (!isMoved && (asked.tz !== undefined || asked.until !== undefined)) refuse('say when, too', 'at');
    const when: When = isMoved
      ? whenOf(asked, ownerZone(t), this.#p.clock.now())
      : {
          trigger: a.trigger as TimeTrigger,
          ...(a.expiresAt === undefined ? {} : { expiresAt: a.expiresAt }),
        };
    const next = this.#automation({ space: s.space, text, when: asked, slug: s.slug }, when);
    const before = s.nextDueAt === null || s.nextKey === null ? null : { at: s.nextDueAt, key: s.nextKey };
    const waiting = this.#waiting(t, s).map((o) => o.id);
    // Only another time is judged as one: that of a reminder that has come is over.
    if (isMoved) this.#versions.check(t, next, from);
    this.#versions.put(t, next, from, s.authority ?? { by: 'free' });
    if (isMoved) {
      if (!s.enabled) this.#versions.enableAgain(t, id, readStored(t, id).approvedDigest ?? '');
      skipWaiting(this.#p, t, id, 'edited');
      this.#settleAll(t, s, from.deviceId ?? null);
      this.#begins(t, id, next, when);
    }
    this.#keep(t, id, {
      did: 'edited',
      before: automationText(a),
      next: before,
      waiting: isMoved ? waiting : [],
    });
    this.#pulse();
    return this.answer(t, id);
  }
  #settleAll(t: Tx, id: AutomationId, deviceId: string | null): void {
    const open = t
      .prepare(
        `SELECT DISTINCT o.id FROM occurrences o JOIN deliveries d ON d.occurrence_id = o.id
           JOIN cards c ON c.id = d.card_id
         WHERE o.bot = ? AND o.automation = ? AND c.state = 'open' ORDER BY o.id`,
      )
      .all([id.bot, id.slug]);
    for (const o of open) this.#settleCard(t, String(o['id']), deviceId);
  }

  remove(t: Tx, id: AutomationId, deviceId: string | null): ReminderAnswer {
    const { s } = this.#read(t, id);
    if (!s.enabled) return this.answer(t, id);
    const waiting = this.#waiting(t, s).map((o) => o.id);
    this.#settleAll(t, s, deviceId);
    this.#versions.disable(t, id, 'removed', deviceId === null);
    this.#keep(t, id, { did: 'removed', waiting });
    return this.answer(t, id);
  }

  /** Takes back the last act on it, once. */
  undo(t: Tx, id: AutomationId, from: Asked): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    const last = this.#take(t, id);
    if (last === null) return gone('there is nothing to take back');
    switch (last.did) {
      case 'made':
        this.#settleAll(t, s, from.deviceId ?? null);
        this.#versions.disable(t, id, 'removed');
        break;
      case 'removed':
        this.#again(t, s);
        this.#giveBack(t, last.waiting);
        break;
      case 'over':
      case 'snoozed':
        this.#comesBack(t, s, a, last);
        break;
      case 'edited': {
        const before = parseAutomation(last.before);
        this.#versions.put(
          t,
          before,
          { ...from, provenance: before.provenance },
          s.authority ?? { by: 'free' },
        );
        skipWaiting(this.#p, t, id, 'edited');
        this.#giveBack(t, last.waiting);
        const at = last.next === null ? null : { ...last.next, zone: ownerZone(t) };
        setNext(t, id, before, at);
        break;
      }
    }
    this.#pulse();
    return this.answer(t, id);
  }
  /** On again. What was due meanwhile comes now, once, and says when it was due. */
  #again(t: Tx, s: Stored): void {
    const next = s.nextDueAt === null || s.nextKey === null ? null : { at: s.nextDueAt, key: s.nextKey };
    this.#versions.enableAgain(t, s, s.approvedDigest ?? '');
    const a = inForce(this.#p, t, s);
    if (next !== null && a !== null) setNext(t, s, a, { ...next, zone: s.zone ?? ownerZone(t) });
  }
  #giveBack(t: Tx, ids: readonly string[]): void {
    t.prepare(
      `UPDATE occurrences SET state = 'due', reason = NULL, ended_at = NULL
       WHERE state = 'skipped' AND id IN (SELECT value FROM json_each(?))`,
    ).run([JSON.stringify(ids)]);
  }
  #comesBack(t: Tx, s: Stored, a: Automation, last: Last & { did: 'over' | 'snoozed' }): void {
    if (last.did === 'snoozed' && last.more !== undefined)
      for (const o of this.#waiting(t, s).filter((x) => x.key === last.more))
        move(this.#p, t, o.id, 'skipped', { reason: 'undone' });
    if (!s.enabled) this.#again(t, s);
    if (last.ahead) {
      // It never came, so it comes at its own time.
      t.prepare(
        "DELETE FROM occurrences WHERE bot = ? AND automation = ? AND trigger_key = ? AND state = 'skipped'",
      ).run([s.bot, s.slug, last.key]);
      setNext(t, s, a, { at: last.dueAt, key: last.key, zone: ownerZone(t) });
      return;
    }
    // The card has its answer and keeps it: the same reminder comes with a new one.
    const n = t
      .prepare(
        "SELECT count(*) AS n FROM occurrences WHERE bot = ? AND automation = ? AND trigger_key LIKE 'u:%'",
      )
      .get([s.bot, s.slug])?.['n'];
    fire(this.#p, t, s, { key: `u:${last.key}:${Number(n) + 1}`, labels: s.labels, dueAt: last.dueAt });
  }

  // -- The last act

  #keep(t: Tx, id: AutomationId, last: Last): void {
    t.prepare(
      `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
    ).run([`aut:${id.bot}/${id.slug}`, UNDO, JSON.stringify(last), this.#p.clock.now()]);
  }
  #take(t: Tx, id: AutomationId): Last | null {
    const at = [`aut:${id.bot}/${id.slug}`, UNDO];
    const row = t.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get(at);
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run(at);
    return row === undefined ? null : (JSON.parse(String(row['position'])) as Last);
  }

  /** Daily: what came once, or was done with, a month ago leaves `home/`. Its cards stay. */
  sweep(): void {
    const store = this.#p.store();
    const before = this.#p.clock.now() - KEPT_MS;
    const old = store.readTx((r) =>
      automationsWhere(
        r,
        `substr(slug, 1, 2) = 'r-' AND created_at < ?1 AND (enabled = 0 OR next_due_at IS NULL) AND NOT EXISTS (
           SELECT 1 FROM occurrences o WHERE o.bot = automations.bot AND o.automation = automations.slug
             AND (o.state IN ('due', 'running') OR ifnull(o.ended_at, o.created_at) >= ?1))`,
        [before],
      ),
    );
    for (const s of old)
      store.tx((t) => {
        if (inForce(this.#p, t, s)?.job?.runner !== REMINDER) return;
        this.#versions.remove(t, s, { bot: s.bot, by: 'bot', labels: NONE });
        t.prepare('DELETE FROM cursors WHERE account_id = ?').run([`aut:${s.bot}/${s.slug}`]);
      });
  }
}
