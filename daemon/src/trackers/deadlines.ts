import type { DigestItem, Json, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Section } from '../scheduler/brief.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { PIPELINE } from './contact.ts';
import { TRIPS } from './domains.ts';
import { dayWords } from './gaps.ts';
import { labelsOfRows } from './query.ts';
import { type Revision, findCollection, isBlank, liveRows, revisionsOf } from './rows.ts';
import { type Segment, type When, beginOf, dayOfWhen, hourOfWhen, isMove, segmentOf } from './segments.ts';
import { type RowOf, textOf } from './types.ts';
import { momentOf, same, shown } from './values.ts';

// The section "Deadlines" of the morning card: what the owner promised and what they booked, out of the rows alone. No model
// writes a word of it, and no bot reads it.

export const DEADLINES = 'Deadlines';
const MOST = 12;
/** With these it is over, so nothing is late. */
const OVER = 'passed';

interface Line {
  title: string;
  summary: string;
  record: string;
  /** What is due the longest stands first. */
  at: string;
}
const itemOf = ({ title, summary, record }: Line, n: number): DigestItem => ({
  ...{ id: `deadlines/${record}/${n}`, title, summary, source: { kind: 'tracker', ref: record } },
  ...{ asksOwner: false, actions: [] },
});

function stepsDue(rows: readonly RowOf[], today: string): Line[] {
  return rows.flatMap(({ id, data }): Line[] => {
    const due = textOf(data['next_step_due']);
    if (due === '' || due > today || textOf(data['stage']) === OVER) return [];
    const who = [textOf(data['firm']), textOf(data['contact'])].filter((x) => x !== '').join(', ');
    return [
      {
        ...{ record: id, at: due, title: textOf(data['next_step']) || 'The next step' },
        summary: `${who} · ${due === today ? 'due today' : `overdue since ${dayWords(due)}`}`,
      },
    ];
  });
}

export const nameOf = (s: Segment): string =>
  [s.provider, isMove(s) ? s.service : ''].filter((x) => x !== '').join(' ');
const SAYS: Readonly<Record<Segment['kind'], readonly [string, string]>> = {
  ...{ flight: ['leaves', 'lands'], hotel: ['begins', 'ends'], car: ['is picked up', 'goes back'] },
  other: ['begins', 'ends'],
};
/** `Lisbon at 09:30`, on the clock of that place. A stay has no hour when nobody has said one. */
const whereOf = (s: Segment, when: When, place: string): string => {
  const hour = s.kind === 'hotel' && hourOfWhen(when) === '00:00' ? '' : `at ${hourOfWhen(when)}`;
  return [hour, place].filter((x) => x !== '').join(', ');
};
/** What begins or ends on this day, by the clock of its own place. */
function partsToday(all: readonly Segment[], now: number): Line[] {
  return all
    .filter((s) => s.status !== 'cancelled')
    .flatMap((s) =>
      ([s.start, s.end] as const).flatMap((when, i): Line[] => {
        if (when === null || dayOfWhen(when) !== dayOf(now, when.timeZone).name) return [];
        // A flight over a day is one line, and that is its start.
        if (i === 1 && isMove(s) && s.start !== null && dayOfWhen(s.start) === dayOfWhen(when)) return [];
        const place = i === 0 ? s.startPlace : s.endPlace || s.startPlace;
        const code = s.reference === '' ? [] : [`code ${s.reference}`];
        return [
          {
            ...{ record: s.id, at: new Date(i === 0 ? beginOf(s) : momentOf(when)).toISOString() },
            title: `${nameOf(s)} ${SAYS[s.kind][i]} today`,
            summary: [whereOf(s, when, place), ...code].filter((x) => x !== '').join(' · '),
          },
        ];
      }),
    );
}

const WORDS: Readonly<Record<string, string>> = {
  ...{
    start: 'Begins',
    end: 'Ends',
    start_place: 'From',
    end_place: 'To',
    service: 'Number',
    status: 'State',
  },
};
/** What a change says to the owner, field by field, for those of when, where and whether. */
export const changeLines = (
  before: Readonly<Record<string, Json>>,
  after: Readonly<Record<string, Json>>,
): string[] =>
  Object.keys(WORDS).flatMap((f) =>
    f in after && !same(before[f], after[f])
      ? [`${WORDS[f]}: ${shown(before[f])} → ${shown(after[f])}.`]
      : [],
  );
/** A change from outside that still holds. What the owner does themself is no news for them. */
export const isNews = (x: Revision): boolean =>
  x.origin !== 'owner' && !isBlank(x) && x.before !== null && x.after !== null && x.undoneBy === null;

/** What mails have changed in the journeys since the last card (rule 25). */
const changedSince = (r: Reader, all: readonly Segment[], since: number, now: number): Line[] =>
  all.flatMap((s) => {
    const until = s.end ?? s.start;
    if (until !== null && momentOf(until) < now) return [];
    return revisionsOf(r, s.id)
      .filter((x) => x.at > since && isNews(x))
      .flatMap((x): Line[] => {
        const lines = changeLines(x.before ?? {}, x.after ?? {});
        return lines.length === 0
          ? []
          : [
              {
                ...{ record: s.id, at: new Date(x.at).toISOString(), summary: lines.join(' ') },
                title: `${nameOf(s)} ${s.status === 'cancelled' ? 'was cancelled' : 'has changed'}`,
              },
            ];
      });
  });

/** For one space. `since`: when the last morning card went out. */
export function deadlinesOf(r: Reader, space: string, now: number, since: number): Section {
  const of = (slug: string): { rows: RowOf[]; labels: (ids: ReadonlySet<string>) => Labels } | null => {
    const c = findCollection(r, space, slug);
    if (c === null) return null;
    const rows = liveRows(r, c);
    return {
      rows,
      labels: (ids) =>
        labelsOfRows(
          r,
          c,
          rows.filter((x) => ids.has(x.id)),
        ),
    };
  };
  const [pipeline, trips] = [of(PIPELINE), of(TRIPS)];
  const segments = (trips?.rows ?? []).map(segmentOf);
  const byTime = (all: Line[]): Line[] => all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const all = [
    // Of today first: a flight does not wait, and a step has waited already.
    ...byTime(partsToday(segments, now)),
    ...byTime(changedSince(r, segments, since, now)),
    ...byTime(stepsDue(pipeline?.rows ?? [], dayOf(now, ownerZone(r)).name)),
  ];
  if (all.length === 0) return { items: [], accounts: [] };
  const shows = all.length > MOST ? all.slice(0, MOST - 1) : all;
  const ids = new Set(shows.map((x) => x.record));
  const labels = [pipeline, trips]
    .flatMap((x) => (x?.rows.some((row) => ids.has(row.id)) === true ? [x.labels(ids)] : []))
    .reduce(unionLabels, NONE);
  const items = shows.map(itemOf);
  if (all.length > shows.length)
    items.push({
      ...{ id: 'deadlines/more', title: `${all.length - shows.length} more` },
      ...{ summary: 'They stand in your trackers.', source: { kind: 'tracker', ref: 'more' } },
      ...{ asksOwner: false, actions: [] },
    });
  // The rows came from mails, so the card goes with the account of any of them.
  return { items, accounts: [...labels.privateSources] };
}
