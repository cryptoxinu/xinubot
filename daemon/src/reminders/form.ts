import type { JsonObject } from '@xinu/proto';

/** A time on the clock where the owner is, `2027-01-19T09:00`, or an instant that ends in `Z`. */
export type LocalTime = string;

/** What a reminder waits for (contracts, 13.21). Those that are not listed here come with L91b. */
export type When =
  | { at: LocalTime }
  /** The recurrence text of the calendar standard. `except`: days, or `holidays`. */
  | { every: string; except?: string[] }
  | { place: string; on: 'arrive' | 'leave' };

export interface Nag {
  everyMinutes: number;
  mostADay: number;
  until: number;
}
export interface ReminderForm {
  text: string;
  when: When;
  nag?: Nag;
  tz: string;
}

export const PARTS = [
  ...(['morning', 'noon', 'after_lunch', 'afternoon'] as const),
  ...(['end_of_day', 'evening', 'tonight', 'night'] as const),
] as const;
export type DayPart = (typeof PARTS)[number];

/** The hours of the owner's day, the row `dayparts` of `owner_state` (R-494, R-495). */
export interface DayParts {
  times: Record<DayPart, string>;
  /** When a day is named and no hour, by space. */
  dayAlone: { work?: string; personal?: string };
  /** Bare hours that mean the half which the table does not give. */
  otherHalf: number[];
  counts: JsonObject;
}

/** An hour of which nothing said the half of the day, and why code took the one it took. */
export interface BareHour {
  hour: number;
  minute: number;
  took: 'am' | 'pm';
  why: 'table' | 'word' | 'habit' | 'replaced';
}

/** What code took a time from where the owner named no full one (rule 64): `part:morning`, `hour:2:pm`, or a day alone. */
export type ReadAs = `part:${DayPart}` | `hour:${number}:${'am' | 'pm'}` | 'day';

/** `at`: its next time, as a day or as `T17:00`. A `?` behind it: the hour was bare, and either half fits. */
export type ReminderRef = { card: string } | { last: true } | { words: string[] } | { at: string };
/**
 * A change of a reminder that is there (R-496). What it does not name stays: `at` may be a day alone, `2027-01-22`, or a time
 * alone, `T17:00`, and a `rule` may hold only the parts that change.
 */
export type ReminderChange =
  | { when: When }
  | { shiftMinutes: number }
  /** Both days count. */
  | { skip: { from: string; to: string } }
  | { rule: string; except?: string[] }
  | { pause: { until?: string } }
  | { resume: true }
  | { end: 'occurrence' | 'all' }
  | { done: true }
  /** One that its condition kept away comes all the same. */
  | { anyway: true }
  /** The owner's yes to a real alarm that a bot thought of (R-641). */
  | { alarm: true };

/** What code makes of a sentence with every word of it accounted for. */
export type Reading =
  /** `alarm`: the owner asked for a real one (R-641). */
  | { form: ReminderForm; bare?: BareHour; readAs?: ReadAs; alarm?: true }
  | { snooze: When; bare?: BareHour }
  | { held: true }
  | { change: ReminderChange; ref: ReminderRef; bare?: BareHour }
  | { parts: Partial<DayParts> };
