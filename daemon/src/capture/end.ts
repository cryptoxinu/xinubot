import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { onQuestion, putQuestion } from '../gateway/asked.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { askedOf, askedOn, atRest, bringBack, putAway } from '../trackers/at-rest.ts';
import { aimsIn } from '../trackers/aims/rows.ts';
import { collectionsIn, liveRows } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';
import { aboutOf, remember, settled, trackerBehind } from './behind.ts';
import { dayWords, isLog, isShipped, labelsOf, nameOf } from './entry.ts';
import {
  type Entry,
  type Figure,
  dayNumber,
  entriesOf,
  figureOf,
  figureWords,
  measuredBy,
} from './series.ts';

export const KEEP = 'Keep';
export const CLOSE = 'Close';
const DAY_MS = 24 * 60 * 60_000;
/** Without an answer for so long, it is put away. */
const WAITS_MS = 14 * DAY_MS;
/** So many days of silence say nothing yet. */
const LEAST_SILENCE = 14;
const TIMES_USUAL = 3;

/** Why a tracker is asked about, and how long it has been over. */
interface Over {
  prompt: string;
  /** The end that the owner has named comes before one that is only silence. */
  isNamed: boolean;
  days: number;
}

const TRACKER_END = 'tracker_end';
type Tracker = Pick<Collection, 'space' | 'slug'>;
const timed = (r: Reader, c: Tracker): boolean =>
  aimsIn(r, { space: c.space, collection: c.slug }).some(
    ({ what }) => what.until !== undefined || what.every !== undefined,
  );
const silencePrompt = (slug: string): string => `Still tracking ${nameOf(slug)}?`;

/** The aim answers a silence, but not an end the owner named or a choice already made. */
export function withdrawSilence(t: Tx, c: Tracker, now: number): void {
  const { card } = askedOf(t, c);
  if (card === null || !timed(t, c)) return;
  if (openEnd(t, card, c.slug) === 'silence') bringBack(t, c, now);
}

/** Older questions have only the words of the prompt to tell the two reasons apart. */
function openEnd(r: Reader, card: string, slug: string): 'silence' | 'named' | null {
  const row = r
    .prepare(
      `SELECT coalesce(q.position ->> 'silence', c.body ->> 'prompt' = ?) AS silence
       FROM cards c LEFT JOIN cursors q ON q.stream = 'card:' || c.id AND q.account_id = 'question:${TRACKER_END}'
       WHERE c.id = ? AND c.state = 'open'`,
    )
    .get([silencePrompt(slug), card]);
  return row === undefined ? null : row['silence'] === 1 ? 'silence' : 'named';
}

/** In `wire`. It is over when the tracker is gone, or was put away or kept by other means (`trackers/at-rest.ts`). */
export function onTrackerEnd(): void {
  onQuestion(TRACKER_END, {
    over: (r, { cardId }) => {
      const c = trackerBehind(r, cardId);
      return c !== null && askedOf(r, c).card === cardId ? null : 'That log is not there any more.';
    },
  });
}

/** A tracker ends itself (rule 59): one row asks, and with no answer it is put away. Its rows stay. */
export class TrackerEnds {
  readonly #clock: Pick<Clock, 'now'>;
  constructor(clock: Pick<Clock, 'now'>) {
    this.#clock = clock;
  }

  /** Once a day. At most one is asked about, so that no morning is full of these. */
  look(t: Tx): void {
    const now = this.#clock.now();
    const found: { c: Collection; over: Over }[] = [];
    // Those that the owner has answered and nobody has carried out yet, as after a stop.
    const answered = new Set(settled(t));
    for (const c of collectionsIn(t)) {
      // Those of money that ship end with no silence: their rows come from files of the bank and from sheets as well, an
      // old figure is told with its age, and one that was put away would write down no payment any more.
      if (isShipped(c.slug) || atRest(t, c.space).has(c.slug)) continue;
      const { at, card } = askedOf(t, c);
      if (card !== null) {
        if (answered.has(card)) continue;
        const reason = openEnd(t, card, c.slug);
        if (reason === null || touchedAt(t, c) > (at ?? now) || (reason === 'silence' && timed(t, c)))
          bringBack(t, c, now);
        else if (now - (at ?? now) >= WAITS_MS) putAway(t, c, now);
        continue;
      }
      const over = overOf(t, c, at, now);
      if (over !== null) found.push({ c, over });
    }
    found.sort((a, b) => Number(b.over.isNamed) - Number(a.over.isNamed) || b.over.days - a.over.days);
    for (const { c, over } of found) if (this.#ask(t, c, over, now)) return;
  }

  #ask(t: Tx, c: Collection, { prompt, isNamed }: Over, now: number): boolean {
    const threadId = threadOf(t, c) ?? noticeThread(t, [c.space]);
    if (threadId === null) return false;
    const cardId = putQuestion(t, {
      ...{ kind: TRACKER_END, asks: aboutOf(c), threadId, labels: labelsOf(c) },
      ...{ prompt, options: [KEEP, CLOSE], kept: { silence: !isNamed } },
    });
    askedOn(t, c, cardId, now);
    remember(t, { cardId, about: aboutOf(c), now });
    return true;
  }
}

