import { hour24, readBare, timeOf } from './dayparts.ts';
import type { BareHour, Reading, ReminderChange, ReminderRef } from './form.ts';
import { core, isWhole } from './meaning.ts';
import { type Day, Pieces, type Said } from './pieces.ts';
import { type Moment, dateOf, ruleText } from './resolve.ts';
import { EN, type Token, endsOf, longestOf, phraseAt } from './words.ts';

const { change: W } = EN;
const LAST: ReminderRef = { last: true };
const WEEK_MINUTES = 7 * 24 * 60;

const change = (c: ReminderChange, ref: ReminderRef = LAST, bare?: BareHour): Reading => ({
  ...{ change: c, ref },
  ...(bare === undefined ? {} : { bare }),
});

/** "Make that 5 instead", "not next week", "pause the gym reminder" (R-496). Which reminder it is says whoever has them. */
export function readChange(whole: readonly Token[], m: Moment): Reading | null {
  const all = core(whole);
  const end = all.length;
  if (isWhole(all, W.done)) return change({ done: true });
  if (isWhole(all, W.this_one)) return change({ end: 'occurrence' });
  if (isWhole(all, W.for_now)) return change({ pause: {} });
  if (isWhole(all, W.stop_all)) return change({ end: 'all' });
  if (isWhole(all, W.every_other_week)) return change({ rule: 'FREQ=WEEKLY;INTERVAL=2' });
  const r = new Changes(all, m);
  return (
    r.whole(W.done_with, { done: true }) ??
    r.whole(W.resume, { resume: true }) ??
    r.pause() ??
    r.whole(W.end, { end: 'all' }) ??
    r.stopReminding() ??
    r.set() ??
    r.shift(0, end) ??
    r.not() ??
    r.onlyOn()
  );
}

class Changes {
  readonly #all: readonly Token[];
  readonly #m: Moment;

