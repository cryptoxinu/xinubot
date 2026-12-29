import type { Account } from '../../connections/types.ts';
import { midnightOf } from '../../connectors/calendar/time.ts';
import { sourceRef } from '../../connectors/shared/handles.ts';
import type { FeedItem, Somebody } from './types.ts';

/** What one writer said in a conversation on one day is one source, and no longer than this (rule 43). */
export const MOST_CHARS = 4_000;
const DAY_MS = 24 * 60 * 60_000;

export interface Said {
  at: number;
  /** Null: the owner. */
  by: Somebody | null;
  text: string;
}
/** `from` is in it, and `to` is not. */
export interface DayRef {
  conversation: string;
  from: number;
  to: number;
  /** The address of the writer. Null: the owner. */
  by: string | null;
  /** Threads whose replies the service does not list with the conversation. */
  threads?: string[];
}

export const dayBounds = (day: string, zone: string): { from: number; to: number } => ({
  from: midnightOf(day, zone),
  to: midnightOf(Temporal.PlainDate.from(day).add({ days: 1 }).toString(), zone),
});
/** The day before and the day after, for a service that has another zone in mind when it is given a date. */
export const datesAround = (from: number, to: number): { after: string; before: string } => {
  const date = (at: number): string => new Date(at).toISOString().slice(0, 10);
  return { after: date(from - 2 * DAY_MS), before: date(to + 2 * DAY_MS) };
};

export const textOf = (said: readonly Said[]): string =>
  said
    .toSorted((a, b) => a.at - b.at)
    .map((s) => s.text.trim())
    .filter((text) => text !== '')
    .join('\n')
    .slice(0, MOST_CHARS);
export const byOne = (said: readonly Said[], by: string | null): Said[] =>
  said.filter((s) => (s.by?.handle.value ?? null) === by);

/** The sources of one day of a conversation. `other`: the one person in it beside the owner. */
export function itemsOf(
  a: Pick<Account, 'id' | 'space'>,
  day: Omit<DayRef, 'by'>,
  all: readonly Said[],
  other: Somebody | null,
): FeedItem[] {
  const said = all.toSorted((x, y) => x.at - y.at);
  return [...new Set(said.map((s) => s.by?.handle.value ?? null))].flatMap((writer) => {
    const mine = byOne(said, writer);
    const text = textOf(mine);
    if (text === '') return [];
    const by = mine[0]?.by ?? null;
    const ref: DayRef = { ...day, by: writer };
    return [
      {
        item: `${day.conversation}/${day.from}/${writer ?? 'owner'}`,
        ref: { item: JSON.stringify(ref) },
        ...{
          at: Math.max(...mine.map((s) => s.at)),
          by,
          people: by === null && other !== null ? [other] : [],
        },
        ...{ begins: false, said: text },
        labels: {
          ...{ spaces: [a.space], private: true, untrusted: by !== null },
          privateSources: [sourceRef(a.id, day.conversation)],
        },
      },
    ];
  });
}
export function dayIn(item: string | undefined): DayRef | null {
  if (item === undefined) return null;
  const x = JSON.parse(item) as Partial<DayRef>;
  const { conversation, from, to, by, threads } = x;
  return conversation === undefined || from === undefined || to === undefined || by === undefined
    ? null
    : { conversation, from, to, by, ...(threads === undefined ? {} : { threads }) };
}
