import type { Json, Labels, TripCard, TripSegment } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { TRIPS } from './domains.ts';
import { type Gap, gapsOf } from './gaps.ts';
import { labelsOfRows } from './query.ts';
import { findCollection, liveRows, maySee } from './rows.ts';
import { type Segment, type When, dayOfWhen, hourOfWhen, ofTrip, segmentOf } from './segments.ts';
import { folded } from './values.ts';

/** A journey as its card shows it, by code (rule 27). */
export interface Trip {
  card: TripCard;
  gaps: Gap[];
  labels: Labels;
}

/** A stay of which nobody has said the hour is shown by its day alone. */
function shownWhen(s: Segment, when: When | null): Json {
  if (when === null) return null;
  const { timeZone } = when;
  return s.kind === 'hotel' && hourOfWhen(when) === '00:00'
    ? { local: dayOfWhen(when), timeZone }
    : { ...when };
}
const partOf = (s: Segment): TripSegment => ({
  ...{
    recordId: s.id as TripSegment['recordId'],
    kind: s.kind,
    provider: s.provider,
    reference: s.reference,
  },
  ...{ service: s.service, start: shownWhen(s, s.start), end: shownWhen(s, s.end) },
  ...{ startPlace: s.startPlace, endPlace: s.endPlace, status: s.status },
  ...(s.hours === '' ? {} : { hours: s.hours }),
});

/** Null: no row has this journey. */
export function tripOf(r: Reader, space: string, name: string): Trip | null {
  const c = findCollection(r, space, TRIPS);
  if (c === null) return null;
  const rows = liveRows(r, c);
  const parts = ofTrip(name, rows.map(segmentOf));
  const [first] = parts;
  if (first === undefined) return null;
  const gaps = gapsOf(parts);
  const ids = new Set(parts.map((s) => s.id));
  return {
    card: {
      ...{ trip: first.trip, segments: parts.map(partOf) },
      gaps: gaps.map(({ date, problem }) => ({ date, problem })),
    },
    gaps,
    labels: labelsOfRows(
      r,
      c,
      rows.filter((x) => ids.has(x.id)),
    ),
  };
}

/** The cards of this journey in this chat that the owner still sees. */
const openCards = (r: Reader, threadId: string, name: string): string[] =>
  r
    .prepare(
      "SELECT id, body FROM cards WHERE thread_id = ? AND kind = 'trip' AND state = 'open' ORDER BY id",
    )
    .all([threadId])
    .filter((c) => folded((JSON.parse(String(c['body'])) as TripCard).trip) === folded(name))
    .map((c) => String(c['id']));

/** Shows the journey as it is now. An older card of it says something else by now, so it goes. */
export function putTrip(t: Tx, { threadId, runId }: { threadId: string; runId: string }, trip: Trip): string {
  for (const id of openCards(t, threadId, trip.card.trip)) t.updateCard(id, { state: 'superseded' });
  return t.putCard({ threadId, runId, kind: 'trip', body: trip.card, createdBy: 'bot', labels: trip.labels });
}
/** An edit, a decision or an Undo has no chat of its own. Refresh only cards already shown in this space. */
export function refreshTrips(t: Tx, space: string, before: string, after: string): void {
  const names = new Set([before, after].filter(Boolean).map(folded));
  if (names.size === 0) return;
  const open = t
    .prepare(
      `SELECT c.id, c.thread_id, h.bot, c.body ->> 'trip' AS name FROM cards c JOIN threads h ON h.id = c.thread_id
     WHERE h.space = ? AND c.kind = 'trip' AND c.state = 'open'`,
    )
    .all([space])
    .filter((row) => names.has(folded(String(row['name']))));
  if (open.length === 0) return;
  const c = findCollection(t, space, TRIPS);
  const current = new Map([...names].map((name) => [name, tripOf(t, space, name)]));
  for (const row of open) {
    const id = String(row['id']);
    const name = folded(String(row['name']));
    let now = current.get(name);
    // A rename of the last part can keep the old card unless this chat already shows its destination.
    if (
      now === null &&
      after !== '' &&
      !open.some((x) => x['thread_id'] === row['thread_id'] && folded(String(x['name'])) === folded(after))
    )
      now = current.get(folded(after));
    if (now == null || c === null || !maySee(t, c, String(row['bot'])))
      t.updateCard(id, { state: 'superseded' });
    else t.updateCard(id, { body: now.card, labels: now.labels });
  }
}
