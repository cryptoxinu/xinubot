import type { ReminderAnswer, ReminderOther, ReminderChange as Typed } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { putQuestion } from '../gateway/asked.ts';
import type { NoticeAct, QuestionAct, QuestionKind } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import { type Automation, type AutomationId, isTimed } from '../scheduler/automation.ts';
import { parseCron } from '../scheduler/cron.ts';
import { inForce } from '../scheduler/holds.ts';
import { zoneOf } from '../scheduler/missed.ts';
import type { Parts } from '../scheduler/parts.ts';
import {
  type BeforeReminder,
  type ReminderFiring,
  type ReminderWords,
  type SaidOfOne,
  firingIdOf,
  keyIn,
  reminderParams,
} from '../scheduler/reminder-job.ts';
import type { NewReminder, Reminder, Reminders } from '../scheduler/reminders.ts';
import {
  type Stored,
  audienceOf,
  findAutomation,
  occurrencesWhere,
  readStored,
  talkOf,
} from '../scheduler/rows.ts';
import type { Asked } from '../scheduler/versions.ts';
import { timeWords, whenWords } from '../scheduler/words.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { behind, otherBehind, remember, rememberOther } from '../tools/schedule/notices.ts';
import { titleInShort } from '../vault/short.ts';
import { type Act, actOf } from './changing.ts';
import { DAYPARTS, minutesOf, partsOf, timeOf } from './dayparts.ts';
import type { BareHour, DayPart, DayParts, Reading, ReminderChange } from './form.ts';
import { PARTS } from './form.ts';
import { grammar } from './grammar.ts';
import { type Learned, bareTurned, dayTimed, partMoved } from './learn.ts';
import { otherHalf } from './line.ts';
import { type Meant, REMINDER_CHANGED, isNamed } from './which.ts';

/** The hour of a part of the day was changed, by the owner's own words or by three corrections alike. */
export const PART_CHANGED = 'daypart_changed';
/** The question which of several reminders was meant (rule 66). */
export const WHICH_ONE = 'reminder_which';
const NONE_OF_THESE = 'None of these';
const MOST_BUTTONS = 4;
const NAME_CHARS = 60;

export interface ActsParts extends Pick<Parts, 'home'> {
  clock: Clock;
  reminders: () => Reminders;
  /** Only the store itself reads what the owner has set. */
  store: () => Pick<Store, 'ownerState'>;
}
type Of<K extends string> = Extract<Reading, Record<K, unknown>>;
/** One that is meant, with its version in force. */
export type InForce = Meant & { a: Automation };
interface Done {
  line: string;
  other?: ReminderOther & { about?: string };
  /** It tells of something that nobody did, so there is nothing to take back. */
  isNews?: true;
}
interface WhichKept {
  change: ReminderChange;
  bare?: BareHour;
  bot: string;
  /** What each button names. */
  slugs: Record<string, string>;
  /** The firing that the words were about, where one had just come. */
  firings?: Record<string, string>;
  /** What was last done with each when it was asked. */
  acts?: Record<string, string>;
  /** When the owner said it: "in an hour" counts from then, however late the answer is. */
  said?: number;
  threadId: string;
  runId: string;
}
const whichAsked = ({ bot, change, slugs }: WhichKept): string =>
  JSON.stringify([bot, change, Object.values(slugs).sort()]);
const TOO_LATE = 'That time is over by now, so nothing was changed. Say when it should come.';

const conflict = (what: string, reason: string): XinuError => new XinuError('conflict', what, { reason });
const notRead = (): XinuError =>
  new XinuError('unsupported', 'code does not read these words', { reason: 'not_read' });
const nameOf = (text: string): string => `“${titleInShort(text.replaceAll(/\s+/g, ' '), NAME_CHARS)}”`;

/** What the owner's words and taps do with reminders, for the talk, for the routes of the apps and for the cards alike. */
export class ReminderActs implements ReminderWords {
  readonly #p: ActsParts;

  constructor(p: ActsParts) {
    this.#p = p;
  }

