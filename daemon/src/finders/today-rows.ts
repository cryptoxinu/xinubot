import type { TodayAction, TodayMore, TodayRow } from '@xinu/proto';
import { type OpenPart, registerTodayPart } from '../attention/today-parts.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Visibility } from '../gateway/private.ts';
import { isReady } from './book.ts';
import { isBeingLookedThrough } from './looked.ts';
import { findsWhere } from './rows.ts';
import { type Able, choicesOf } from './shown.ts';
import type { Find, NoticedKind } from './types.ts';
import { worthOf, weigh } from './worth.ts';

/** On its own day. Before that, what has a day stands with what comes. */
const PART: Readonly<Record<NoticedKind, OpenPart>> = {
  ...{ promise: 'people', waits_for_you: 'people', no_answer: 'people', birthday: 'people' },
  ...{ bill: 'due', renewal: 'due', expiry: 'due', delivery: 'due' },
  ...{
    conflict: 'now',
    meeting: 'now',
    change: 'now',
    repeat: 'prepared',
    prepare: 'prepared',
    travel: 'now',
  },
};
/** So many of one kind of part and space: more than that nobody reads on one screen. The rest stands in the list of them. */
const MOST = 7;
const DAY = 24 * 60 * 60_000;
/** `night`: when this day of the owner's ends. What lies side by side is thought of on the day before as well. */
function placeOf(f: Find, night: number): OpenPart {
  const part = PART[f.kind];
  if (part === 'due') return f.clock !== null && f.clock < night ? 'due' : 'coming';
  if (part === 'now') return f.clock === null || f.clock < night + DAY ? 'now' : 'coming';
  return part;
}
/** What the owner has said yes to is prepared, and shows with what. */
const partOf = (f: Find, night: number): OpenPart => (f.state === 'yes' ? 'prepared' : placeOf(f, night));
/** Its source names a day and no time, so no time is shown for it. */
const isOfDay = (f: Find): boolean => f.fields.day !== undefined && PART[f.kind] !== 'now';

const threadIsSeen = (r: Reader, f: Find, seen: Visibility): boolean => {
  if (f.cardId === null) return true;
  const row = r.prepare('SELECT thread_id FROM cards WHERE id = ?').get([f.cardId]);
  return row === undefined || seen.thread(String(row['thread_id']));
};
function rowOf(r: Reader, f: Find, able: Able): TodayRow {
  const { choices, extra } = choicesOf(f, able);
  const url = f.from.find((x) => x.url !== undefined)?.url;
  const thread =
    f.cardId === null ? undefined : r.prepare('SELECT thread_id FROM cards WHERE id = ?').get([f.cardId]);
  const more: TodayMore[] = ['not_right', 'less', ...(url === undefined ? [] : (['open_source'] as const))];
  // A draft has a talk of its own, and the row leads there.
  const draft = f.prepared.find((p) => p.kind === 'draft' && p.threadId !== undefined)?.threadId;
  const prepared = f.prepared.map((p) => p.text).join('. ');
  return {
    ...{
      id: f.id,
      kind: f.kind,
      title: f.title,
      why: f.state === 'yes' && prepared !== '' ? prepared : f.fields.lines?.join(' · ') || f.why,
    },
    ...(f.clock === null ? {} : { at: f.clock }),
    ...(f.clock !== null && isOfDay(f) ? { wholeDay: true } : {}),
    ...{ actions: choices.map((c): TodayAction => c.act), says: choices.map((c) => c.label), more },
    ...(f.kind === 'change' && extra.length ? { repairs: extra } : {}),
    on: {
      findId: f.id,
      ...(url === undefined ? {} : { url }),
      ...(draft !== undefined
        ? { threadId: draft }
        : f.cardId === null || thread === undefined
          ? {}
          : { cardId: f.cardId, threadId: String(thread['thread_id']) }),
    },
  };
}
/** What code saw to be done stays for the rest of the day, with the way back. */
const closedRow = (f: Find): TodayRow => ({
  ...{
    id: f.id,
    kind: f.kind,
    title: f.kind === 'no_answer' ? (f.fields.closedBy ?? f.title) : `Closed: ${f.title}`,
    why: f.kind === 'no_answer' ? f.title : (f.fields.closedBy ?? f.why),
  },
  ...{ actions: ['undo'], says: ['Undo'], more: [], on: { findId: f.id } },
});

export function registerFindParts(able: (space: string) => Able): void {
  for (const part of ['now', 'due', 'coming', 'people', 'prepared'] as const)
    registerTodayPart(`finds.${part}`, part, (r, space, now, seen) => {
      const day = dayOf(now, ownerZone(r));
      const open = findsWhere(
        r,
        "space = ? AND state IN ('found', 'told', 'yes') AND shows_at <= ? AND ends_at > ? ORDER BY ifnull(clock, ends_at), id",
        [space, now, now],
      ).filter(
        (f) =>
          partOf(f, day.to) === part &&
          isReady(f) &&
          !isBeingLookedThrough(r, f.accountId) &&
          threadIsSeen(r, f, seen),
      );
      const closed = findsWhere(
        r,
        `space = ? AND state = 'closed' AND ((over_at >= ? AND told_at IS NOT NULL) OR (kind = 'no_answer' AND over_at > ?))
           AND json_extract(fields, '$.closedBy') IS NOT NULL ORDER BY over_at DESC`,
        [space, day.from, now - DAY],
      ).filter((f) => placeOf(f, day.to) === part && threadIsSeen(r, f, seen));
      const most = open
        .toSorted((a, b) => worthOf(b, weigh(r, b, now).stage) - worthOf(a, weigh(r, a, now).stage))
        .slice(0, MOST);
      const can = able(space);
      return [
        ...open.filter((f) => most.includes(f)).map((f) => rowOf(r, f, can)),
        ...closed.slice(0, MOST).map(closedRow),
      ];
    });
}
