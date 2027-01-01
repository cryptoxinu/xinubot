import type { JsonObject, NagWish, ReminderAnswer, ReminderOther } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { checkSignal, knownSignal, sentLink } from '../reminders/signals.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { holdsSecret, titleInShort } from '../vault/short.ts';
import {
  type Automation,
  type AutomationId,
  MOST_EXCEPT,
  type TimeTrigger,
  automationText,
  parseAutomation,
} from './automation.ts';
import type { AlarmDesk } from './alarms.ts';
import { type Holds, holdWords, inForce } from './holds.ts';
import { endsAt, nextFiring, zoneOf } from './missed.ts';
import { chainOf, nagsAfter, rootOf } from './nags.ts';
import { fire, move, setNext, settleAhead, skipWaiting } from './occurrences.ts';
import type { Parts } from './parts.ts';
import {
  type Condition,
  type Wait,
  type Extras,
  NAG,
  type ReminderRows,
  anywayKey,
  conditionWords,
  extrasWords,
  isAnyway,
  nagIn,
} from './reminder-form.ts';
import {
  type BeforeReminder,
  REMINDER,
  REMINDER_CHARS,
  firingIdOf,
  keyIn,
  reminderParams,
} from './reminder-job.ts';
import {
  type Authority,
  type Occurrence,
  type Stored,
  announce,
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
const HOLIDAYS = 'holidays';
const MINUTE = 60_000;
/** One that comes so much later than it was due is said again from now on, and not from then. */
const LATE_MS = 5 * MINUTE;
/** One whose time went by before the Mac heard of it comes at once. */
const AT_ONCE_MS = 1000;

/** Everything about a reminder but its text, its time and where it came from. */
export interface MoreAsked {
  wait?: Wait;
  nag?: NagWish;
  doneWhen?: Condition;
  unless?: Condition;
  /** The last moment at which it may still come. */
  last?: number;
  /** It sounds as a real alarm on one phone, also in silent mode (R-641). */
  alarm?: boolean;
  /** What code took its time from (rule 64). */
  readAs?: string;
  /** When it was said, on a device that could not reach the Mac until now. "In an hour" counts from then. */
  said?: number;
}
export interface NewReminder extends MoreAsked {
  space: string;
  text: string;
  when: WhenAsked;
  /** What was being read when a bot made it. */
  source?: string;
  /** The same for the same call, so that one that is made again after a crash is there once. */
  slug?: string;
}
export interface ReminderEdit extends MoreAsked, WhenAsked {
  text?: string;
  /** In the place of `at` and `every`: the clock as it is, with something about it changed. */
  trigger?: TimeTrigger;
  without?: readonly ('nag' | 'doneWhen' | 'unless' | 'last')[];
}
/** One as a bot reads it. */
export interface Reminder {
  slug: string;
  text: string;
  nextAt: number | null;
  every?: string;
  tz: string;
  late?: boolean;
  /** Every condition of it in words. */
  more?: string;
  /** Why it does not come now. */
  held?: string;
}
/** What the last act on one was, so that it can be taken back. */
type Last =
  | { did: 'made' }
  | { did: 'over' | 'snoozed'; key: string; dueAt: number; ahead: boolean; more?: string; itself?: true }
  | { did: 'edited'; before: string; next: { at: number; key: string } | null; waiting: string[] }
  | { did: 'paused' }
  | { did: 'resumed'; next: { at: number; key: string } | null; waiting: string[] }
  | { did: 'removed'; waiting: string[] };

/** Tells the owner that one was done without them, or did not come. `other`: the one tap that brings it all the same. */
type Seen = (t: Tx, s: Stored, text: string, other?: ReminderOther & { about: string }) => void;

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const gone = (what: string): never => {
  throw new XinuError('conflict', what);
};

const dayIn = (at: number, zone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).toPlainDate().toString();
function isDay(text: string): boolean {
  try {
    return Temporal.PlainDate.from(text, { overflow: 'reject' }).toString() === text;
  } catch {
    return false;
  }
}
const isOn = (span: string, day: string): boolean => {
  const [from = '', to = from] = span.split('/');
  return from <= day && day <= to;
};
type Cron = TimeTrigger & { kind: 'cron' };
function withExcept(from: Cron, days: readonly string[]): Cron {
  const trigger = { ...from };
  delete trigger.except;
  return days.length === 0 ? trigger : { ...trigger, except: [...days] };
}
function withoutLast(from: TimeTrigger): TimeTrigger {
  const trigger = { ...from };
  if (trigger.kind === 'cron') {
    delete trigger.first;
    delete trigger.last;
  }
  return trigger;
}
const withoutDays = (t: TimeTrigger): TimeTrigger => (t.kind === 'cron' ? withExcept(t, []) : t);
/** With these days left out, too. Those that are over on the day `today` are dropped. */
function leavingOut(trigger: TimeTrigger, days: readonly string[], today = ''): TimeTrigger {
  if (trigger.kind !== 'cron') return refuse('only something that repeats leaves days out', 'except');
  const all = [...new Set([...(trigger.except ?? []), ...days.map(oneDay)])].sort();
  const left = all.filter((x) => (x.split('/').at(-1) ?? '') >= today);
  if (left.length > MOST_EXCEPT) refuse(`at most ${MOST_EXCEPT} days can be left out`, 'except');
  return withExcept(trigger, left);
}
const oneDay = (span: string): string => {
  const [from = '', to = from] = span.split('/');
  return from === to ? from : span;
};
/** "Except on holidays" is a wish, and no day of the calendar. */
function withoutHolidays(asked: WhenAsked): { asked: WhenAsked; holidays: boolean } {
  const { except, ...rest } = asked;
  if (except === undefined) return { asked, holidays: false };
  const days = except.filter((x) => x !== HOLIDAYS);
  return {
    asked: { ...rest, ...(days.length === 0 ? {} : { except: days }) },
    holidays: days.length < except.length,
  };
}
const isPaused = (s: Stored): boolean => s.holds.some((h) => h.cause === 'owner');
/** Nobody but the owner asks to be reminded again and again (R-447), or for a real alarm (R-641). */
function onlyAsked(a: Automation, { by, provenance, nagAsked, alarmAsked }: Asked): void {
  const isOwners = (provenance ?? (by === 'owner' ? 'user' : 'bot')) === 'user';
  const { nag, alarm } = reminderParams(a.job?.params ?? {});
  if (nag !== undefined && !isOwners && nagAsked !== true)
    refuse('only the owner can ask to be reminded again and again', 'nag');
  if (alarm === true && by !== 'owner' && alarmAsked !== true)
    refuse('a real alarm is set only in work that the owner ordered', 'alarm');
}

/** Reminders: automations that only code runs, each made, moved and ended without a signature (rules 48 to 52). */
export class Reminders {
  readonly #p: Parts;
  readonly #versions: Versions;
  readonly #holds: Pick<Holds, 'add' | 'end'>;
  readonly #pulse: () => void;
  readonly #rows: () => ReminderRows | null;
  readonly #seen: Seen;
  readonly #canWatch: (r: Reader, space: string, c: Wait) => boolean;
  readonly #alarms: Pick<AlarmDesk, 'asked' | 'words' | 'mayStandOn'> | null;

  constructor(
    p: Parts,
    o: {
      versions: Versions;
      holds: Pick<Holds, 'add' | 'end'>;
      pulse: () => void;
      rows: () => ReminderRows | null;
      seen?: Seen;
      canWatch?: (r: Reader, space: string, c: Wait) => boolean;
      alarms?: Pick<AlarmDesk, 'asked' | 'words' | 'mayStandOn'>;
    },
  ) {
    this.#p = p;
    this.#versions = o.versions;
    this.#holds = o.holds;
    this.#pulse = o.pulse;
    this.#rows = o.rows;
    this.#canWatch = o.canWatch ?? (() => true);
    this.#seen = o.seen ?? (() => undefined);
    this.#alarms = o.alarms ?? null;
  }

  /** What it would be, checked. The same answer decides whether it asks, whose words it is, and what is kept. */
  plan(r: Reader, m: NewReminder & { bot: string }): { a: Automation; when: When } {
    const { asked, holidays } = withoutHolidays(m.when);
    if (m.wait && (asked.at !== undefined || asked.every !== undefined))
      refuse('Choose the condition or the time.', 'wait');
    if (m.wait) checkSignal(r, m.space, m.wait);
    const now = this.#now();
    const end = m.last ?? now + 90 * 86_400_000;
    const missing = m.wait && !this.#canWatch(r, m.space, m.wait) ? m.wait : undefined;
    const fallback =
      missing && 'weather' in missing ? Math.max(now + MINUTE, missing.weather.from) : now + 86_400_000;
    const until = missing ? Math.min(fallback, end) : end;
    const when = this.#when(r, m.wait ? { at: new Date(until).toISOString() } : asked, m.said);
    const auto =
      !m.wait && !m.doneWhen && !m.unless && asked.every === undefined
        ? sentLink(r, m.space, m.text)
        : undefined;
    const extras = this.#extras(r, m, {
      ...(holidays ? { holidays: true as const } : {}),
      ...(auto && this.#canWatch(r, m.space, auto) ? { doneWhen: auto } : {}),
    });
    if (missing) delete extras.wait;
    const source = missing
      ? 'I cannot check whether ' + conditionWords(missing) + ', so I set a reminder for'
      : m.source;
    return {
      a: this.#automation(
        source ? { ...m, source } : m,
        { ...when, ...this.#ends(m.wait ? undefined : m.last, when) },
        extras,
      ),
      when,
    };
  }
  #when(r: Reader, asked: WhenAsked, said?: number): When {
    const now = this.#p.clock.now();
    const when = whenOf(asked, ownerZone(r), said ?? now);
    if (said === undefined || when.trigger.kind !== 'once' || when.trigger.at > now) return when;
    return { trigger: { kind: 'once', at: now + AT_ONCE_MS } };
  }
  /** What was asked for on top of what is there, checked. */
  #extras(r: Reader, m: MoreAsked & { bot: string; space: string }, now: Extras): Extras {
    for (const field of ['doneWhen', 'unless'] as const) {
      const c = m[field];
      if (c === undefined) continue;
      if (!('row' in c)) {
        checkSignal(r, m.space, c);
        continue;
      }
      const rows = this.#rows();
      if (rows === null)
        throw new XinuError('unsupported', 'the trackers cannot be read now', {
          ...{ reason: 'not_ready', field },
        });
      rows.check(r, m.bot, m.space, c, field);
    }
    return {
      ...now,
      ...(m.wait ? { wait: m.wait } : {}),
      ...(m.nag === undefined ? {} : { nag: { mostADay: NAG.mostADay, ...m.nag } }),
      ...(m.doneWhen === undefined ? {} : { doneWhen: m.doneWhen }),
      ...(m.unless === undefined ? {} : { unless: m.unless }),
      ...(m.alarm === undefined ? {} : { alarm: m.alarm }),
      ...(m.readAs === undefined ? {} : { readAs: m.readAs }),
    };
  }
  /** `last` counts with its own minute. */
  readonly #ends = (last: number | undefined, { expiresAt }: When): Pick<When, 'expiresAt'> => {
    if (last === undefined) return {};
    return { expiresAt: Math.min(last + MINUTE, expiresAt ?? Infinity) };
  };
  #automation(
    m: Pick<NewReminder, 'text' | 'space' | 'source' | 'slug'>,
    { trigger, expiresAt }: When,
    extras: Extras,
  ): Automation {
    const text = m.text.trim();
    if (text === '' || text.length > REMINDER_CHARS) refuse(`give a text of 1 to ${REMINDER_CHARS}`, 'text');
    if (holdsSecret(text)) refuse('a password or a code does not belong in a reminder', 'text');
    const every = trigger.kind === 'cron' ? (cronWords(trigger.expr, trigger) ?? trigger.expr) : undefined;
    const slug = m.slug ?? `r-${this.#p.newId('occ').slice('occ_'.length).toLowerCase()}`;
    return {
      ...{ name: titleInShort(text.replaceAll(/\s+/g, ' '), NAME_CHARS), slug, trigger },
      job: {
        runner: REMINDER,
        params: {
          text,
          ...(every === undefined ? {} : { every }),
          ...(m.source === undefined ? {} : { source: m.source.slice(0, 300) }),
          ...(extras as JsonObject),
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
    const { a, when } = this.plan(t, { ...m, bot: from.bot });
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
    onlyAsked(a, from);
    this.#versions.check(t, a, from);
    this.#versions.put(t, a, from, why);
    this.#asksAlarm(t, a, from);
    this.#begins(t, id, a, first);
    this.#keep(t, id, { did: 'made' });
    return this.answer(t, id);
  }
  #asksAlarm(t: Tx, a: Automation, from: Asked): void {
    if (reminderParams(a.job?.params ?? {}).alarm === true) this.#alarms?.asked(t, from);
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
    if (s.enabled && isPaused(s)) return { ...id, line: 'This reminder is paused until you let it go on.' };
    const { wait, source } = reminderParams(a.job?.params ?? {});
    if (wait && s.enabled)
      return {
        bot: s.bot,
        slug: s.slug,
        line:
          'I’ll remind you when ' +
          conditionWords(wait) +
          '.' +
          ('place' in wait ? ' Confirm the address on your phone.' : ''),
      };
    if (nextAt !== null && source?.startsWith('I cannot check whether '))
      return { bot: s.bot, slug: s.slug, line: source + ' ' + timeWords(nextAt, zone) + '.' };
    const line =
      nextAt === null
        ? 'This reminder is over.'
        : a.trigger.kind === 'cron'
          ? `Reminder set: ${whenWords(a.trigger, owner)}. The next is on ${timeWords(nextAt, zone)}.`
          : `Reminder set for ${timeWords(nextAt, zone)}.`;
    const more =
      nextAt === null
        ? []
        : [
            ...extrasWords(reminderParams(a.job?.params ?? {}), a.expiresAt, zone),
            ...this.#alarmWords(r, s, nextAt),
          ];
    return {
      ...{ bot: id.bot, slug: id.slug, line: [line, ...more].join(' ') },
      ...(nextAt === null ? {} : { nextAt }),
    };
  }
  readonly #alarmWords = (r: Reader, s: Stored, nextAt: number | null): string[] => {
    const words = nextAt === null ? null : (this.#alarms?.words(r, s, nextAt) ?? null);
    return words === null ? [] : [words];
  };
  /** The phone that may still sound it as an alarm. It is asleep, or has not answered yet. */
  readonly alarmMayStandOn = (r: Reader, id: AutomationId): string | null =>
    this.#alarms?.mayStandOn(r, id) ?? null;
  /** The next time that it comes, a snooze counted in. What only says again what has come is none. */
  nextAt(r: Reader, s: Stored): number | null {
    if (!s.enabled) return null;
    const waiting = this.#waiting(r, s).filter((o) => nagIn(o.key) === null);
    const times = [s.nextDueAt, ...waiting.map((o) => o.dueAt)].filter((x) => x !== null);
    return times.length === 0 ? null : Math.min(...times);
  }
  /** What it says, and what was done with it last: for a device that rang for it and should not have. */
  about(
    r: Reader,
    s: Stored,
  ): { text: string | null; last: Last['did'] | null; trigger?: Automation['trigger'] } {
    const a = inForce(this.#p, r, s);
    const text = reminderParams(a?.job?.params ?? {}).text;
    return {
      ...(a ? { trigger: a.trigger } : {}),
      text: typeof text === 'string' ? text : null,
      last: this.#last(r, s)?.did ?? null,
    };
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

  /** `shows`: those that whoever reads the list may hear of. */
  list(
    r: Reader,
    bot: string,
    spaces: readonly string[],
    shows: (s: Stored) => boolean = () => true,
  ): Reminder[] {
    return automationsWhere(r, "bot = ? AND enabled = 1 AND substr(slug, 1, 2) = 'r-'", [bot]).flatMap(
      (s) => {
        const a = inForce(this.#p, r, s);
        if (a?.job?.runner !== REMINDER || !spaces.includes(s.space) || !shows(s)) return [];
        const params = reminderParams(a.job.params);
        const { text, every } = params;
        const nextAt = this.nextAt(r, s);
        const tz = a.trigger.kind === 'cron' ? a.trigger.tz : 'owner';
        const more = [
          ...extrasWords(params, endsAt(a, ownerZone(r)), ownerZone(r)),
          ...this.#alarmWords(r, s, nextAt),
        ].join(' ');
        const held = s.holds.map((h) => holdWords(h.cause)).join(' ');
        return [
          {
            ...{ slug: s.slug, text, nextAt: params.wait ? null : nextAt, tz },
            ...(every === undefined ? {} : { every }),
            ...(more === '' ? {} : { more }),
            ...(held === '' ? {} : { held }),
          },
        ];
      },
    );
  }

  // -- What the owner does with one that has come, or that a device holds and that has not come here yet

  /** The firing that this id names. One that the clock has not brought yet is taken out of its hands (rule 49). */
  #firing(t: Tx, s: Stored, a: Automation, firingId: string | undefined, why: string) {
    const named = firingId === undefined ? this.#newest(t, s) : keyIn(s, firingId);
    if (named === null) throw new XinuError('not_found', 'no such firing of this reminder');
    const find = (key: string): Occurrence | undefined =>
      occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [s.bot, s.slug, key])[0];
    // A device may have said it again by itself while nothing here did. That is the same firing.
    const own = find(named);
    const key = own === undefined ? rootOf(named) : named;
    const o = own ?? find(key);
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
    for (const c of this.#cardsOf(t, occurrence))
      t.updateCard(c, { state: 'resolved', resolvedBy: deviceId });
  }
  readonly #cardsOf = (t: Tx, occurrence: string): string[] =>
    t
      .prepare(
        `SELECT c.id FROM cards c JOIN deliveries d ON d.card_id = c.id
         WHERE d.occurrence_id = ? AND c.state = 'open' ORDER BY c.id`,
      )
      .all([occurrence])
      .map((c) => String(c['id']));
  /** All that said this firing again is over with it, and nothing says it once more. */
  #endChain(t: Tx, s: Stored, key: string, deviceId: string | null, reason: string): void {
    for (const o of chainOf(t, s, rootOf(key))) {
      this.#settleCard(t, o.id, deviceId);
      if (o.state === 'due' && nagIn(o.key) !== null) move(this.#p, t, o.id, 'skipped', { reason });
    }
  }
  /** Those that a snooze of this firing planned and that have not come. */
  readonly #snoozes = (t: Tx, s: Stored, occurrence: string): Occurrence[] =>
    this.#waiting(t, s).filter((o) => o.key.startsWith(`z:${occurrence}:`));

  /** One that comes once is over; of one that repeats, this firing is. `deviceId`: null when it was seen to be done. */
  done(t: Tx, id: AutomationId, firingId: string | undefined, deviceId: string | null): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) return this.answer(t, id);
    const f = this.#firing(t, s, a, firingId, 'done');
    this.#settleCard(t, f.id, deviceId);
    this.#endChain(t, s, f.key, deviceId, 'done');
    for (const o of this.#snoozes(t, s, f.id)) move(this.#p, t, o.id, 'skipped', { reason: 'done' });
    const [own] = occurrencesWhere(t, 'id = ?', [f.id]);
    if (own?.state === 'due') move(this.#p, t, f.id, 'skipped', { reason: 'done' });
    // Also one that repeats, when its last time has gone.
    if (a.trigger.kind === 'once' || this.nextAt(t, readStored(t, id)) === null)
      this.#versions.disable(t, id, 'done');
    else announce(t, id);
    this.#keep(t, id, {
      ...{ did: 'over', key: f.key, dueAt: f.dueAt, ahead: f.ahead },
      ...(deviceId === null ? { itself: true } : {}),
    });
    if (deviceId === null) this.#tellDone(t, s, a);
    return this.answer(t, id);
  }

  #tellDone(t: Tx, s: Stored, a: Automation): void {
    const { doneWhen } = reminderParams(a.job?.params ?? {});
    const why = doneWhen === undefined ? '' : `: ${conditionWords(doneWhen)}`;
    this.#seen(t, s, `“${a.name}” is done by itself${why}.`);
  }

  /** It comes again at that time. A second snooze of the same firing moves the first (rule 49). */
  snooze(
    t: Tx,
    id: AutomationId,
    o: { firingId?: string; until: string; deviceId: string; said?: number },
  ): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) gone('this reminder is done');
    this.#wakes(t, s, 'owner');
    const until = snoozeUntil(o.until, ownerZone(t), o.said ?? this.#now());
    const at = o.said === undefined ? until : Math.max(until, this.#now() + AT_ONCE_MS);
    const f = this.#firing(t, s, a, o.firingId, 'snoozed');
    // A snooze of a snooze goes back to the firing that both are of.
    const root = /^z:(.+):\d+$/.exec(f.key)?.[1] ?? f.id;
    this.#settleCard(t, f.id, o.deviceId);
    this.#endChain(t, s, f.key, o.deviceId, 'snoozed');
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
    announce(t, id);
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
    const { text: words, trigger, nag, doneWhen, unless, last, alarm, ...others } = e;
    const { readAs, said: at, without = [], ...rest } = others;
    const { asked, holidays } = withoutHolidays(rest);
    const days = rest.except?.filter((x) => x !== HOLIDAYS);
    const now = reminderParams(a.job?.params ?? {});
    const text = words ?? now.text;
    const isMoved = asked.at !== undefined || asked.every !== undefined || trigger !== undefined;
    if (!isMoved && (asked.tz !== undefined || asked.until !== undefined)) refuse('say when, too', 'at');
    const old = a.trigger as TimeTrigger;
    const clock = trigger ?? (days === undefined ? old : leavingOut(withoutDays(old), days));
    const same: When = {
      trigger: without.includes('last') ? withoutLast(clock) : clock,
      ...(a.expiresAt === undefined || without.includes('last') ? {} : { expiresAt: a.expiresAt }),
    };
    const isNew = asked.at !== undefined || asked.every !== undefined;
    const when = isNew ? this.#when(t, asked, at) : same;
    const kept: Extras = {
      ...(now.wait && !isMoved ? { wait: now.wait } : {}),
      ...(now.nag === undefined || without.includes('nag') ? {} : { nag: now.nag }),
      ...(now.doneWhen === undefined || without.includes('doneWhen') ? {} : { doneWhen: now.doneWhen }),
      ...(now.unless === undefined || without.includes('unless') ? {} : { unless: now.unless }),
      ...(now.alarm === undefined ? {} : { alarm: now.alarm }),
      ...(now.holidays === undefined && !holidays ? {} : { holidays: true }),
      // What code took the old time from says nothing of a new one.
      ...(now.readAs === undefined || isMoved ? {} : { readAs: now.readAs }),
    };
    const more = {
      ...(nag === undefined ? {} : { nag }),
      ...(doneWhen === undefined ? {} : { doneWhen }),
      ...(unless === undefined ? {} : { unless }),
      ...(alarm === undefined ? {} : { alarm }),
      ...(readAs === undefined ? {} : { readAs }),
    };
    const extras = this.#extras(t, { ...more, bot: s.bot, space: s.space }, kept);
    const about = { space: s.space, text, slug: s.slug };
    const next = this.#automation(about, { ...when, ...this.#ends(last, when) }, extras);
    onlyAsked(next, from);
    this.#revise(t, { s, a, next }, from, isMoved ? when : null);
    if (alarm === true) this.#asksAlarm(t, next, from);
    return this.answer(t, id);
  }
  /**
   * Puts another version in force and keeps the way back. `when`: it was given another time, so what has come or waits is over
   * with the old one. Without it only the clock goes on, from now.
   */
  #revise(
    t: Tx,
    { s, a, next }: { s: Stored; a: Automation; next: Automation },
    from: Asked,
    when: When | null,
  ): void {
    const before = s.nextDueAt === null || s.nextKey === null ? null : { at: s.nextDueAt, key: s.nextKey };
    const waiting = this.#waiting(t, s).map((o) => o.id);
    // Only another time is judged as one: that of a reminder that has come is over.
    if (when !== null) this.#versions.check(t, next, from);
    this.#versions.put(t, next, from, s.authority ?? { by: 'free' });
    if (when !== null) {
      if (!s.enabled) this.#versions.enableAgain(t, s, readStored(t, s).approvedDigest ?? '');
      skipWaiting(this.#p, t, s, 'edited');
      this.#settleAll(t, s, from.deviceId ?? null);
      this.#begins(t, s, next, when);
    } else if (s.enabled && a.trigger.kind === 'cron') {
      const now = this.#p.clock.now();
      // What is due in this very moment is not lost by a change of something else.
      const after = s.nextDueAt === null ? now : Math.min(now, s.nextDueAt - 1);
      setNext(t, s, next, nextFiring(next.trigger as TimeTrigger, ownerZone(t), after));
    }
    this.#keep(t, s, { did: 'edited', before: automationText(a), next: before, waiting });
    this.#pulse();
  }

  // -- Days that are left out, and a pause (R-496)

  /**
   * "Not next week": one that repeats leaves out every time in the span, and what has come in it is over. A single one that
   * lies in it moves by as many days.
   */
  skip(t: Tx, id: AutomationId, span: { from: string; to: string }, from: Asked): ReminderAnswer {
    if (!isDay(span.from) || !isDay(span.to) || span.from > span.to)
      refuse('give the first and the last day, such as 2027-01-18', 'skip');
    const { s, a } = this.#read(t, id);
    if (!s.enabled) gone('this reminder is done');
    const trigger = a.trigger as TimeTrigger;
    const zone = zoneOf(trigger, ownerZone(t));
    const isIn = (at: number): boolean => dayIn(at, zone) >= span.from && dayIn(at, zone) <= span.to;
    const came = this.#open(t, s).filter((o) => isIn(o.dueAt));
    if (trigger.kind === 'once') {
      const days = Temporal.PlainDate.from(span.from).until(span.to).days + 1;
      const later = (at: number): string =>
        Temporal.Instant.fromEpochMilliseconds(at)
          .toZonedDateTimeISO(zone)
          .toPlainDateTime()
          .add({ days })
          .toString({ smallestUnit: 'minute' });
      const [open] = came;
      if (open !== undefined && from.deviceId !== undefined)
        return this.snooze(t, id, {
          ...{ firingId: firingIdOf(s, open.key), until: later(open.dueAt), deviceId: from.deviceId },
        });
      const at = this.nextAt(t, s);
      if (at === null || !isIn(at))
        throw new XinuError('conflict', 'it does not come on those days', { reason: 'not_then' });
      return this.edit(t, id, { at: later(at) }, from);
    }
    const next = {
      ...a,
      trigger: leavingOut(trigger, [`${span.from}/${span.to}`], dayIn(this.#now(), zone)),
    };
    for (const o of came) {
      this.#settleCard(t, o.id, from.deviceId ?? null);
      this.#endChain(t, s, o.key, from.deviceId ?? null, 'left_out');
    }
    this.#revise(t, { s, a, next }, from, null);
    for (const o of this.#waiting(t, s))
      if (isIn(o.dueAt)) move(this.#p, t, o.id, 'skipped', { reason: 'left_out' });
    return this.answer(t, id);
  }
  readonly #now = (): number => this.#p.clock.now();
  /** The firings whose card waits for an answer. */
  readonly #open = (r: Reader, id: AutomationId): Occurrence[] =>
    occurrencesWhere(
      r,
      `bot = ? AND automation = ? AND EXISTS (SELECT 1 FROM deliveries d JOIN cards c ON c.id = d.card_id
         WHERE d.occurrence_id = occurrences.id AND c.state = 'open')`,
      [id.bot, id.slug],
      'due_at DESC, id DESC',
    );

  /** It fires nothing until it is let go on, or until that day. */
  pause(t: Tx, id: AutomationId, { until }: { until?: string }, from: Asked): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) gone('this reminder is done');
    if (until !== undefined) {
      const trigger = a.trigger as TimeTrigger;
      const today = dayIn(this.#now(), zoneOf(trigger, ownerZone(t)));
      if (!isDay(until)) refuse('give the day on which it goes on, such as 2027-01-22', 'until');
      if (until <= today) refuse('that day is over', 'until');
      if (trigger.kind === 'once')
        throw new XinuError('unsupported', 'one that comes once is moved to another time instead', {
          reason: 'comes_once',
        });
      const to = Temporal.PlainDate.from(until).subtract({ days: 1 }).toString();
      const next = { ...a, trigger: leavingOut(trigger, [`${today}/${to}`], today) };
      this.#revise(t, { s, a, next }, from, null);
      for (const o of this.#waiting(t, s))
        if (dayIn(o.dueAt, zoneOf(trigger, ownerZone(t))) <= to)
          move(this.#p, t, o.id, 'skipped', { reason: 'paused' });
      return this.answer(t, id);
    }
    if (isPaused(s)) return this.answer(t, id);
    this.#holds.add(t, s, 'owner');
    this.#keep(t, id, { did: 'paused' });
    return this.answer(t, id);
  }
  /** It goes on from its next time. What was missed is not made up for. */
  resume(t: Tx, id: AutomationId, from: Asked): ReminderAnswer {
    const { s, a } = this.#read(t, id);
    if (!s.enabled) gone('this reminder is done');
    this.#wakes(t, s, 'owner');
    const trigger = a.trigger as TimeTrigger;
    const today = dayIn(this.#now(), zoneOf(trigger, ownerZone(t)));
    if (!isPaused(s)) {
      const left = trigger.kind === 'cron' ? trigger.except?.filter((x) => !isOn(x, today)) : undefined;
      if (trigger.kind === 'cron' && left !== undefined && left.length !== trigger.except?.length)
        this.#revise(t, { s, a, next: { ...a, trigger: withExcept(trigger, left) } }, from, null);
      return this.answer(t, id);
    }
    const next = s.nextDueAt === null || s.nextKey === null ? null : { at: s.nextDueAt, key: s.nextKey };
    const missed = this.#waiting(t, s).filter((o) => o.dueAt <= this.#now());
    for (const o of missed) move(this.#p, t, o.id, 'skipped', { reason: 'paused' });
    if (next !== null && next.at <= this.#now())
      setNext(t, s, a, nextFiring(trigger, ownerZone(t), this.#now()));
    this.#holds.end(t, s, 'owner');
    this.#keep(t, id, { did: 'resumed', next, waiting: missed.map((o) => o.id) });
    // A single one whose time went by while it was paused has nothing left to come.
    if (this.nextAt(t, readStored(t, id)) === null && this.#open(t, s).length === 0)
      this.#versions.disable(t, id, 'over');
    this.#pulse();
    return this.answer(t, id);
  }

  // -- What code sees to by itself

  /** Whether it comes, asked in the transaction that would bring it. Null: nothing here speaks against it. */
  before(t: Tx, o: Occurrence): BeforeReminder | null {
    const { s, a } = this.#read(t, o);
    const { doneWhen, unless, wait } = reminderParams(a.job?.params ?? {});
    if (wait) {
      this.#versions.disable(t, s, 'over');
      this.#seen(t, s, 'Still waiting for ' + a.name + '. The time you gave it has passed.');
      return 'skip';
    }
    if (this.isTrue(t, s, doneWhen) === true) {
      this.done(t, s, firingIdOf(s, o.key), null);
      return 'skip';
    }
    if (unless === undefined || isAnyway(rootOf(o.key))) return null;
    const checked = this.isTrue(t, s, unless);
    if (checked === null && nagIn(o.key) === null)
      this.#seen(t, s, 'I could not check whether ' + conditionWords(unless) + '. The reminder still comes.');
    if (checked !== true) return null;
    this.#endChain(t, s, o.key, null, 'not_now');
    if (this.nextAt(t, readStored(t, s)) === null) this.#versions.disable(t, s, 'not_now');
    // Of one that has come once the owner knows, so nothing is said when it is not said again.
    if (nagIn(o.key) === null)
      this.#seen(t, s, `“${a.name}” does not come this time: ${conditionWords(unless)}.`, {
        ...{ label: 'Remind me anyway', change: { anyway: true }, about: firingIdOf(s, o.key) },
      });
    return 'skip';
  }
  /** One that its condition kept away comes now after all, whatever the row says. */
  anyway(t: Tx, id: AutomationId, firingId: string): ReminderAnswer {
    const { s } = this.#read(t, id);
    const key = keyIn(s, firingId);
    const find = (k: string): Occurrence | undefined =>
      occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [s.bot, s.slug, k])[0];
    const left = key === null ? undefined : find(key);
    if (key === null || left === undefined)
      throw new XinuError('not_found', 'no such firing of this reminder');
    if (left.state !== 'skipped' || left.reason !== 'not_now' || find(anywayKey(key)) !== undefined)
      return gone('nothing kept this one away, or it has come since');
    if (this.#last(t, s)?.did === 'removed') return gone('this reminder is done');
    // The last one of all was over with it.
    if (!s.enabled) this.#again(t, s);
    fire(this.#p, t, s, { key: anywayKey(key), dueAt: this.#now(), labels: s.labels });
    announce(t, id);
    this.#pulse();
    return this.answer(t, id);
  }
  readonly isTrue = (r: Reader, s: Stored, c: Condition | undefined): boolean | null => {
    if (c === undefined) return false;
    if ('row' in c) return this.#rows()?.holds(r, s.bot, c) ?? null;
    return knownSignal(r, s, c, this.#p.store(), this.#now());
  };
  /** Most reminders have no source to check. Cache only this fact, never the reminder text. */
  readonly #simple = new Set<string>();
  watch(r: Reader, s: Stored): Extras | null {
    if (this.#simple.has(s.fileSha)) return null;
    const a = inForce(this.#p, r, s);
    if (a?.job?.runner !== REMINDER) return null;
    const params = reminderParams(a.job.params);
    if (params.wait || [params.doneWhen, params.unless].some((c) => c && !('row' in c))) return params;
    if (this.#simple.size >= 1000) this.#simple.clear();
    this.#simple.add(s.fileSha);
    return null;
  }
  reached(t: Tx, s: Stored): void {
    this.edit(
      t,
      s,
      { at: new Date(this.#now() + AT_ONCE_MS).toISOString() },
      { bot: s.bot, by: 'owner', given: s.addresses, labels: s.labels },
    );
    this.#pulse();
  }

  /** It has come. An older card of the same firing gives way to this one, and the next time to say it again is written. */
  came(t: Tx, o: Occurrence): void {
    const { s, a } = this.#read(t, o);
    const { nag } = reminderParams(a.job?.params ?? {});
    if (nag === undefined) return;
    const root = rootOf(o.key);
    for (const w of this.#waiting(t, s))
      if (nagIn(w.key) !== null) move(this.#p, t, w.id, 'skipped', { reason: 'newer' });
    const chain = chainOf(t, s, root);
    for (const older of chain) if (older.id !== o.id) this.#supersede(t, older.id);
    const came = chain.filter((x) => x.state === 'done').map((x) => x.dueAt);
    const isLate = this.#now() - o.dueAt > LATE_MS;
    const [next] = nagsAfter(t, a, nag, {
      ...{ root, came, n: nagIn(o.key)?.n ?? 0, after: isLate ? this.#now() : o.dueAt },
    });
    if (next === undefined) return;
    fire(this.#p, t, s, { key: next.key, dueAt: next.at, labels: s.labels });
  }
  #supersede(t: Tx, occurrence: string): void {
    for (const c of this.#cardsOf(t, occurrence)) t.updateCard(c, { state: 'superseded' });
  }

  /** The condition of one that is done by itself has come true. Null: nothing of it was open. */
  seenDone(t: Tx, id: AutomationId): ReminderAnswer | null {
    const { s, a } = this.#read(t, id);
    if (!s.enabled || this.isTrue(t, s, reminderParams(a.job?.params ?? {}).doneWhen) !== true) return null;
    if (a.trigger.kind === 'once') return this.done(t, s, undefined, null);
    const [open] = this.#open(t, s);
    return open === undefined ? null : this.done(t, s, firingIdOf(s, open.key), null);
  }

  /**
   * A row of this tracker is another now. What waited for it is done, and what a device holds of the others may be old: it
   * hears of them as if they had been changed.
   */
  rowChanged({ space, tracker }: { space: string; tracker: string }): void {
    const store = this.#p.store();
    const isOf = (c: Condition | undefined): boolean =>
      c !== undefined && 'row' in c && c.row.space === space && c.row.tracker === tracker;
    const all = store.readTx((r) =>
      automationsWhere(r, "enabled = 1 AND space = ? AND substr(slug, 1, 2) = 'r-'", [space]).flatMap((s) => {
        const { doneWhen, unless } = reminderParams(inForce(this.#p, r, s)?.job?.params ?? {});
        return isOf(doneWhen) || isOf(unless) ? [{ s, isWaiting: isOf(doneWhen) }] : [];
      }),
    );
    for (const { s, isWaiting } of all)
      store.tx((t) => {
        if (!isWaiting || this.seenDone(t, s) === null) announce(t, s);
      });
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
        if (last.itself === true) this.#withoutDoneWhen(t, s, a, from);
        this.#comesBack(t, readStored(t, id), a, last);
        break;
      case 'paused':
        this.#holds.end(t, s, 'owner');
        break;
      case 'resumed':
        if (!s.enabled) this.#versions.enableAgain(t, s, s.approvedDigest ?? '');
        this.#holds.add(t, s, 'owner');
        this.#giveBack(t, last.waiting);
        setNext(t, s, a, last.next === null ? null : { ...last.next, zone: ownerZone(t) });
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
    announce(t, id);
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
  /** The row says still what it said, so it would be done again at once. The owner's word counts. */
  #withoutDoneWhen(t: Tx, s: Stored, a: Automation, from: Asked): void {
    const params = { ...a.job?.params };
    delete params['doneWhen'];
    const next = { ...a, job: { runner: REMINDER, params } };
    this.#versions.put(t, next, { ...from, provenance: a.provenance }, s.authority ?? { by: 'free' });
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
  #last(r: Reader, id: AutomationId): Last | null {
    const row = r
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([`aut:${id.bot}/${id.slug}`, UNDO]);
    return row === undefined ? null : (JSON.parse(String(row['position'])) as Last);
  }
  #take(t: Tx, id: AutomationId): Last | null {
    const last = this.#last(t, id);
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([
      ...[`aut:${id.bot}/${id.slug}`, UNDO],
    ]);
    return last;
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
