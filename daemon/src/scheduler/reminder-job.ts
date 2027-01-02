import type { JsonObject, ReminderAnswer, ReminderChange, ReminderOther } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { AutomationId } from './automation.ts';
import type { Occurrence, Stored } from './rows.ts';
import type { Asked } from './versions.ts';
import { type Extras, extrasFault } from './reminder-form.ts';
import { type JobInput, type JobOutput, registerJob } from './registries.ts';

export const REMINDER = 'reminder';
export const REMINDER_CHARS = 500;
/** What comes later than this says when it was due. */
const LATE_MS = 5 * 60_000;

/** The parameters of the job. The text is the owner's or a bot's, and nothing ever reads it as an order. */
export interface ReminderParams extends Extras {
  text: string;
  /** How often it comes, in words of ours. */
  every?: string;
  /** What was being read when a bot made it. */
  source?: string;
}
export const reminderParams = (p: JsonObject): ReminderParams => p as unknown as ReminderParams;

/** One firing by a name that a device can hold, whether it has come yet or not. */
export const firingIdOf = ({ bot, slug }: AutomationId, key: string): string => `rem:${bot}/${slug}:${key}`;
/** The key in it, or null when it is of another reminder. */
export function keyIn(id: AutomationId, firingId: string): string | null {
  const start = firingIdOf(id, '');
  return firingId.startsWith(start) && firingId.length > start.length ? firingId.slice(start.length) : null;
}
/** The reminder in it and its key, whichever it is of. */
export function reminderOf(firingId: string): (AutomationId & { key: string }) | null {
  const [, bot, slug, key] = /^rem:([^/:]+)\/([^/:]+):(.+)$/s.exec(firingId) ?? [];
  return bot === undefined || slug === undefined || key === undefined ? null : { bot, slug, key };
}

export interface ReminderFiring extends AutomationId {
  firingId: string;
  occurrenceId: string;
  dueAt: number;
}
export type BeforeReminder = 'fire' | 'skip' | { moveTo: number };
/** L91a: what is asked in the transaction in which a reminder comes, before anybody sees it. */
export interface ReminderChecks {
  before(t: Tx, f: ReminderFiring): BeforeReminder;
}
/** What the owner says about one, and the typed change that an app sends (R-496). `said`: when, on the device. */
export interface SaidOfOne {
  change?: ReminderChange;
  words?: string;
  firingId?: string;
  said?: number;
}
/** Reads the owner's words about reminders and carries out what they change (L91a). */
export interface ReminderWords {
  make(t: Tx, m: { space: string; words: string; said?: number }, from: Asked): ReminderAnswer;
  change(t: Tx, s: Stored, o: SaidOfOne, from: Asked): ReminderAnswer;
  /** Words that say until when, such as "after lunch". */
  snooze(t: Tx, s: Stored, o: SaidOfOne & { words: string }, from: Asked): ReminderAnswer;
  /** What the second button of a line does. */
  other(t: Tx, cardId: string, deviceId: string): void;
  /** Rule 63: what an hour can mean as well, of which nothing said the half of the day. */
  otherHalf(r: Reader, id: AutomationId, readAs: string | undefined): ReminderOther | undefined;
  /** The owner has given another time to one that was read as `readAs` (rule 64). */
  corrected(t: Tx, id: AutomationId, readAs: string | undefined, from: Asked): void;
  /** One was seen to be done: a line, with the way back. Or one did not come: a line, with the tap that brings it. */
  tellDone(t: Tx, s: Stored, text: string, other?: ReminderOther & { about: string }): void;
}
declare module '../host.ts' {
  interface PortMap {
    reminderChecks: ReminderChecks;
    reminderWords: ReminderWords;
  }
}

function check(p: JsonObject): void {
  const { text, every, source, ...rest } = p;
  const isShort = (v: unknown, most: number): boolean =>
    typeof v === 'string' && v.trim() !== '' && v.length <= most;
  const fits =
    isShort(text, REMINDER_CHARS) &&
    (every === undefined || isShort(every, 200)) &&
    (source === undefined || isShort(source, 300));
  if (!fits) throw new XinuError('invalid_argument', 'a reminder has a text of 1 to 500', { field: 'text' });
  const fault = extrasFault(rest);
  if (fault !== null) throw new XinuError('invalid_argument', fault, { field: 'job' });
}

function run(i: JobInput, params: JsonObject): Promise<JobOutput> {
  const { text, every, source } = reminderParams(params);
  const id = { bot: i.bot, slug: i.automation };
  const body = {
    ...{ ...id, firingId: firingIdOf(id, i.key), text, dueAt: i.dueAt },
    ...(i.now - i.dueAt > LATE_MS ? { late: true } : {}),
    ...(every === undefined ? {} : { every }),
    ...(source === undefined ? {} : { source }),
  };
  return Promise.resolve({ result: 'report', card: { kind: 'reminder', body } });
}

/** What a reminder itself says about a firing, and what follows from one that has come. */
export interface OwnChecks {
  before(t: Tx, o: Occurrence): BeforeReminder | null;
  came(t: Tx, o: Occurrence): void;
}
/** In `wire`. A reminder is an automation that only code runs (rule 48). */
export function registerReminderJob(own: OwnChecks, checks: () => ReminderChecks | null): void {
  registerJob(REMINDER, run, {
    ...{ check, effectOf: () => 'free', onTime: true, endsItself: true },
    describe: (p) => [
      { text: reminderParams(p).alarm === true ? 'Reminds you with an alarm: ' : 'Reminds you: ' },
      { name: reminderParams(p).text },
    ],
    before: (t, o) =>
      own.before(t, o) ??
      checks()?.before(t, {
        ...{ bot: o.bot, slug: o.slug, occurrenceId: o.id, dueAt: o.dueAt },
        firingId: firingIdOf(o, o.key),
      }) ??
      'fire',
    ended: (t, o, _, cardId) => {
      if (cardId !== null) own.came(t, o);
    },
  });
}
