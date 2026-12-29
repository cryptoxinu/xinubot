import type {
  AlarmClear,
  AlarmOrder,
  AlarmOrders,
  AlarmPhone,
  AlarmReport,
  AlarmSettings,
  AlarmStateRequest,
  AlarmView,
  UpcomingFiring,
} from '@xinu/proto';
import {
  audienceOfRun,
  audienceOfThreads,
  isSameAudience,
  mayHear,
} from '../engine/automation-visibility.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { Visibility } from '../gateway/private.ts';
import type { Tx } from '../store/index.ts';
import { type AlarmRow, BARE, alarmsWhere, isAnswered, putAlarm, soundOf } from './alarm-rows.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import type { ReminderRows } from './reminder-form.ts';
import { REMINDER, firingIdOf, reminderOf, reminderParams } from './reminder-job.ts';
import { type Stored, announce, audienceOf, automationsWhere, findAutomation, talkOf } from './rows.ts';
import { revOf, upcoming } from './upcoming.ts';
import type { Asked } from './versions.ts';

/**
 * The row of `owner_state`: whether the owner wants real alarms at all, on which phone, and for which kinds. A kind that was
 * said in a private talk is under the name of that talk behind it, where no other device reads it.
 */
export const ALARMS = 'alarms';
/** The phone does not let the app set alarms, or its system did not take one. */
export const ALARM_REFUSED = 'alarm_refused';

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;
/** A phone answers within seconds. After this nobody knows what stands there. */
const ANSWER_MS = MINUTE;
/** What the system of the phone did not take is tried again after this, and not more often. */
const AGAIN_MS = 15 * MINUTE;
const MOST_TRIES = 3;
/** An alarm may still sound for so long, and one that was answered elsewhere is worth stopping. */
const SOUNDS_MS = 60 * MINUTE;
/** So far ahead and so many at once. The system of a phone has a limit that Apple does not name. */
const [DAYS, MOST] = [14, 24];
const ALL = 1000;
const MOST_KINDS = 20;
const KIND_CHARS = 40;

type Can = AlarmStateRequest['can'];
/** What a phone said last. */
type Said = {
  n: number;
  can: Can;
  /** That it does not let us was said to all devices, or only to the one that has the private reminders. */
  isTold?: boolean;
  isToldAlone?: boolean;
};
interface Wish {
  /** Null: the owner has never asked for one, nor said no. */
  on: boolean | null;
  phone?: string;
  kinds: string[];
}
/** The kinds of the owner, and those that count only for what is private to one device. */
interface Kinds {
  all: readonly string[];
  alone: (deviceId: string) => readonly string[];
}
/** The kinds of one private talk. */
interface OwnKinds {
  threadId: string;
  kinds: string[];
}
interface Phone {
  id: string;
  name: string;
}
/** A firing that is to be an alarm: its words and its time as a digest, and when it is. */
type Wanted = Pick<UpcomingFiring, 'rev' | 'at'>;

/** A firing with the words and the time with which it comes. */
export type Firing = { firingId: string; text: string; dueAt: number };

/** What the part that sends asks about the alarms of reminders. */
export interface Alarms {
  /** The phone that sounds it by itself, so that everything else shows it without a sound. */
  speaker(r: Reader, firing: Firing): string | null;
  /**
   * Of the phone that was asked for an alarm with these words at this time: the number of that very command, and whether it has
   * said that it rang. Null when the phone was not given it, whatever it was given for the same firing before.
   */
  of(r: Reader, deviceId: string, firing: Firing): { number: number; isOver: boolean } | null;
  /** Whether that phone has something to do or to say: since when, and until when that is of use. */
  waits(r: Reader, deviceId: string): { since: number; until: number } | null;
}
declare module '../host.ts' {
  interface PortMap {
    alarms: Alarms;
  }
}

