import type { Figure } from '../../capture/series.ts';
import type { Condition } from '../types.ts';

export const EVERY = ['week', 'month', 'quarter', 'year'] as const;
export type Every = (typeof EVERY)[number];
/** `entries`: how many rows. `sum`: what a field of them adds up to. `now`: where the newest of them stands. */
export type Counts = 'entries' | 'sum' | 'now';

/** What an aim is about, as code has checked it. No word of the owner or of the model stands in it. */
export interface What {
  counts: Counts;
  /** Of a sum and of a level: the figure that is looked at. */
  field?: string;
  where: Condition[];
  goal: Figure;
  /** Where it stood on the day `from`, before anything of that day. */
  start: number;
  /** The first day whose rows count. */
  since: string;
  /** From this day on the way to the goal is drawn: that on which the owner said it, or a later one. */
  from: string;
  /** The last day. None: whenever it comes. */
  until?: string;
  /** It begins anew with each of these, and `since`, `from` and `start` are those of the first. */
  every?: Every;
  /** "This year": the time is spoken of by this name while it lasts. */
  within?: Every;
}
export type Told = 'behind' | 'reached';
export interface Aim {
  n: number;
  space: string;
  collection: string;
  what: What;
  /** Earlier backups held only What, without its message or notice state. */
  before: (What & { said?: string; period?: string; told?: Told | null }) | null;
  period: string;
  told: Told | null;
  cardId: string | null;
  said: string;
  bot: string;
  createdAt: number;
  droppedAt: number | null;
}

/** Where an aim stands on a day, by the rows as they are now. */
export interface State {
  level: number;
  /** The days that count now. */
  since: string;
  from: string;
  until?: string;
  start: number;
  /** Where it would be on course. None: it has no last day, or its time has not begun. */
  due?: number;
  /** On its way it is so far behind that the owner hears of it. */
  isBehind: boolean;
  /** Without any allowance. */
  isOnCourse: boolean;
  isReached: boolean;
  /** Its last day is over. */
  isOver: boolean;
}