  constructor(all: readonly Token[], m: Moment) {
    this.#all = all;
    this.#m = m;
  }
  get #end(): number {
    return this.#all.length;
  }
  #after(i: number, phrases: readonly string[], end = this.#end): number | null {
    return longestOf(this.#all, i, end, phrases);
  }

  /** "that", "the gym reminder", "the reminder about the rent", "the 5 o'clock one", "tomorrow's". */
  #ref(from: number, to: number): ReminderRef | null {
    if (from >= to) return null;
    if (endsOf(this.#all, from, to, W.it).includes(to)) return LAST;
    const the = this.#after(from, W.the, to) ?? from;
    const about = this.#after(the, W.reminder, to);
    const named = about === null ? null : this.#after(about, W.about, to);
    if (named !== null) return this.#words(named, to);
    const last = this.#all[to - 1]?.word ?? '';
    if (W.reminder.includes(last) && to - 1 > the)
      return this.#byTime(the, to - 1) ?? this.#words(the, to - 1);
    return last === "tomorrow's" && the === to - 1 ? this.#dayRef({ is: 'ahead', days: 1 }) : null;
  }
  #words(from: number, to: number): ReminderRef | null {
    const words = this.#all.slice(from, to).map((t) => t.word);
    const isPlain = words.every((w) => !EN.never_text.includes(w) && !EN.numbers.hasOwnProperty(w));
    return isPlain && words.length > 0 && words.length <= 8 ? { words } : null;
  }
  #dayRef(day: Day): ReminderRef | null {
    const date = dateOf({ day }, this.#m);
    return date === null ? null : { at: date.toString() };
  }
  /** By its next time. A bare hour may be either half, so whoever looks compares both. */
  #byTime(from: number, to: number): ReminderRef | null {
    const said = new Pieces(this.#all, to).readAll(from, { loose: true });
    const times = new Set(
      said.flatMap(({ clock, day, ...rest }) => {
        if (Object.keys(rest).length > 0) return [];
        if (clock !== undefined && day === undefined) {
          const hour = clock.half === undefined ? clock.hour : hour24(clock.hour, clock.half);
          const isBare = clock.half === undefined && clock.is24 !== true;
          return [`T${timeOf(hour * 60 + clock.minute)}${isBare ? '?' : ''}`];
        }
        const date = day === undefined || clock !== undefined ? null : dateOf({ day }, this.#m);
        return date === null ? [] : [date.toString()];
      }),
    );
    const [at, ...more] = times;
    return at === undefined || more.length > 0 ? null : { at };
  }

  /** A verb, and all behind it is the reminder that is meant. */
  whole(verbs: readonly string[], c: ReminderChange): Reading | null {
    for (const at of endsOf(this.#all, 0, this.#end, verbs)) {
      const ref = this.#ref(at, this.#end);
      if (ref !== null) return change(c, ref);
    }
    return null;
  }
  pause(): Reading | null {
    const at = this.#after(0, W.pause);
    if (at === null) return null;
    for (let to = this.#end; to > at; to--) {
      const ref = this.#ref(at, to);
      if (ref === null) continue;
      if (to === this.#end) return change({ pause: {} }, ref);
      const until = this.#one(new Pieces(this.#all, this.#end).readAll(to), (s) => s.until);
      const date = until === null ? null : dateOf({ day: until }, this.#m);
      return date === null ? null : change({ pause: { until: date.toString() } }, ref);
    }
    return null;
  }
  stopReminding(): Reading | null {
    const at = this.#after(0, W.stop_reminding);
    const ref = at === null ? null : this.#words(at, this.#end);
    return ref === null ? null : change({ end: 'all' }, ref);
  }

  /** "Make that 5 instead", "no, 6", "not at 8, at 9", "move the gym reminder to Friday". */
  set(): Reading | null {
    const end = this.#insteadEnd();
    const hasInstead = end < this.#end;
    const no = this.#after(0, W.no);
    const start = no ?? 0;
    const verb = this.#after(start, W.set);
    if (verb !== null) {
      for (let to = end - 1; to > verb; to--) {
        const ref = this.#ref(verb, to);
        if (ref === null) continue;
        const found = this.shift(to, end, ref) ?? this.#newTime(this.#after(to, W.to, end) ?? to, end, ref);
        if (found !== null) return found;
      }
      return null;
    }
    const not = phraseAt(this.#all, start, end, 'not');
    if (not !== null)
      for (let at = not + 1; at < end; at++) {
        const old = new Pieces(this.#all, at).readAll(not, { loose: true });
        const next = old.length === 0 ? null : this.#newTime(at, end, LAST);
        if (next !== null) return next;
      }
    return no !== null || hasInstead ? this.#newTime(start, end, LAST) : null;
  }
  #insteadEnd(): number {
    const at = this.#end - 1;
    return this.#after(at, W.instead) === this.#end ? at : this.#end;
  }
  /** What it does not name stays as it is: a day alone keeps the hour, an hour alone the day. */
  #newTime(from: number, end: number, ref: ReminderRef): Reading | null {
    if (from >= end) return null;
    const all = new Pieces(this.#all, end).readAll(from, { loose: true });
    const said = this.#one(all, (s) => s);
    if (said === null) return null;
    const { clock, part, day, week, rule, ...rest } = said;
    if (Object.keys(rest).length > 0 || rule !== undefined) return null;
    if (week === true && day === undefined && clock === undefined && part === undefined)
      return change({ shiftMinutes: WEEK_MINUTES }, ref);
    const date = day === undefined && week === undefined ? null : dateOf(said, this.#m);
    if (date === null && (day !== undefined || week !== undefined)) return null;
    let bare: BareHour | undefined;
    let time = '';
    if (clock !== undefined) {
      if (part !== undefined) return null;
      if (clock.is24 === true) time = timeOf(clock.hour * 60 + clock.minute);
      else if (clock.half !== undefined) time = timeOf(hour24(clock.hour, clock.half) * 60 + clock.minute);
      else {
        const { hour, minute } = clock;
        const { otherHalf } = this.#m.parts;
        const found = readBare({ hour, minute, word: this.#m.word, day: 'other' }, otherHalf, 0);
        if (found === null) return null;
        bare = found.bare;
        time = timeOf(found.minutes);
      }
    } else if (part !== undefined) time = this.#m.parts.times[part];
    const at = `${date === null ? '' : date.toString()}${time === '' ? '' : `T${time}`}`;
    return at === '' ? null : change({ when: { at } }, ref, bare);
  }

  /** "An hour later", "push it back 30 minutes". */
  shift(from: number, end: number, ref: ReminderRef = LAST): Reading | null {
    const back = this.#after(from, W.back, end);
    const says = (at: number, to: number): number | null =>
      this.#one(new Pieces(this.#all, to).readAll(at, { loose: true }), minutesIn);
    if (back !== null) {
      const by = says(back, end);
      if (by !== null) return change({ shiftMinutes: by }, ref);
    }
    for (const [phrases, sign] of [
      [EN.span.later, 1],
      [EN.span.earlier, -1],
    ] as const) {
      const at = end - 1;
      if (at <= from || !endsOf(this.#all, at, end, phrases).includes(end)) continue;
      const by = says(back ?? from, at);
      if (by !== null) return change({ shiftMinutes: sign * by }, ref);
    }
    return null;
  }

  /** "Not next week", "skip Friday", "not on Fridays". */
  not(): Reading | null {
    const at = this.#after(0, W.not);
    if (at === null) return null;
    const said = this.#one(new Pieces(this.#all, this.#end).readAll(at), (s) => s);
    if (said === null) return null;
    const { day, week, rule, isThis, part, ...rest } = said;
    if (Object.keys(rest).length > 0 || isThis !== undefined || part !== undefined) return null;
    if (rule !== undefined) {
      const isDays =
        rule.freq === 'WEEKLY' && rule.interval === undefined && day === undefined && week !== true;
      return isDays && rule.byDay !== undefined ? change({ rule: '', except: rule.byDay }) : null;
    }
    const from = dateOf(said, this.#m);
    if (from === null) return null;
    const to = week === true && day === undefined ? from.add({ days: 6 }) : from;
    return change({ skip: { from: from.toString(), to: to.toString() } });
  }
  onlyOn(): Reading | null {
    const at = this.#after(0, W.only) ?? this.#after(this.#after(0, W.no) ?? 0, W.only);
    if (at === null) return null;
    // "Only on weekdays" has its "on" in both phrases.
    for (const from of [at, at - 1]) {
      const said = this.#one(new Pieces(this.#all, this.#end).readAll(from), (s) => s);
      const rule = said === null || Object.keys(said).length !== 1 ? undefined : said.rule;
      if (rule?.byDay !== undefined) return change({ rule: ruleText(rule, null, null) });
    }
    return null;
  }

  #one<T>(all: readonly Said[], take: (s: Said) => T | undefined): T | null {
    const found = new Map(
      all.flatMap((s) => {
        const v = take(s);
        return v === undefined ? [] : [[JSON.stringify(v), v] as const];
      }),
    );
    const [one, ...more] = found.values();
    return one === undefined || more.length > 0 ? null : one;
  }
}
function minutesIn(s: Said): number | undefined {
  if (Object.keys(s).length !== 1) return undefined;
  if (s.span !== undefined) return s.span;
  return s.day?.is === 'ahead' ? s.day.days * 24 * 60 : undefined;
}