  readonly parts = (): DayParts => partsOf(this.#p.store().ownerState({ key: DAYPARTS })[0]?.value);
  readonly inForce = (r: Reader, m: Meant): InForce | null => {
    const a = inForce(this.#p, r, m.s);
    return a === null ? null : { ...m, a };
  };

  // -- A new one

  /** As the scheduler takes it, or null for what it cannot keep. */
  wanted(said: Of<'form'>, space: string): NewReminder | null {
    const { form, readAs, alarm } = said;
    if ('place' in form.when) return { space, text: form.text, when: {}, wait: form.when };
    const { nag } = form;
    return {
      ...{ space, text: form.text, when: form.when },
      ...(nag === undefined ? {} : { nag: { everyMinutes: nag.everyMinutes, mostADay: nag.mostADay } }),
      ...(readAs === undefined ? {} : { readAs }),
      ...(alarm === undefined ? {} : { alarm }),
    };
  }
  put(t: Tx, m: NewReminder, from: Asked): ReminderAnswer {
    const made = this.#p.reminders().make(t, m, from);
    const other = this.otherHalf(t, made, m.readAs);
    return { ...made, ...(other === undefined ? {} : { other }) };
  }
  make(t: Tx, m: { space: string; words: string; said?: number }, from: Asked): ReminderAnswer {
    const said = this.#read(t, m.words, m.space, m.said);
    const wanted = said !== null && 'form' in said ? this.wanted(said, m.space) : null;
    if (wanted === null) throw notRead();
    return this.put(t, { ...wanted, ...(m.said === undefined ? {} : { said: m.said }) }, from);
  }
  #read(r: Reader, words: string, space: string, said?: number): Reading | null {
    return grammar.read(words, said ?? this.#p.clock.now(), ownerZone(r), this.parts(), space);
  }

  // -- One that is there

  /** The reminder of the route, and the firing that the app names when that has come. */
  #one(r: Reader, s: Stored, firingId?: string): InForce {
    const reminder = this.#p
      .reminders()
      .list(r, s.bot, [s.space])
      .find((x) => x.slug === s.slug);
    const found = reminder === undefined ? null : this.inForce(r, { s, reminder });
    if (found === null) throw conflict('this reminder is done', 'done');
    const firing = firingId === undefined ? undefined : this.#cameOf(r, s, firingId);
    return { ...found, ...(firing === undefined ? {} : { firing }) };
  }
  #cameOf(r: Reader, s: Stored, firingId: string): Meant['firing'] {
    const key = keyIn(s, firingId);
    if (key === null) return undefined;
    const [o] = occurrencesWhere(r, 'bot = ? AND automation = ? AND trigger_key = ?', [s.bot, s.slug, key]);
    // A device may have rung before the Mac did.
    const dueAt = o?.dueAt ?? (s.nextKey === key ? s.nextDueAt : null);
    return dueAt === null ? undefined : { id: firingId, dueAt };
  }