const stemsOf = (text: string): string[] =>
  (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
const isSameKind = (one: string, other: string): boolean =>
  stemsOf(one).join(' ') === stemsOf(other).join(' ');
/** "Flights" is the kind of "Flight to Rome". */
function isOfKind(text: string, kind: string): boolean {
  const [whole, part] = [stemsOf(text), stemsOf(kind)];
  return part.length > 0 && whole.some((_, i) => part.every((w, n) => whole[i + n] === w));
}
const isStanding = (h: AlarmReport | undefined): h is AlarmReport =>
  h?.state === 'setting' || h?.state === 'set';
/** In these states of its row it can be that the alarm sounds, once its time has come. */
const MAY_SOUND = "'reserved', 'asked', 'unknown', 'set'";
const isOver = (state: string): state is 'rang' | 'stopped' => state === 'rang' || state === 'stopped';

/** The routine that this work belongs to, when the owner signed the version in force: that is an order of theirs too. */
export function signedRoutine(r: Reader, runId: string): Stored | null {
  const s = routineOf(r, runId)?.s;
  return s?.authority?.by === 'signed' ? s : null;
}
/** With the thread that it works in. */
function routineOf(r: Reader, runId: string): { s: Stored; threadId: string } | null {
  const root = r
    .prepare(
      `SELECT bot, automation, thread_id FROM runs
       WHERE id = (SELECT root_id FROM runs WHERE id = ?) AND automation IS NOT NULL`,
    )
    .get([runId]);
  if (root === undefined) return null;
  const s = findAutomation(r, { bot: String(root['bot']), slug: String(root['automation']) });
  return s === null ? null : { s, threadId: String(root['thread_id']) };
}

/**
 * R-641: a reminder that the owner names sounds as a real alarm, on exactly one phone. The row that names the phone is
 * written first. The usual reminder stands on every device until that phone has said that this alarm is set, and again as
 * soon as it is in doubt: two sounds do less harm than none. Each phone has one row of numbers for its commands that
 * only rises, a cancellation takes one too, and so what comes late is known as old, here and on the phone.
 */
export class AlarmDesk implements Alarms {
  readonly #p: Parts;
  readonly #rows: () => ReminderRows | null;

  constructor(p: Parts, rows: () => ReminderRows | null) {
    this.#p = p;
    this.#rows = rows;
  }

  // -- What the owner wants

  /** Also what this very transaction has written. */
  #wish(): Wish {
    const v = this.#p.store().ownerState({ key: ALARMS })[0]?.value as Partial<Wish> | null | undefined;
    return {
      on: v?.on ?? null,
      kinds: v?.kinds ?? [],
      ...(v?.phone === undefined ? {} : { phone: v.phone }),
    };
  }
  readonly #phones = (r: Reader): Phone[] =>
    r
      .prepare(
        `SELECT id, name FROM devices WHERE kind = 'phone' AND ${IN_HAND} ORDER BY last_seen_at DESC, id`,
      )
      .all()
      .map((d) => ({ id: String(d['id']), name: String(d['name']) }));
  /** The one that the owner chose, else the one that was here last. */
  #phone(r: Reader, w: Wish): Phone | null {
    const all = this.#phones(r);
    return all.find((d) => d.id === w.phone) ?? all[0] ?? null;
  }
  #keep(t: Tx, w: Wish, deviceId: string): void {
    t.putState({ key: ALARMS, deviceId, value: { ...w } });
  }
  /** What was said in the talks that only this device sees. */
  readonly #ownKinds = (r: Reader, deviceId: string): OwnKinds[] =>
    r
      .prepare('SELECT id FROM threads WHERE private_to = ? ORDER BY id')
      .all([deviceId])
      .flatMap(({ id }) => {
        const threadId = String(id);
        const [row] = this.#p.store().ownerState({ key: `${ALARMS}:${threadId}` });
        const kinds = (row?.value as Partial<OwnKinds> | null | undefined)?.kinds ?? [];
        return kinds.length === 0 ? [] : [{ threadId, kinds }];
      });
  #keepOwn(t: Tx, { threadId, kinds }: OwnKinds, deviceId: string): void {
    const value = kinds.length === 0 ? null : { kinds };
    t.putState({ key: `${ALARMS}:${threadId}`, deviceId, value });
  }

  /** The owner asked for an alarm. The first time that switches them on, on the phone that they asked from (point 1). */
  asked(t: Tx, from: Pick<Asked, 'deviceId' | 'runId'>): void {
    const w = this.#wish();
    if (w.on !== null) return;
    const by = this.#askedFrom(t, from);
    if (by !== null) this.#keep(t, { ...w, ...this.#ifPhone(t, by), on: true }, by);
  }
  readonly #askedFrom = (r: Reader, { deviceId, runId }: Pick<Asked, 'deviceId' | 'runId'>): string | null =>
    deviceId ?? this.#saidIn(r, runId ?? '')?.deviceId ?? null;
  /** Where the owner said what this run answers, or the one that gave it its work. A routine has the phone that signed it. */
  #saidIn(r: Reader, runId: string): { deviceId: string; threadId: string } | null {
    const row = r
      .prepare(
        `SELECT device_id, thread_id FROM messages WHERE role = 'owner'
           AND run_id IN (?1, (SELECT root_id FROM runs WHERE id = ?1)) ORDER BY run_id = ?1 DESC, n DESC LIMIT 1`,
      )
      .get([runId]);
    const deviceId = row?.['device_id'];
    if (typeof deviceId === 'string') return { deviceId, threadId: String(row?.['thread_id']) };
    const its = routineOf(r, runId);
    const by = its === null ? null : this.#signerOf(r, its.s);
    return its === null || by === null
      ? null
      : { deviceId: by, threadId: its.s.originThread ?? its.threadId };
  }
  /** The device whose key signed it. Without one, the phone that was here last. */
  #signerOf(r: Reader, { authority }: Stored): string | null {
    const keyId = authority?.by === 'signed' ? authority.keyId : undefined;
    const row = r.prepare('SELECT device_id FROM approval_keys WHERE key_id = ?').get([keyId ?? '']);
    const deviceId = row?.['device_id'];
    return typeof deviceId === 'string' ? deviceId : (this.#phones(r)[0]?.id ?? null);
  }
  readonly #ifPhone = (r: Reader, deviceId: string): { phone?: string } =>
    this.#phones(r).some((d) => d.id === deviceId) ? { phone: deviceId } : {};

  /** `kinds`: all that this device sees. */
  change(t: Tx, c: { on?: boolean; phone?: string; kinds?: readonly string[] }, deviceId: string) {
    const w = this.#wish();
    if (c.phone !== undefined && !this.#phones(t).some((d) => d.id === c.phone))
      throw new XinuError('invalid_argument', 'this is no iPhone of yours', { field: 'phone' });
    const own = this.#ownKinds(t, deviceId);
    const ofOwn = own.flatMap((o) => o.kinds).filter((k) => !w.kinds.includes(k));
    const kinds = [...new Set((c.kinds ?? [...w.kinds, ...ofOwn]).map((k) => k.trim()))].filter(
      (k) => stemsOf(k).length > 0,
    );
    if (kinds.length > MOST_KINDS || kinds.some((k) => k.length > KIND_CHARS))
      throw new XinuError('invalid_argument', `at most ${MOST_KINDS} kinds of ${KIND_CHARS} letters`, {
        field: 'kinds',
      });
    // What was said in a private talk stays with it, so no other device reads it in the list of all.
    for (const o of own) {
      const left = o.kinds.filter((k) => kinds.includes(k));
      if (left.length < o.kinds.length) this.#keepOwn(t, { ...o, kinds: left }, deviceId);
    }
    this.#keep(
      t,
      {
        ...w,
        ...(w.on === null && c.on === true ? this.#ifPhone(t, deviceId) : {}),
        ...(c.on === undefined ? {} : { on: c.on }),
        ...(c.phone === undefined ? {} : { phone: c.phone }),
        kinds: kinds.filter((k) => !ofOwn.includes(k)),
      },
      deviceId,
    );
    this.look(t);
    return this.settings(t, deviceId);
  }
  /**
   * "Flights always with an alarm", and its end. Said in a private talk it counts for what is private to that device, and
   * only there it is kept and shown. The answer: the kinds of which this very talk may hear, and whether anything is new.
   */
  kind(
    t: Tx,
    kind: string,
    isOne: boolean,
    { runId }: { runId: string },
  ): { kinds: string[]; isChanged: boolean } {
    const said = this.#saidIn(t, runId);
    const its = audienceOfRun(t, runId);
    if (said === null || !isSameAudience(audienceOfThreads(t, [said.threadId]), its))
      throw new XinuError('conflict', 'nobody asked for it in this chat');
    const { deviceId, threadId } = said;
    const isPrivate = its !== 'space';
    const all = this.settings(t, deviceId).kinds;
    const others = all.filter((k) => !isSameKind(k, kind));
    const heardOf = (): string[] => (isPrivate ? this.settings(t, deviceId).kinds : this.#wish().kinds);
    const before = heardOf().some((k) => isSameKind(k, kind));
    if (isOne) this.asked(t, { runId });
    if (!isOne) this.change(t, { kinds: others }, deviceId);
    else if (isPrivate) {
      const own = this.#ownKinds(t, deviceId).find((o) => o.threadId === threadId)?.kinds ?? [];
      if (others.length === all.length)
        this.#keepOwn(t, { threadId, kinds: [...own, kind.trim()] }, deviceId);
      this.change(t, { kinds: this.settings(t, deviceId).kinds }, deviceId);
    } else {
      // Now it is said to all, so it is private no more.
      for (const o of this.#ownKinds(t, deviceId))
        if (o.kinds.some((k) => isSameKind(k, kind)))
          this.#keepOwn(t, { ...o, kinds: o.kinds.filter((k) => !isSameKind(k, kind)) }, deviceId);
      this.change(t, { kinds: [...others, kind] }, deviceId);
    }
    return { kinds: heardOf(), isChanged: before !== isOne };
  }
  /** As this device may see them. */
  settings(r: Reader, deviceId: string): AlarmSettings {
    const { on, phone, kinds } = this.#wish();
    const own = this.#ownKinds(r, deviceId).flatMap((o) => o.kinds);
    return {
      on: on === true,
      kinds: [...new Set([...kinds, ...own])],
      ...(phone === undefined ? {} : { phone }),
    };
  }

  /**
   * Whether this reminder is to be an alarm. Of a kind only the owner's own reminders are one: what a bot has put into words
   * while it read something from outside is never an alarm (point 2).
   */
  isWanted(r: Reader, s: Stored, kinds = this.#kinds(r, this.#wish())): boolean {
    return this.#isNamed(r, s, kinds) && !this.#isChecked(r, s);
  }
  /**
   * It does not come when something is so. Only the Mac can look at that, at the time itself, and an alarm would ring before
   * anybody knows, or later than the time that is shown. So it stays a usual reminder.
   */
  readonly #isChecked = (r: Reader, s: Stored): boolean =>
    reminderParams(inForce(this.#p, r, s)?.job?.params ?? {}).unless !== undefined;
  #isNamed(r: Reader, s: Stored, kinds: Kinds): boolean {
    const a = inForce(this.#p, r, s);
    if (a?.job?.runner !== REMINDER) return false;
    const { alarm, text } = reminderParams(a.job.params);
    if (alarm !== undefined || s.provenance !== 'user') return alarm === true;
    // No reminder of all devices shows that a private talk has kinds of its own.
    const its = audienceOf(r, s);
    const own = typeof its === 'string' ? [] : kinds.alone(its.device);
    return [...kinds.all, ...own].some((k) => isOfKind(text, k));
  }
  /** Read once for each device, however many reminders are looked at. */
  #kinds(r: Reader, w: Wish): Kinds {
    const read = new Map<string, readonly string[]>();
    const alone = (deviceId: string): readonly string[] => {
      const own = read.get(deviceId) ?? this.#ownKinds(r, deviceId).flatMap((o) => o.kinds);
      read.set(deviceId, own);
      return own;
    };
    return { all: w.kinds, alone };
  }

  // -- What stands, and what is to be asked

  /** The next number of this phone. No number of it comes twice, whatever becomes of the alarms. */
  #next(t: Tx, deviceId: string): number {
    const n = this.#highest(t, deviceId) + 1;
    writeMeta(t, `alarm_command:${deviceId}`, n, this.#p.clock.now());
    return n;
  }
  readonly #highest = (r: Reader, deviceId: string): number =>
    readMeta<number>(r, `alarm_command:${deviceId}`, 0);
  #said(r: Reader, deviceId: string): Said | null {
    return readMeta<Said | null>(r, `alarms_said:${deviceId}`, null);
  }
  #wanted(r: Reader, w: Wish, phone: Phone): Map<string, Wanted> {
    const kinds = this.#kinds(r, w);
    const mine = automationsWhere(r, "enabled = 1 AND substr(slug, 1, 2) = 'r-'").filter((s) =>
      this.isWanted(r, s, kinds),
    );
    if (mine.length === 0) return new Map();
    const seen = new Visibility(r, phone.id);
    const all = upcoming(this.#p, r, {
      ...{ limit: ALL, days: DAYS, rows: this.#rows(), sees: (id) => seen.thread(id) },
      of: new Set(mine.map((s) => `${s.bot}/${s.slug}`)),
    });
    // What only says a firing again is no alarm of its own. The nearest come first, and only so many have a place.
    const own = all.filter((f) => f.nags === undefined).slice(0, MOST);
    return new Map(own.map((f) => [f.firingId, { rev: f.rev, at: f.at }]));
  }

  /**
   * Brings the rows in line with the reminders as they are: a new firing reserves its phone, one that changed gets a new
   * number, and one that is wanted no more has to go from the phone. It asks nobody. Who was changed is announced.
   */
  look(t: Tx): void {
    const now = this.#p.clock.now();
    const w = this.#wish();
    const phone = w.on === true ? this.#phone(t, w) : null;
    t.prepare('DELETE FROM alarms WHERE due_at < ?').run([now - DAY_MS]);
    t.prepare("UPDATE alarms SET state = 'unknown', at = ?1 WHERE state = 'asked' AND at <= ?2").run([
      ...[now, now - ANSWER_MS],
    ]);
    const wanted = phone === null ? new Map<string, Wanted>() : this.#wanted(t, w, phone);
    const own = new Set(this.#phones(t).map((d) => d.id));
    const changed: string[] = [];
    const put = (a: AlarmRow): void => {
      putAlarm(t, { ...a, at: now }, now);
      changed.push(a.firingId);
    };
    // It may sound at this moment. Answered on another device, it is to stop.
    for (const a of alarmsWhere(t, `is_wanted = 1 AND sent > 0 AND due_at <= ? AND state IN (${MAY_SOUND})`, [
      now,
    ]))
      if (isAnswered(t, a.firingId)) put({ ...a, isWanted: false, command: this.#next(t, a.deviceId) });
    const rows = alarmsWhere(t, 'due_at > ?', [now]);
    for (const a of rows) {
      const is = wanted.get(a.firingId);
      const mayStand = a.sent > 0 && a.state !== 'gone' && own.has(a.deviceId);
      const isElsewhere = a.deviceId !== phone?.id;
      if (is === undefined || (isElsewhere && mayStand)) {
        // Of a phone that is not the owner's any more nobody waits for a word.
        if (a.isWanted)
          put({
            ...{ ...a, isWanted: false, command: this.#next(t, a.deviceId) },
            state: mayStand ? a.state : 'gone',
          });
        else if (!mayStand && a.state !== 'gone') put({ ...a, state: 'gone' });
        continue;
      }
      if (phone !== null && (isElsewhere || a.rev !== is.rev || !a.isWanted || a.state === 'gone'))
        put({
          ...{
            firingId: a.firingId,
            command: this.#next(t, phone.id),
            deviceId: phone.id,
            state: 'reserved',
          },
          ...{
            at: now,
            rev: is.rev,
            dueAt: is.at,
            isWanted: true,
            sent: mayStand ? a.sent : 0,
            reason: null,
            tries: 0,
          },
        });
    }
    const there = new Set(rows.map((a) => a.firingId));
    for (const [firingId, { rev, at }] of wanted) {
      if (phone === null) break;
      if (there.has(firingId)) continue;
      put({
        ...{
          firingId,
          command: this.#next(t, phone.id),
          deviceId: phone.id,
          state: 'reserved',
          at: now,
          rev,
        },
        ...{ dueAt: at, isWanted: true, sent: 0, reason: null, tries: 0 },
      });
    }
    this.#tell(t, changed);
  }
  /** Its reminder is read again by every app, so that each takes up or gives up its notice. */
  #tell(t: Tx, firingIds: readonly string[]): void {
    const ids = new Map(
      firingIds.flatMap((x) => {
        const id = reminderOf(x);
        return id === null ? [] : [[`${id.bot}/${id.slug}`, id] as const];
      }),
    );
    for (const id of ids.values()) if (findAutomation(t, id) !== null) announce(t, id);
  }

  /** At a start: what was asked may have been answered while nobody listened. */
  begin(t: Tx): void {
    t.prepare("UPDATE alarms SET state = 'unknown', at = ? WHERE state = 'asked'").run([this.#p.clock.now()]);
    this.look(t);
  }

  /** The app may be gone from there, and its alarms with it. Until it speaks again the usual reminder stands. */
  doubt(t: Tx, deviceId: string): void {
    const now = this.#p.clock.now();
    const all = alarmsWhere(t, "device_id = ? AND state = 'set' AND due_at > ?", [deviceId, now]);
    for (const a of all) putAlarm(t, { ...a, state: 'unknown', at: now }, now);
    this.#tell(
      t,
      all.map((a) => a.firingId),
    );
  }

  // -- What the phone says, and what it is told

  /** All that stands on this phone. The answer is what it has to do. A command is written before it leaves. */
  said(t: Tx, deviceId: string, b: Pick<AlarmStateRequest, 'n' | 'known' | 'can' | 'alarms'>): AlarmOrders {
    const now = this.#p.clock.now();
    const before = this.#said(t, deviceId);
    if (before !== null && b.n <= before.n)
      return {
        ...{ set: [], clear: [], asks: false, known: this.#highest(t, deviceId) },
        stale: b.alarms.map((h) => h.firingId),
      };
    const { can } = b;
    this.#goAbove(t, deviceId, Math.max(b.known, ...b.alarms.map((h) => h.command)));
    this.look(t);

    const stands = new Map(b.alarms.map((h) => [h.firingId, h]));
    const changed: string[] = [];
    const stale: string[] = [];
    const refused: string[] = [];
    const mine = alarmsWhere(t, "device_id = ? AND state <> 'gone'", [deviceId]).map((a) => {
      const h = stands.get(a.firingId);
      if (h !== undefined && h.command < a.command) stale.push(a.firingId);
      const next = this.#after(t, a, h, can);
      if (next === null) return a;
      putAlarm(t, { ...next, at: now }, now);
      if (next.state === 'set' || next.state === 'refused' || a.state === 'set') changed.push(a.firingId);
      if (next.state === 'refused' && a.state !== 'refused')
        if (can !== 'allowed' || next.tries >= MOST_TRIES) refused.push(a.firingId);
      return next;
    });

    const waiting = mine.filter((a) => a.isWanted && a.state === 'reserved' && a.dueAt > now);
    const set = (can === 'allowed' ? waiting : []).map((a): AlarmOrder => {
      // One that went out once does not go out again under its number, and one that the phone has had is old there.
      const isOld = a.sent === a.command || a.command <= b.known;
      const command = isOld ? this.#next(t, deviceId) : a.command;
      putAlarm(t, { ...a, command, state: 'asked', at: now, sent: command }, now);
      return { firingId: a.firingId, command, rev: a.rev, at: a.dueAt };
    });
    const known = new Map(mine.map((a) => [a.firingId, a]));
    const clear = b.alarms.filter(isStanding).flatMap((h): AlarmClear[] => {
      const { firingId } = h;
      const a = known.get(firingId);
      if (a?.isWanted === true) return [];
      const isNew = a !== undefined && a.command > h.command;
      return [{ firingId, command: isNew ? a.command : this.#next(t, deviceId) }];
    });
    const told = this.#tellRefused(t, { deviceId, can, firingIds: refused, before });
    writeMeta(t, `alarms_said:${deviceId}`, { n: b.n, can, ...told }, now);
    this.#tell(t, changed);
    return {
      ...{ set, clear, asks: can === 'unasked' && waiting.length > 0 },
      ...{ known: this.#highest(t, deviceId), stale },
    };
  }

  /**
   * This phone has had commands with higher numbers than any that is known here, so this daemon came back from an older copy.
   * Every command that is open gets a number above them, or the phone would take it for an old one.
   */
  #goAbove(t: Tx, deviceId: string, known: number): void {
    if (known <= this.#highest(t, deviceId)) return;
    const now = this.#p.clock.now();
    writeMeta(t, `alarm_command:${deviceId}`, known, now);
    const open = alarmsWhere(t, "device_id = ? AND due_at > ? AND state <> 'gone'", [deviceId, now]);
    for (const a of open) putAlarm(t, { ...a, command: this.#next(t, deviceId) }, now);
  }

  /** The row after this word of the phone, or null when it stays as it is. */
  #after(t: Tx, a: AlarmRow, h: AlarmReport | undefined, can: Can): AlarmRow | null {
    const isThis = h?.command === a.command && h.rev === a.rev;
    const again = (tries = a.tries): AlarmRow => ({
      ...{ ...a, state: 'reserved', reason: null, tries },
      command: this.#next(t, a.deviceId),
    });
    if (!a.isWanted) return isStanding(h) ? null : { ...a, state: 'gone' };
    if (a.dueAt <= this.#p.clock.now())
      return isThis && isOver(h.state) && a.state !== h.state ? { ...a, state: h.state } : null;
    if (can === 'denied' || can === 'unsupported')
      return a.state === 'refused' && a.reason === can ? null : { ...a, state: 'refused', reason: can };
    if (isThis && h.state === 'set') {
      const reason = h.bare === true ? BARE : null;
      return a.state === 'set' && a.reason === reason ? null : { ...a, state: 'set', reason };
    }
    if (a.state === 'refused') {
      if (a.reason === 'denied' || a.reason === 'unsupported') return again(0);
      return a.tries < MOST_TRIES && this.#p.clock.now() - a.at >= AGAIN_MS ? again() : null;
    }
    // It does not stand there, or only an older one does.
    if (!isThis) {
      if (a.state === 'reserved') return null;
      return a.state === 'set' ? (this.#failed(a) ?? again(a.tries + 1)) : { ...a, state: 'reserved' };
    }
    switch (h.state) {
      case 'setting':
        return a.state === 'unknown' ? null : { ...a, state: 'unknown' };
      case 'refused':
        return { ...a, state: 'refused', reason: h.reason ?? 'failed', tries: a.tries + 1 };
      // It is over there, and its time is still to come.
      case 'set':
      case 'rang':
      case 'stopped':
      case 'gone':
        return this.#failed(a) ?? again(a.tries + 1);
    }
  }
  /** One that went lost again and again is left alone, and the usual reminder stands. */
  readonly #failed = (a: AlarmRow): AlarmRow | null =>
    a.tries + 1 >= MOST_TRIES ? { ...a, state: 'refused', reason: 'failed', tries: MOST_TRIES } : null;

  /**
   * Once until the phone allows them again. Where only private reminders are meant it is said in their own talk, for the other
   * devices would learn that there are some; all devices hear of it with the first reminder that they see too.
   */
  #tellRefused(
    t: Tx,
    {
      deviceId,
      can,
      firingIds,
      before,
    }: { deviceId: string; can: Can; firingIds: string[]; before: Said | null },
  ): Pick<Said, 'isTold' | 'isToldAlone'> {
    const isStill = can !== 'allowed';
    const told = {
      isTold: isStill && before?.isTold === true,
      isToldAlone: isStill && before?.isToldAlone === true,
    };
    const meant = firingIds.flatMap((firingId) => {
      const id = reminderOf(firingId);
      const s = id === null ? null : findAutomation(t, id);
      return s === null ? [] : [s];
    });
    if (meant.length === 0 || told.isTold) return told;
    if (meant.some((s) => audienceOf(t, s) === 'space')) {
      this.#putRefused(t, deviceId, can);
      return { ...told, isTold: isStill };
    }
    const threadId = meant.map((s) => talkOf(t, s)).find((id) => id !== null);
    if (threadId === undefined || told.isToldAlone) return told;
    this.#putRefused(t, deviceId, can, threadId);
    return { ...told, isToldAlone: isStill };
  }
  #putRefused(t: Tx, deviceId: string, can: Can, threadId?: string): void {
    const name = this.#nameOf(t, deviceId);
    putNotice(t, {
      ...(threadId === undefined ? {} : { threadId }),
      code: ALARM_REFUSED,
      text:
        can === 'denied'
          ? `${name} does not let Xinu Bot set alarms, so these reminders come as usual ones. You can allow it in the Settings of the iPhone, under Apps, Xinu Bot.`
          : can === 'unsupported'
            ? `${name} cannot set alarms for Xinu Bot, so these reminders come as usual ones.`
            : `${name} did not take an alarm, so its reminder comes as a usual one.`,
      actions: ['ack'],
    });
  }

  // -- For the part that sends

  speaker(r: Reader, { firingId, text, dueAt }: Firing): string | null {
    const a = soundOf(r, firingId);
    return a?.rev === revOf(text, dueAt) ? a.deviceId : null;
  }
  of(r: Reader, deviceId: string, f: Firing): { number: number; isOver: boolean } | null {
    const [a] = alarmsWhere(r, 'firing_id = ? AND device_id = ? AND rev = ? AND sent = command', [
      ...[f.firingId, deviceId, revOf(f.text, f.dueAt)],
    ]);
    return a === undefined ? null : { number: a.sent, isOver: isOver(a.state) };
  }
  waits(r: Reader, deviceId: string): { since: number; until: number } | null {
    const can = this.#said(r, deviceId)?.can ?? 'allowed';
    const row = r
      .prepare(
        `SELECT max(at) AS since, max(iif(is_wanted = 1, due_at, due_at + ?4)) AS until FROM alarms WHERE device_id = ?1
           AND iif(is_wanted = 1, due_at > ?2 AND (state IN ('asked', 'unknown') OR (state = 'reserved' AND ?3)),
             due_at + ?4 > ?2 AND state <> 'gone')`,
      )
      .get([deviceId, this.#p.clock.now(), Number(can === 'allowed'), SOUNDS_MS]);
    const [since, until] = [row?.['since'], row?.['until']];
    return typeof since === 'number' && typeof until === 'number' ? { since, until } : null;
  }

  // -- In words

  /** The phone that may still sound an alarm of this reminder, as it has not said since that none stands there. */
  mayStandOn(r: Reader, id: { bot: string; slug: string }): string | null {
    const start = firingIdOf(id, '');
    const [a] = alarmsWhere(
      r,
      `substr(firing_id, 1, ?) = ? AND sent > 0 AND due_at > ? AND state IN (${MAY_SOUND})`,
      [start.length, start, this.#p.clock.now() - SOUNDS_MS],
    );
    return a === undefined ? null : this.#nameOf(r, a.deviceId);
  }

  readonly #nameOf = (r: Reader, deviceId: string): string =>
    `“${String(r.prepare('SELECT name FROM devices WHERE id = ?').get([deviceId])?.['name'] ?? 'Your iPhone')}”`;
  /**
   * The devices that hold the usual reminder still, or were given it and have not spoken since. Nobody can stop them from here,
   * so they are named (point 3).
   */
  #mayRing(r: Reader, a: AlarmRow): string[] {
    if (soundOf(r, a.firingId) === null) return [];
    return r
      .prepare(
        `SELECT d.name FROM devices d WHERE d.state = 'enrolled' AND d.id <> ?2 AND (
           EXISTS (SELECT 1 FROM held_firings h WHERE h.device_id = d.id AND h.firing_id = ?1)
           OR EXISTS (SELECT 1 FROM meta m, json_each(m.value, '$.firings') f
             WHERE m.key = 'list_given:' || d.id AND f.key = ?1))
         ORDER BY d.name, d.id`,
      )
      .all([a.firingId, a.deviceId])
      .map((d) => String(d['name']));
  }
  /** A phone that takes no notices has no address at Apple, so nothing here can wake it to take an alarm away. */
  #unreached(r: Reader, a: AlarmRow, name: string): string {
    const has = r.prepare("SELECT 1 AS n FROM push_tokens WHERE device_id = ? AND kind = 'alert'");
    return has.get([a.deviceId]) !== undefined
      ? ''
      : ` ${name} takes no notices from here, so after a change open Xinu Bot there, or the alarm rings as it was set.`;
  }
  /** What stands now, the alarm or the usual reminder. "Set" is said only when the phone has said it (point 4). */
  #line(r: Reader, a: AlarmRow): string {
    const name = this.#nameOf(r, a.deviceId);
    const usual = 'Until then it comes as a usual reminder.';
    switch (a.state) {
      case 'set': {
        if (a.reason === BARE)
          return `It is set as an alarm on ${name}, but no usual notice could be set behind it there, so your other devices ring as well.${this.#unreached(r, a, name)}`;
        const also = this.#mayRing(r, a);
        const more = also.length === 0 ? '' : ` It may also ring on ${also.map((x) => `“${x}”`).join(', ')}.`;
        return `It is set as an alarm on ${name}.${more}${this.#unreached(r, a, name)}`;
      }
      case 'rang':
      case 'stopped':
        return `It rang as an alarm on ${name}.`;
      case 'unknown':
        return `Whether the alarm is set on ${name} is not known yet. ${usual}`;
      case 'refused':
        return a.reason === 'denied'
          ? `${name} does not allow alarms for Xinu Bot, so it comes as a usual reminder. You can allow them in the Settings of the iPhone, under Apps, Xinu Bot.`
          : a.reason === 'unsupported'
            ? `${name} cannot set alarms for Xinu Bot, so it comes as a usual reminder.`
            : `${name} did not take the alarm, so it comes as a usual reminder.`;
      case 'gone':
      case 'reserved':
      case 'asked':
        return this.#said(r, a.deviceId)?.can === 'unasked'
          ? `The alarm is not yet on ${name}: open Xinu Bot there once and allow alarms. ${usual}`
          : `The alarm is not yet on ${name}. ${usual}`;
    }
  }
  /** What is said with a reminder. Null: it is to be no alarm. `nextAt`: when it comes next. */
  words(r: Reader, s: Stored, nextAt: number): string | null {
    const w = this.#wish();
    if (!this.#isNamed(r, s, this.#kinds(r, w))) return null;
    if (this.#isChecked(r, s))
      return 'It has a condition that is looked at when it comes, so it is a usual reminder and no real alarm.';
    if (w.on !== true) return 'Real alarms are switched off, so it comes as a usual reminder.';
    const phone = this.#phone(r, w);
    if (phone === null) return 'No iPhone of yours can set an alarm for it, so it comes as a usual reminder.';
    if (!mayHear({ device: phone.id }, audienceOf(r, s)))
      return `Your alarms are set on “${phone.name}”, and this one is private to another device, so it comes as a usual reminder.`;
    const start = firingIdOf(s, '');
    const [a] = alarmsWhere(r, 'substr(firing_id, 1, ?) = ? AND is_wanted = 1 AND due_at = ?', [
      ...[start.length, start, nextAt],
    ]);
    const { text } = reminderParams(inForce(this.#p, r, s)?.job?.params ?? {});
    if (a !== undefined && a.rev === revOf(text, nextAt)) return this.#line(r, a);
    return nextAt > this.#p.clock.now() + DAYS * DAY_MS
      ? `It is set as an alarm on “${phone.name}” about two weeks before it comes.`
      : `The alarm is not yet on “${phone.name}”. Until then it comes as a usual reminder.`;
  }

  phones(r: Reader): AlarmPhone[] {
    return this.#phones(r).map((d) => {
      const can = this.#said(r, d.id)?.can;
      return { ...d, ...(can === undefined ? {} : { can }) };
    });
  }
  /** The alarms that this device may see, the nearest first. */
  views(r: Reader, deviceId: string): AlarmView[] {
    const seen = new Visibility(r, deviceId);
    return alarmsWhere(r, 'is_wanted = 1 AND due_at > ?', [this.#p.clock.now()]).flatMap((a) => {
      const id = reminderOf(a.firingId);
      const s = id === null ? null : findAutomation(r, id);
      if (s === null || ![s.threadId, s.originThread].every((x) => x === null || seen.thread(x))) return [];
      const { text } = reminderParams(inForce(this.#p, r, s)?.job?.params ?? {});
      if (typeof text !== 'string') return [];
      return [
        {
          ...{ firingId: a.firingId, bot: s.bot, slug: s.slug, text, at: a.dueAt, state: a.state },
          ...{ line: this.#line(r, a), mayRing: this.#mayRing(r, a) },
        },
      ];
    });
  }
}