/** The talk in which its last entry was told. */
function threadOf(r: Reader, c: Collection): string | null {
  const row = r
    .prepare(
      `SELECT k.thread_id FROM records x JOIN record_history h ON h.record_id = x.id
         JOIN cards k ON k.id = h.change_id JOIN threads d ON d.id = k.thread_id
       WHERE x.space = ? AND x.collection = ? AND d.archived_at IS NULL ORDER BY h.id DESC LIMIT 1`,
    )
    .get([c.space, c.slug]);
  return row === undefined ? null : String(row['thread_id']);
}

/** `asked`: when the owner was last asked, or said that it goes on. No reason is given twice. */
export function overOf(r: Reader, c: Collection, asked: number | null, now: number): Over | null {
  const zone = ownerZone(r);
  const numberAt = (at: number): number => dayNumber(dayOf(at, zone).name);
  const today = numberAt(now);
  const entries = entriesOf(r, c);
  if (entries.length === 0) return null;
  const { ends } = c.schema;
  const name = nameOf(c.slug);
  if (ends !== undefined && 'on' in ends) {
    const on = dayNumber(ends.on);
    // Until the day that they have named, silence says nothing.
    if (today <= on) return null;
    if (asked === null || numberAt(asked) <= on) {
      const day = dayWords(ends.on, dayOf(now, zone).name);
      return {
        prompt: `${name} was to end ${/^\d/.test(day) ? 'on ' : ''}${day}. Still tracking it?`,
        isNamed: true,
        days: today - on,
      };
    }
  }
  if (ends !== undefined && 'goal' in ends) {
    const reached = reachedAt(c, entries, ends.goal);
    if (reached !== null && (asked === null || asked < reached.at))
      return {
        ...{ prompt: `${name} has reached ${reached.words}. Still tracking it?`, isNamed: true },
        days: today - numberAt(reached.at),
      };
  }
  if (!endsBySilence(c)) return null;
  // While the owner wants to reach a number with it by a day, silence is what they hear of when the aim falls behind.
  if (timed(r, c)) return null;
  const last = Math.max(
    numberAt(touchedAt(r, c)),
    ...entries.map((e) => Math.max(e.day <= today ? e.day : 0, numberAt(e.at))),
  );
  const usual = Math.max(LEAST_SILENCE, TIMES_USUAL * usualGap(entries));
  const since = asked === null ? last : Math.max(last, numberAt(asked));
  // Whoever has kept it through a silence is not asked again before one that is as long.
  const silence = today - since;
  return silence >= Math.max(usual, since - last)
    ? { prompt: silencePrompt(c.slug), isNamed: false, days: silence }
    : null;
}

/**
 * Without an end of its own a tracker ends by silence (rule 59) when it is a log or reads what the owner says: that is what
 * stops with it. A list that is only looked after, such as the names of a pipeline, has nothing that could stop.
 */
const endsBySilence = ({ schema }: Collection): boolean =>
  isLog(schema) ||
  (schema.capture ?? []).length > 0 ||
  (schema.ends !== undefined && 'silence' in schema.ends);

/** When a row was last written. In a log each entry is a row; elsewhere what the owner tells often changes one that is there. */
const touchedAt = (r: Reader, c: Collection): number =>
  isLog(c.schema) ? 0 : Math.max(0, ...liveRows(r, c).map((x) => x.updatedAt));

/** The days between two entries, in the middle of all of them. */
function usualGap(entries: readonly Entry[]): number {
  const days = [...new Set(entries.map((e) => e.day))].sort((a, b) => a - b);
  const gaps = days.slice(1).map((d, i) => d - (days[i] ?? d));
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)] ?? 0;
}

type Goal = { field: string; op: 'gte' | 'lte'; value: unknown };
/** The entry with which a goal was reached: by all of them together when they add up, else by one alone. */
function reachedAt(
  c: Collection,
  entries: readonly Entry[],
  goal: Goal,
): { at: number; words: string } | null {
  const by = measuredBy(c, goal.field);
  if (by === null) return null;
  const wanted = figureOf({ data: { [goal.field]: goal.value as never } }, by);
  if (wanted === null) return null;
  const isSum = by.adds && goal.op === 'gte';
  let sum = 0;
  for (const e of entries) {
    const figure: Figure | null = figureOf(e, by);
    if (figure === null || figure.currency !== wanted.currency) continue;
    sum += figure.n;
    const n = isSum ? sum : figure.n;
    if (goal.op === 'gte' ? n >= wanted.n : n <= wanted.n)
      return { at: e.at, words: figureWords(wanted, by) };
  }
  return null;
}