  change(t: Tx, s: Stored, o: SaidOfOne, from: Asked): ReminderAnswer {
    const zone = ownerZone(t);
    let [change, bare]: [ReminderChange | null, BareHour | undefined] = [null, undefined];
    if (o.words === undefined) change = typed(o.change ?? {});
    else {
      const said = this.#read(t, o.words, s.space, o.said);
      if (said !== null && 'snooze' in said && 'at' in said.snooze)
        [change, bare] = [{ when: said.snooze }, said.bare];
      if (said !== null && 'change' in said) {
        const { reminder } = this.#one(t, s);
        if (isNamed(reminder, said.ref, zone)) [change, bare] = [said.change, said.bare];
      }
      if (change === null) throw notRead();
    }
    const done = this.#carry(t, s, { change, bare, firingId: o.firingId, said: o.said }, from);
    const answer = this.#p.reminders().answer(t, s);
    const other =
      done.other === undefined ? undefined : { label: done.other.label, change: done.other.change };
    return { ...answer, line: done.line, ...(other === undefined ? {} : { other }) };
  }
  #carry(
    t: Tx,
    s: Stored,
    o: {
      change: ReminderChange;
      bare?: BareHour | undefined;
      firingId?: string | undefined;
      said?: number | undefined;
    },
    from: Asked,
  ): Done {
    // "Only this one", after all of them were ended: they go on, and this one does not come.
    if (!s.enabled && 'end' in o.change && o.change.end === 'occurrence') {
      this.#p.reminders().undo(t, s, from);
      return this.#carry(t, readStored(t, s), o, from);
    }
    if ('anyway' in o.change) {
      if (o.firingId === undefined) throw conflict('say which one is to come after all', 'not_possible');
      const { line } = this.#p.reminders().anyway(t, s, o.firingId);
      return { line };
    }
    const it = this.#one(t, s, o.firingId);
    const act = actOf(o.change, o.bare, it, { now: o.said ?? this.#p.clock.now(), zone: ownerZone(t) });
    if (act === null) throw conflict('this cannot be done with this reminder', 'not_possible');
    return this.does(t, it, { act, change: o.change, bare: o.bare, said: o.said }, from);
  }

  snooze(t: Tx, s: Stored, o: SaidOfOne & { words: string }, from: Asked): ReminderAnswer {
    const said = this.#read(t, o.words, s.space, o.said);
    const now = o.said ?? this.#p.clock.now();
    let until: string | null = null;
    if (said !== null && 'snooze' in said && 'at' in said.snooze) until = said.snooze.at;
    if (said !== null && 'change' in said && 'shiftMinutes' in said.change && said.change.shiftMinutes > 0)
      until = Temporal.Instant.fromEpochMilliseconds(now)
        .add({ minutes: said.change.shiftMinutes })
        .toString({ smallestUnit: 'second' });
    if (until === null || from.deviceId === undefined) throw notRead();
    return this.#p.reminders().snooze(t, s, {
      ...{ until, deviceId: from.deviceId },
      ...(o.firingId === undefined ? {} : { firingId: o.firingId }),
      ...(o.said === undefined ? {} : { said: o.said }),
    });
  }

  /** Does it, and says it in one line with what may have been meant instead. */
  does(
    t: Tx,
    it: InForce,
    o: { act: Act; change?: ReminderChange; bare?: BareHour | undefined; said?: number | undefined },
    from: Asked,
  ): Done {
    const { s, a } = it;
    const { act } = o;
    const all = this.#p.reminders();
    const deviceId = from.deviceId ?? null;
    const late = o.said === undefined ? {} : { said: o.said };
    switch (act.do) {
      case 'edit':
        all.edit(t, s, { ...act.edit, ...late }, from);
        if (isTimeOf(act.edit)) this.corrected(t, s, reminderParams(a.job?.params ?? {}).readAs, from);
        break;
      case 'snooze':
        if (deviceId === null) throw conflict('a device puts it off', 'not_possible');
        all.snooze(t, s, { firingId: act.firingId, until: act.until, deviceId, ...late });
        break;
      case 'done':
        all.done(t, s, act.firingId, deviceId);
        break;
      case 'skip':
        all.skip(t, s, act.span, from);
        break;
      case 'pause':
        all.pause(t, s, act.until === undefined ? {} : { until: act.until }, from);
        break;
      case 'resume':
        all.resume(t, s, from);
        break;
      case 'remove':
        all.remove(t, s, deviceId);
    }
    const line = this.#line(t, it, o);
    const other = this.#instead(t, it, o);
    return { line, ...(other === undefined ? {} : { other }) };
  }
  #zoneOf(r: Reader, s: Stored): string {
    const [a, owner] = [inForce(this.#p, r, s), ownerZone(r)];
    return a !== null && isTimed(a.trigger) ? zoneOf(a.trigger, owner) : owner;
  }
  /** The reminder by its name, and when it comes now. */
  #line(
    r: Reader,
    { s, a, reminder }: InForce,
    { act, change }: { act: Act; change?: ReminderChange },
  ): string {
    const name = nameOf(reminder.text);
    const all = this.#p.reminders();
    const now = readStored(r, s);
    const nextAt = all.nextAt(r, now);
    const next = nextAt === null ? null : timeWords(nextAt, this.#zoneOf(r, s));
    const isRule = a.trigger.kind === 'cron';
    const rule = a.trigger.kind === 'cron' ? whenWords(a.trigger, ownerZone(r)) : '';
    switch (act.do) {
      case 'remove': {
        const phone = all.alarmMayStandOn(r, s);
        const ended = isRule ? `Ended ${name}, ${rule}.` : `${name} is cancelled`;
        // Only that phone can say that its alarm is gone.
        if (phone !== null)
          return `${ended}${isRule ? '' : '.'} Its alarm still has to go from ${phone}: until that phone has answered, it may ring there.`;
        return isRule ? ended : `${ended} and will not come again.`;
      }
      case 'pause':
        if (act.until === undefined) return `${name} is paused until you let it go on.`;
        break;
      case 'done':
        if (next === null) return `${name} is done.`;
        return change !== undefined && !('done' in change)
          ? `${name} is left out this time. The next is on ${next}.`
          : `${name} is done for this time. The next is on ${next}.`;
      case 'snooze':
        return `${name} comes again on ${next ?? 'no day'}.`;
      case 'edit':
      case 'skip':
      case 'resume':
        break;
    }
    if (next === null) return `${name} is over.`;
    if (act.do === 'resume') return `${name} goes on. The next is on ${next}.`;
    if (act.do === 'edit' && act.edit.alarm === true)
      return `${name} gets a real alarm. The next is on ${next}.`;
    const isOther = act.do === 'edit' && act.edit.trigger?.kind === 'cron';
    const changed = isOther ? inForce(this.#p, r, now)?.trigger : undefined;
    if (changed !== undefined && isTimed(changed) && changed.kind === 'cron')
      return `${name} now comes ${whenWords(changed, ownerZone(r))}. The next is on ${next}.`;
    return isRule ? `The next ${name} is on ${next}.` : `${name} now comes on ${next}.`;
  }
  /** Rules 63 and 67: the other half of a bare hour, and all in the place of one or one in the place of all. */
  #instead(
    r: Reader,
    { s, a, firing }: InForce,
    { act, change, bare }: { act: Act; change?: ReminderChange; bare?: BareHour | undefined },
  ): Done['other'] {
    if (a.trigger.kind === 'cron' && change !== undefined) {
      const about = firing?.id ?? (s.nextKey === null ? undefined : firingIdOf(s, s.nextKey));
      if (act.do === 'remove' && about !== undefined)
        return { label: 'Only skip this one', change: { end: 'occurrence' }, about };
      if (act.do === 'done' && !('done' in change))
        return { label: 'End it for good', change: { end: 'all' } };
    }
    return act.do === 'edit' && bare !== undefined ? this.#half(r, s) : undefined;
  }
  otherHalf(r: Reader, id: AutomationId, readAs: string | undefined): ReminderOther | undefined {
    return readAs?.startsWith('hour:') === true ? this.#half(r, id) : undefined;
  }
  /** Its time in the other half of the day, where that is still to come. */
  #half(r: Reader, id: AutomationId): ReminderOther | undefined {
    const s = findAutomation(r, id);
    const a = s === null ? null : inForce(this.#p, r, s);
    if (s === null || a === null || !isTimed(a.trigger)) return undefined;
    const zone = zoneOf(a.trigger, ownerZone(r));
    const at = this.#p.reminders().nextAt(r, s);
    if (at === null) return undefined;
    const local = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
    const { hour, minute } = local;
    const { time, label } = otherHalf({ hour, minute, took: hour < 12 ? 'am' : 'pm', why: 'table' }, '24h');
    if (a.trigger.kind === 'cron') return { label, change: { when: { at: `T${time}` } } };
    let other = local.toPlainDate().toPlainDateTime(Temporal.PlainTime.from(time));
    if (other.toZonedDateTime(zone).epochMilliseconds <= this.#p.clock.now()) other = other.add({ days: 1 });
    return { label, change: { when: { at: other.toString({ smallestUnit: 'minute' }) } } };
  }

  // -- The line in the chat

  /** One line with Undo. The card knows which act it is about, so that it takes back no later one. */
  tell(t: Tx, s: Stored, { line, other, isNews }: Done, where: { threadId?: string; runId?: string }): void {
    const card = putNotice(t, {
      ...{ code: REMINDER_CHANGED, text: line, labels: s.labels, ...where },
      actions: [
        ...(other === undefined ? [] : (['other'] as const)),
        ...(isNews === true ? [] : (['undo'] as const)),
        'open',
      ],
      ...(other === undefined ? {} : { other: { label: other.label } }),
    });
    remember(t, this.#p.clock, s, card, lastAct(t, s));
    if (other === undefined) return;
    const { change, about } = other;
    rememberOther(t, this.#p.clock, s, card, { change, ...(about === undefined ? {} : { about }) });
  }
  tellDone(t: Tx, s: Stored, text: string, other?: ReminderOther & { about: string }): void {
    const threadId = talkOf(t, s);
    // Nobody can say whose it was, so nobody is told.
    if (threadId === null && audienceOf(t, s) !== 'space') return;
    const done: Done = other === undefined ? { line: text } : { line: text, other, isNews: true };
    this.tell(t, s, done, threadId === null ? {} : { threadId });
  }
  onUndo: NoticeAct = (t, card, action, c) => {
    if (action === 'other') {
      this.other(t, card.id, c.deviceId);
      return 'final';
    }
    onlyUndo(action);
    const id = this.#notChanged(t, card.id);
    this.#p.reminders().undo(t, { bot: id.bot, slug: id.slug }, byOwner(id.bot, c.deviceId));
    return undefined;
  };
  #notChanged(t: Tx, cardId: string): AutomationId & { kept: string } {
    const id = behind(t, cardId);
    if (id === null) throw new XinuError('conflict', 'this is too old to be taken back');
    if (id.kept !== '' && id.kept !== lastAct(t, id))
      throw new XinuError('conflict', 'this reminder was changed again since then');
    return id;
  }
  other(t: Tx, cardId: string, deviceId: string): void {
    const { bot, slug } = this.#notChanged(t, cardId);
    const kept = otherBehind(t, cardId);
    if (kept === null) throw new XinuError('conflict', 'this was done already');
    const s = readStored(t, { bot, slug });
    const change = typed(kept.change);
    const done = this.#carry(t, s, { change, firingId: kept.about }, byOwner(bot, deviceId));
    t.prepare('DELETE FROM cursors WHERE stream = ?').run([`other:${cardId}`]);
    // It comes at once, which says it.
    if ('anyway' in change) return;
    const [card] = t.prepare('SELECT thread_id FROM cards WHERE id = ?').all([cardId]);
    this.tell(t, s, done, card === undefined ? {} : { threadId: String(card['thread_id']) });
  }

  // -- Which one (rule 66)

  /** One card with the nearest that fit. Null when none of them could be changed so. */
  asks(
    r: Reader,
    all: readonly Meant[],
    { change, bare }: Of<'change'>,
    m: { threadId: string; runId: string; bot: string; zone: string; now: number },
  ): ((t: Tx) => void) | null {
    const fits = all
      .flatMap((x) => this.inForce(r, x) ?? [])
      .filter((x) => actOf(change, bare, x, m) !== null)
      .sort((x, y) => (x.reminder.nextAt ?? Infinity) - (y.reminder.nextAt ?? Infinity))
      .slice(0, MOST_BUTTONS);
    if (fits.length === 0) return null;
    const slugs: Record<string, string> = {};
    const firings: Record<string, string> = {};
    for (const { s, reminder, firing } of fits) {
      if (firing !== undefined) firings[s.slug] = firing.id;
      const label = buttonOf(reminder, m.zone);
      slugs[Object.hasOwn(slugs, label) ? `${label} (${s.slug.slice(-4)})` : label] = s.slug;
    }
    const { bot, threadId, runId } = m;
    const kept: WhichKept = {
      ...{ change, bot, slugs, firings, said: m.now, threadId, runId },
      acts: Object.fromEntries(fits.map(({ s }) => [s.slug, lastAct(r, s)])),
      ...(bare === undefined ? {} : { bare }),
    };
    const asks = whichAsked(kept);
    return (t) =>
      void putQuestion(t, {
        ...{ kind: WHICH_ONE, asks, threadId, runId, prompt: 'Which reminder do you mean?' },
        legacyAsks: (k) => whichAsked(k as unknown as WhichKept),
        ...{ options: [...Object.keys(slugs), NONE_OF_THESE], labels: NONE, kept: { ...kept } as never },
      });
  }
  readonly #chosen: QuestionAct = (t, _, { answer, kept }, c) => {
    const { slugs, firings, said, bot, change, bare, threadId, runId } = kept as unknown as WhichKept;
    const slug = slugs[answer];
    if (slug === undefined) return;
    const s = readStored(t, { bot, slug });
    const from = { ...byOwner(bot, c.deviceId), threadId, runId };
    const done = this.#carry(t, s, { change, bare, firingId: firings?.[slug], said }, from);
    this.tell(t, s, done, { threadId, runId });
  };
  /** Over when none of them can be changed so any more, or the owner has done something else with one of them since. */
  readonly which: QuestionKind = {
    act: this.#chosen,
    inTalk: true,
    over: (r, { kept, answer }) => {
      const k = kept as unknown as WhichKept;
      if (answer !== undefined) {
        const slug = k.slugs[answer];
        return slug === undefined ? null : this.#whyNot(r, k, slug);
      }
      const all = Object.values(k.slugs);
      const isTouched = all.some((slug) => {
        const now = lastAct(r, { bot: k.bot, slug });
        // What it does by itself, as when it comes, is no word of the owner.
        return k.acts !== undefined && now !== k.acts[slug] && !now.includes('"itself":true');
      });
      if (isTouched) return 'You have changed one of them since.';
      const whys = all.map((slug) => this.#whyNot(r, k, slug));
      return whys.includes(null) ? null : (whys[0] ?? null);
    },
  };
  #whyNot(r: Reader, { bot, change, bare, firings, said }: WhichKept, slug: string): string | null {
    const s = findAutomation(r, { bot, slug });
    if (s === null) return 'That reminder is not there any more, so nothing was changed.';
    let it: InForce;
    try {
      it = this.#one(r, s, firings?.[slug]);
    } catch (e) {
      if (!(e instanceof XinuError) || e.retryable) throw e;
      return 'That reminder is done already, so nothing was changed.';
    }
    const [zone, now] = [ownerZone(r), this.#p.clock.now()];
    const act = actOf(change, bare, it, { now: said ?? now, zone });
    if (act === null) return 'That cannot be done with this reminder any more, so nothing was changed.';
    const at = act.do === 'snooze' ? act.until : act.do === 'edit' ? act.edit.at : undefined;
    if (at === undefined) return null;
    const due = Temporal.PlainDateTime.from(at).toZonedDateTime(zone).epochMilliseconds;
    return due <= now ? TOO_LATE : null;
  }

  // -- What three corrections alike teach (rule 64)

  corrected(t: Tx, id: AutomationId, readAs: string | undefined, from: Asked): void {
    const s = findAutomation(t, id);
    const a = s === null ? null : inForce(this.#p, t, s);
    const { deviceId } = from;
    if (readAs === undefined || s === null || a === null || deviceId === undefined) return;
    const time = timeIn(a, ownerZone(t));
    if (time === null) return;
    const now = this.parts();
    const taught = this.#taught(now, readAs, time, s.space);
    if (taught === null) return;
    t.putState({ key: DAYPARTS, deviceId, value: { ...taught.parts } });
    if (taught.learned === undefined) return;
    const threadId = from.threadId ?? s.originThread ?? s.threadId;
    this.#tellLearned(t, now, taught.learned, {
      ...(threadId === null ? {} : { threadId }),
      ...(from.runId === undefined ? {} : { runId: from.runId }),
    });
  }
  #taught(parts: DayParts, readAs: string, time: string, space: string) {
    if (readAs === 'day') return dayTimed(parts, space, time);
    const [kind, what = '', took] = readAs.split(':');
    const part = PARTS.find((x) => x === what);
    if (kind === 'part' && part !== undefined) return partMoved(parts, part, time);
    const hour = Number(what);
    // Another hour is another wish, and says nothing of what this one means.
    const at = Math.floor(minutesOf(time) / 60);
    const isTurned = at % 12 === hour % 12 && (at < 12 ? 'am' : 'pm') !== took;
    return kind === 'hour' && isTurned ? bareTurned(parts, hour, true) : null;
  }
  /** One comes as code had read it, so the row of corrections of its hour begins anew. */
  readonly beforeOne = (t: Tx, { bot, slug }: ReminderFiring): BeforeReminder => {
    const s = readStored(t, { bot, slug });
    const a = inForce(this.#p, t, s);
    this.#leftAsRead(t, reminderParams(a?.job?.params ?? {}).readAs);
    return 'fire';
  };
  #leftAsRead(t: Tx, readAs: string | undefined): void {
    const [kind, what = ''] = readAs?.split(':') ?? [];
    if (kind !== 'hour') return;
    const row = this.#p.store().ownerState({ key: DAYPARTS })[0];
    if (row === undefined) return;
    const now = partsOf(row.value);
    const counts = now.counts['bare'] as Record<string, number> | undefined;
    if ((counts?.[what] ?? 0) > 0)
      t.putState({
        ...{ key: DAYPARTS, deviceId: row.deviceId },
        value: { ...bareTurned(now, Number(what), false).parts },
      });
  }
  #tellLearned(
    t: Tx,
    before: DayParts,
    learned: Learned,
    where: { threadId?: string; runId?: string },
  ): void {
    const stays = 'Reminders that are set already stay as they are.';
    let text: string;
    let kept: PartKept;
    if ('part' in learned) {
      const { part, time } = learned;
      text = `You moved the last three to about ${time}, so from now on “${partName(part)}” means ${time}. ${stays}`;
      kept = { part, before: before.times[part], time };
    } else if ('hour' in learned) {
      const { hour } = learned;
      const was = before.otherHalf.includes(hour);
      text = `You chose the other half of the day three times, so from now on ${hour} alone means that one. ${stays}`;
      kept = { hour, isOther: !was };
    } else {
      const { alone, time } = learned;
      const of = alone === 'work' ? ' in your work' : '';
      text = `You gave the last three a time near ${time}, so from now on a day with no hour${of} means ${time}. ${stays}`;
      const was = before.dayAlone[alone as 'work' | 'personal'];
      kept = { alone: alone as 'work' | 'personal', time, ...(was === undefined ? {} : { before: was }) };
    }
    const card = putNotice(t, { code: PART_CHANGED, text, actions: ['undo', 'ack'], ...where });
    if (card !== null) keepBefore(t, card, kept, this.#p.clock.now());
  }

  // -- "Morning means 7 for me"

  setPart(
    { times = {} as DayParts['times'] }: Partial<DayParts>,
    m: { deviceId: string; threadId: string; runId: string; now: number },
  ): ((t: Tx) => void) | null {
    const now = this.parts();
    const part = PARTS.find((p) => times[p] !== undefined);
    if (part === undefined) return null;
    const [before, time] = [now.times[part], times[part]];
    return (t) => {
      putTime(t, now, { part, time }, m.deviceId);
      const text = `From now on “${partName(part)}” means ${time}. Reminders that are set already stay as they are.`;
      const card = putNotice(t, {
        ...{ code: PART_CHANGED, text, actions: ['undo', 'ack'], threadId: m.threadId, runId: m.runId },
      });
      if (card !== null) keepBefore(t, card, { part, before, time }, m.now);
    };
  }
  onPartUndo: NoticeAct = (t, card, action, c) => {
    onlyUndo(action);
    const row = t
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([DAYPARTS, `card:${card.id}`]);
    if (row === undefined) throw new XinuError('conflict', 'this is too old to be taken back');
    const back = takenBack(this.parts(), JSON.parse(String(row['position'])) as PartKept);
    if (back === null) throw new XinuError('conflict', 'this hour was changed again since then');
    t.putState({ key: DAYPARTS, deviceId: c.deviceId, value: { ...back } });
  };
}

