import { readChange } from './change-words.ts';
import { minutesOf, timeOf } from './dayparts.ts';
import {
  type BareHour,
  type DayPart,
  type DayParts,
  type Nag,
  PARTS,
  type Reading,
  type When,
} from './form.ts';
import { core, isWhole, meaning, only } from './meaning.ts';
import { Pieces, type Said } from './pieces.ts';
import type { Moment } from './resolve.ts';
import { isOneThing } from '../runtime/one-thing.ts';
import { EN, HALVES, type Token, endsOf, holds, longestOf, tokensOf } from './words.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A sentence longer than this is talk. */
const MOST_WORDS = 60;
/** R-447: how often, how many in a day, and for how long. */
const NAG = { everyMinutes: 30, mostADay: 12, days: 14, least: 5, most: 1440 };

/** Everything that code reads of the owner's words about reminders (R-494 to R-497). It is English and nothing else. */
export interface Grammar {
  /** Null when a word is left over, or when it can be meant in two ways: then a model reads the sentence. */
  read(text: string, now: number, zone: string, parts: DayParts, space?: string): Reading | null;
}

export const grammar: Grammar = {
  read(text, now, zone, parts, space = 'personal') {
    const { rest, isSure } = withoutAlarm(text);
    if (rest !== null) {
      const said = isSure ? grammar.read(rest, now, zone, parts, space) : null;
      return said !== null && 'form' in said ? { ...said, alarm: true } : null;
    }
    const all = tokensOf(text);
    if (all.length === 0 || all.length > MOST_WORDS || /[\n\r]/.test(text.trim())) return null;
    // Two sentences are two things.
    if (/[.!?…]["”']?\s+\S/u.test(text.replaceAll(/\b([ap])\.m\.(?=\s)/gi, '$1.m'))) return null;
    if (isWhole(all, EN.held)) return { held: true };
    const m: Moment = { now, zone, parts, space, word: halfWord(all) };
    return readParts(all) ?? readReminder(text, all, m) ?? readChange(all, m) ?? readSnooze(all, m);
  },
};

/**
 * "... with a real alarm" at the end is no part of the text (R-641). "With an alarm" can be the clock that is to be bought, so a
 * model reads that sentence.
 */
function withoutAlarm(text: string): { rest: string | null; isSure: boolean } {
  const [whole, how = ''] =
    /[\s,]+(as an? (?:real )?|with an? (?:real )?)alarm(?:,? please)?[.!]?\s*$/i.exec(text) ?? [];
  return whole === undefined
    ? { rest: null, isSure: false }
    : { rest: text.slice(0, -whole.length), isSure: /^as|real/i.test(how) };
}

/** A word that says which half of the day a bare hour is in. With one of each nothing is said. */
function halfWord(all: readonly Token[]): 'am' | 'pm' | null {
  const [am, pm] = [holds(all, HALVES.morning), holds(all, HALVES.evening)];
  return am === pm ? null : am ? 'am' : 'pm';
}

// -- "Remind me to ..."

type Kind = 'remind' | 'forget' | 'wake' | 'nag';
const KINDS = ['nag', 'forget', 'wake', 'remind'] as const satisfies readonly Kind[];

function readReminder(text: string, whole: readonly Token[], m: Moment): Reading | null {
  const all = core(whole);
  for (let i = 0; i < all.length; i++)
    for (const kind of KINDS)
      for (const after of endsOf(all, i, all.length, EN.lead[kind])) {
        const found = behindLead(text, all, { lead: i, after, kind }, m);
        if (found !== null) return found;
      }
  return null;
}

interface Lead {
  lead: number;
  after: number;
  kind: Kind;
}
/** What is said about when can stand before the lead, between it and the text, and at the end. All of it is one. */
function behindLead(text: string, all: readonly Token[], l: Lead, m: Moment): Reading | null {
  const front = l.lead === 0 ? [{}] : new Pieces(all, l.lead).readAll(0);
  if (front.length === 0) return null;
  const texts: { from: number; middle: Said[]; isAbout: boolean }[] = [];
  for (let at = l.after; at <= all.length; at++) {
    // "Set a reminder for 5 to call Ana"
    const start = at > l.after ? (longestOf(all, l.after, at, ['for']) ?? l.after) : at;
    const middle = at === l.after ? [{}] : new Pieces(all, at).readAll(start, { loose: start > l.after });
    if (middle.length === 0) continue;
    const to = longestOf(all, at, all.length, EN.to);
    const about = longestOf(all, at, all.length, EN.about);
    if (l.kind === 'wake') texts.push({ from: at, middle, isAbout: false });
    else if (to !== null) texts.push({ from: to, middle, isAbout: false });
    else if (l.kind === 'forget' && at === l.after) texts.push({ from: at, middle, isAbout: false });
    else if (about !== null) texts.push({ from: about, middle, isAbout: true });
    else if (/:\s*$/.test(between(text, all, at))) texts.push({ from: at, middle, isAbout: false });
  }
  for (const t of texts) {
    const found = withText(text, all, { ...t, kind: l.kind, front }, m);
    if (found !== null) return found;
  }
  return null;
}
const between = (text: string, all: readonly Token[], at: number): string =>
  text.slice(all[at - 1]?.to ?? 0, all[at]?.from ?? 0);

interface Split {
  from: number;
  kind: Kind;
  isAbout: boolean;
  front: Said[];
  middle: Said[];
}
function withText(text: string, whole: readonly Token[], s: Split, m: Moment): Reading | null {
  const { to: end, isUntilDone } = untilDone(whole, s.from);
  const all = whole.slice(0, end);
  if (s.kind === 'wake') {
    const back = s.from === end ? [{}] : new Pieces(all, end).readAll(s.from);
    return formOf(EN.wake_text, combined([s.front, s.middle, back]), { ...s, isUntilDone }, m);
  }
  // The longest end that says only when.
  for (let at = s.from + 1; at <= end; at++) {
    const back = at === end ? [{}] : new Pieces(all, end).readAll(at);
    if (back.length === 0) continue;
    const words = all.slice(s.from, at);
    if (!isText(words, at < end, s.isAbout)) return null;
    const said = text.slice(words[0]?.from, words.at(-1)?.to);
    if (!isOneThing(said)) return null;
    const shown = said.slice(0, 1).toUpperCase() + said.slice(1);
    const before = combined([s.front, s.middle]);
    return formOf(shown, withBack(before, back), { ...s, isUntilDone }, m);
  }
  return null;
}
/** "... until it's done" at the end. */
function untilDone(all: readonly Token[], from: number): { to: number; isUntilDone: boolean } {
  for (let i = from; i < all.length; i++)
    if (endsOf(all, i, all.length, EN.until_done).includes(all.length)) return { to: i, isUntilDone: true };
  return { to: all.length, isUntilDone: false };
}

/** Whether these words can be the text and nothing in them speaks of a time, a condition or another person's sentence. */
function isText(words: readonly Token[], hasTimeBehind: boolean, isAbout: boolean): boolean {
  const last = words.at(-1)?.word ?? '';
  const first = words[0]?.word ?? '';
  const inside = new Pieces(words, words.length);
  const own = [...HALVES.morning, ...HALVES.evening].filter((p) => p.includes(' '));
  for (let i = 0; i < words.length;) {
    const known = longestOf(words, i, words.length, own);
    if (known !== null) {
      i = known;
      continue;
    }
    const word = words[i]?.word ?? '';
    if (EN.never_text.includes(word) || inside.beginsAt(i)) return false;
    if (EN.near_number.includes(word) && /^\d/.test(words[i + 1]?.word ?? '')) return false;
    if (hasTimeBehind && EN.said_text.includes(word)) return false;
    i++;
  }
  if (EN.open_end.includes(last)) return false;
  if (!hasTimeBehind) return true;
  // "The meeting at three": the time may be that of the meeting.
  if (EN.has_time.includes(last) || EN.sets_time.includes(first)) return false;
  return !(EN.may_have_time.includes(last) && (isAbout || EN.goes.includes(first)));
}

/** "At 5 to call Ana tomorrow" has two meanings: an hour that stands before the text wants its day there, too. */
const withBack = (before: readonly Said[], back: readonly Said[]): Said[] =>
  before.flatMap((b) =>
    combined([[b], back.filter((k) => b.clock === undefined || b.day !== undefined || k.day === undefined)]),
  );
function combined(sides: readonly Said[][]): Said[] {
  let all: Said[] = [{}];
  for (const side of sides)
    all = all.flatMap((a) =>
      side.flatMap((b) => (Object.keys(b).some((k) => k in a) ? [] : [{ ...a, ...b }])),
    );
  return all;
}

function formOf(
  text: string,
  said: readonly Said[],
  { kind, isUntilDone }: { kind: Kind; isUntilDone: boolean },
  m: Moment,
): Reading | null {
  if (said.length === 0) return null;
  const every = said[0]?.interval;
  const isNag = kind === 'nag' || isUntilDone;
  if (every !== undefined && (!isNag || every < NAG.least || every > NAG.most)) return null;
  const everyMinutes = every ?? NAG.everyMinutes;
  const whens = said.map(withoutInterval);
  const isBare = whens.every((w) => Object.keys(w).length === 0);
  // "Nag me to pay the rent" begins after the first distance.
  const found = isNag && isBare ? only([{ span: everyMinutes }], m) : only(whens, m);
  if (found === null) return null;
  const { when, bare, readAs } = found;
  const guessed = { ...(bare === undefined ? {} : { bare }), ...(readAs === undefined ? {} : { readAs }) };
  if (!isNag) return { form: { text, when, tz: 'owner' }, ...guessed };
  if (!('at' in when)) return null;
  const nag: Nag = {
    everyMinutes,
    mostADay: NAG.mostADay,
    until: instantOf(when.at, m.zone) + NAG.days * DAY,
  };
  return { form: { text, when, nag, tz: 'owner' }, ...guessed };
}
function withoutInterval(said: Said): Said {
  const rest = { ...said };
  delete rest.interval;
  return rest;
}
const instantOf = (at: string, zone: string): number =>
  at.endsWith('Z')
    ? Temporal.Instant.from(at).epochMilliseconds
    : Temporal.PlainDateTime.from(at).toZonedDateTime(zone).epochMilliseconds;

// -- "Not now, after lunch"

function readSnooze(whole: readonly Token[], m: Moment): Reading | null {
  const all = core(whole);
  for (const lead of [...endsOf(all, 0, all.length, EN.snooze.lead), 0]) {
    const from = longestOf(all, lead, all.length, EN.snooze.for) ?? lead;
    const found = meaning(all, from, all.length, m, from > 0);
    if (found !== null && !('every' in found.when)) return snoozed(found);
  }
  return null;
}
const snoozed = ({ when, bare }: { when: When; bare?: BareHour }): Reading => ({
  snooze: when,
  ...(bare === undefined ? {} : { bare }),
});

// -- "Morning means 7 for me"

function readParts(whole: readonly Token[]): Reading | null {
  const all = core(whole);
  const start = longestOf(all, 0, all.length, EN.means.for_me) ?? 0;
  for (const part of PARTS)
    for (const named of endsOf(all, start, all.length, EN.parts[part].names)) {
      const at = longestOf(all, named, all.length, EN.means.means);
      if (at === null) continue;
      const end = all.findIndex(
        (_, i) => i >= at && endsOf(all, i, all.length, EN.means.for_me).includes(all.length),
      );
      const time = clockOf(all, at, end < 0 ? all.length : end, part);
      if (time !== null) return { parts: { times: { [part]: time } as Record<DayPart, string> } };
    }
  return null;
}
/** The hour in the half in which this part lies. */
function clockOf(all: readonly Token[], from: number, to: number, part: DayPart): string | null {
  const times = new Set<string>();
  for (const { clock, ...rest } of new Pieces(all, to).readAll(from, { loose: true })) {
    if (clock === undefined || Object.keys(rest).length > 0) continue;
    const usual = minutesOf(EN.parts[part].time);
    const isGiven = clock.is24 === true || clock.half !== undefined;
    const base = ((isGiven && clock.is24 === true ? clock.hour : clock.hour % 12) * 60 + clock.minute) % 1440;
    const all12 = isGiven ? [base + (clock.half === 'pm' ? 720 : 0)] : [base, base + 720];
    const [near] = all12.sort((a, b) => Math.abs(a - usual) - Math.abs(b - usual));
    // Six hours away it is no longer that part of the day.
    if (near !== undefined && Math.abs(near - usual) < 360) times.add(timeOf(near));
  }
  const [one, ...more] = times;
  return one === undefined || more.length > 0 ? null : one;
}