/** What a line about the hours of the day changed, for its Undo. */
type PartKept =
  | { part: DayPart; before: string; time: string }
  | { hour: number; isOther: boolean }
  | { alone: 'work' | 'personal'; before?: string; time: string };
/** Null: it was changed again since. */
function takenBack(now: DayParts, kept: PartKept): DayParts | null {
  if ('part' in kept)
    return now.times[kept.part] === kept.time
      ? { ...now, times: { ...now.times, [kept.part]: kept.before } }
      : null;
  if ('hour' in kept) {
    if (now.otherHalf.includes(kept.hour) !== kept.isOther) return null;
    const others = now.otherHalf.filter((h) => h !== kept.hour);
    return { ...now, otherHalf: kept.isOther ? others : [...others, kept.hour].sort((a, b) => a - b) };
  }
  if (now.dayAlone[kept.alone] !== kept.time) return null;
  const dayAlone = { ...now.dayAlone };
  delete dayAlone[kept.alone];
  return {
    ...now,
    dayAlone: { ...dayAlone, ...(kept.before === undefined ? {} : { [kept.alone]: kept.before }) },
  };
}
const partName = (part: DayPart): string => part.replaceAll('_', ' ');
const byOwner = (bot: string, deviceId: string): Asked => ({
  ...{ bot, by: 'owner', provenance: 'user', labels: NONE, given: [], deviceId },
});
const isTimeOf = (e: { at?: string; every?: string; trigger?: unknown }): boolean =>
  e.at !== undefined || e.every !== undefined || e.trigger !== undefined;

/** The one member of a change that an app sends. */
function typed(c: Typed): ReminderChange {
  const { except, ...one } = c;
  const [name, ...more] = Object.keys(one);
  const isWhen = c.when !== undefined && (c.when.at === undefined) === (c.when.every === undefined);
  const isFalse = [c.done, c.resume, c.anyway, c.alarm].includes(false);
  if (name === undefined || more.length > 0 || isWhen || isFalse || (except !== undefined && name !== 'rule'))
    throw new XinuError('invalid_argument', 'say one change', { field: 'change' });
  return c as ReminderChange;
}
/** The one time of day at which it comes. */
function timeIn(a: Automation, owner: string): string | null {
  if (!isTimed(a.trigger)) return null;
  if (a.trigger.kind === 'once') {
    const at = Temporal.Instant.fromEpochMilliseconds(a.trigger.at).toZonedDateTimeISO(owner);
    return timeOf(at.hour * 60 + at.minute);
  }
  const c = parseCron(a.trigger.expr);
  const [hour, minute] = [c.hours[0], c.minutes[0]];
  if (c.kind !== 'fixed' || c.hours.length !== 1 || c.minutes.length !== 1) return null;
  return hour === undefined || minute === undefined ? null : timeOf(hour * 60 + minute);
}
const buttonOf = ({ text, nextAt }: Reminder, zone: string): string =>
  `${titleInShort(text.replaceAll(/\s+/g, ' '), NAME_CHARS)}${nextAt === null ? '' : `, ${timeWords(nextAt, zone)}`}`;

function onlyUndo(action: string): void {
  if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
}
/** What was last done with it, as the scheduler keeps it for its own way back. */
const lastAct = (t: Reader, { bot, slug }: AutomationId): string =>
  String(
    t
      .prepare("SELECT position FROM cursors WHERE account_id = ? AND stream = 'undo'")
      .get([`aut:${bot}/${slug}`])?.['position'] ?? '',
  );

export const putTime = (t: Tx, now: DayParts, o: { part: DayPart; time: string }, deviceId: string): void =>
  void t.putState({
    ...{ key: DAYPARTS, deviceId },
    value: { ...now, times: { ...now.times, [o.part]: o.time } },
  });
const keepBefore = (t: Tx, cardId: string, kept: object, now: number): void =>
  void t
    .prepare('INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)')
    .run([DAYPARTS, `card:${cardId}`, JSON.stringify(kept), now]);
