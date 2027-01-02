import type { Reader } from '../engine/rows.ts';
import { onQuestion, putQuestion } from '../gateway/asked.ts';
import type { CodeQuestion, QuestionAct } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { TRIPS, mayChange } from './domains.ts';
import type { Booked } from './extractors/booking.ts';
import { dayWords } from './gaps.ts';
import type { SourceItem } from './items.ts';
import { placeChange } from './places.ts';
import { type Revision, findCollection, findRow, labelsIn, liveRows, revisionsOf } from './rows.ts';
import {
  type Segment,
  codeOf,
  dayOfWhen,
  hourOfWhen,
  isMove,
  isSameRoute,
  legName,
  newTrip,
  ofTrip,
  rowOfBooking,
  rowWithoutCode,
  segmentOf,
  segmentsIn,
  tripsFor,
} from './segments.ts';
import type { RecordStore } from './store.ts';
import type { Collection, Evidence, Values, Written } from './types.ts';
import { folded, same } from './values.ts';

const WHICH = 'trips.which';
const MOST_ASKED = 6;
const ALL = 'All of it is one trip';
const OWN = 'A trip of its own';

/** What a mail about a booking has changed (rules 23 to 25). */
export interface WrittenTrips {
  records: Written[];
  proposals: string[];
  /** Each part with the fields that nothing in the mail speaks for. */
  empty: string[];
  /** The journeys of which a part was added or changed. */
  trips: string[];
  /** Parts that name no code and mean no booking that is there, or that nobody can tell apart. No row has them. */
  leftOut: string[];
}
interface From {
  space: string;
  threadId: string;
  runId: string;
  item: SourceItem;
  now: number;
}

/** The part as it would stand in its row, to be compared with those that are there. Its day is known in any zone. */
const segmentFrom = (p: Booked): Segment => ({
  ...{ id: '', rev: 0, trip: '', kind: p.kind, provider: p.provider, reference: p.reference ?? '' },
  ...{ service: p.service ?? '', startPlace: p.startPlace ?? '' },
  ...{ start: p.start ?? p.unsure?.start ?? null, end: p.end ?? p.unsure?.end ?? null },
  ...{ endPlace: p.endPlace ?? '', hours: p.hours ?? '', status: p.isCancelled ? 'cancelled' : 'booked' },
});

const mailsOf = (all: readonly Revision[]): Evidence[] =>
  all.flatMap((x) => x.evidence.filter((e) => e.field === undefined && e.kind === 'mail'));
/** Whom the booking came from: the one behind its first line, when that was a mail. */
const firstDomain = (all: readonly Revision[]): string | undefined =>
  all[0]?.evidence.find((e) => e.field === undefined && e.kind === 'mail')?.senderDomain;

/** The day of a stay without its hour says less than one that has it. */
const isLess = (s: Segment, next: Booked['start'], now: Segment['start']): boolean =>
  s.kind === 'hotel' &&
  next !== null &&
  now !== null &&
  hourOfWhen(next) === '00:00' &&
  dayOfWhen(next) === dayOfWhen(now);
/** An hour for a day that stands there already moves nothing. */
const isMore = (s: Segment, next: Booked['start'], now: Segment['start']): boolean => isLess(s, now, next);

/** What this mail says otherwise than the row. */
function changesOf(row: Segment, p: Booked): Values {
  if (p.isCancelled) return row.status === 'cancelled' ? {} : { status: 'cancelled' };
  const out: Values = {};
  let isMoved = false;
  const time = (field: 'start' | 'end'): void => {
    const [next, now] = [p[field], row[field]];
    if (next === null || same(next, now) || isLess(row, next, now)) return;
    out[field] = { ...next };
    isMoved ||= now !== null && !isMore(row, next, now);
  };
  const place = (field: 'start_place' | 'end_place', next: string | null, now: string): void => {
    if (next === null) return;
    const change = placeChange(now, next);
    if (change === 'keep') return;
    out[field] = next;
    isMoved ||= change === 'move';
  };
  time('start');
  time('end');
  place('start_place', p.startPlace, row.startPlace);
  place('end_place', p.endPlace, row.endPlace);
  if (p.service !== null && codeOf(p.service) !== codeOf(row.service)) {
    out['service'] = p.service;
    isMoved = true;
  }
  if (p.hours !== null && folded(p.hours) !== folded(row.hours)) out['hours'] = p.hours;
  if (isMoved || row.status === 'cancelled') out['status'] = 'changed';
  return out;
}

const NEEDED = {
  ...{
    flight: ['service', 'start', 'end', 'start_place', 'end_place'],
    hotel: ['start', 'end', 'start_place'],
  },
  ...{ car: ['start', 'end', 'start_place', 'hours'], other: ['start', 'end', 'start_place', 'end_place'] },
} as const satisfies Record<Booked['kind'], readonly string[]>;
const valuesOf = (p: Booked): Values => ({
  ...{ service: p.service, start: p.start, end: p.end },
  ...{ start_place: p.startPlace, end_place: p.endPlace, hours: p.hours },
});
const nameOf = (p: Booked): string => [p.provider, p.service ?? ''].filter((x) => x !== '').join(' ');

/**
 * Writes the parts of one mail. A booking that nobody has yet is added. One that is there is changed at once when the mail has
 * its code and is of whom it came from, and is a question to the owner otherwise. An older mail changes nothing.
 */
export function writeBooked(t: Tx, store: RecordStore, parts: readonly Booked[], w: From): WrittenTrips {
  const { space, runId, item, now } = w;
  const out: WrittenTrips = { records: [], proposals: [], empty: [], trips: [], leftOut: [] };
  const changeId = store.newChange();
  const c = store.collectionFor(t, { space, slug: TRIPS, changeId, runId });
  if (c === null) return out;
  const source: Evidence = {
    ...{ kind: item.kind, ref: item.ref, digest: item.content, observedAt: Math.min(item.at, now) },
    ...(item.senderDomain === undefined ? {} : { senderDomain: item.senderDomain }),
  };
  const is = { space, collection: TRIPS, changeId, runId, origin: 'untrusted', labels: item.labels } as const;
  const taken = new Set<string>();
  /** What nothing in the mail speaks for is a question, also for a row that this mail has made. */
  const askUnsure = (recordId: string, now: Pick<Segment, 'start' | 'end' | 'status'>, p: Booked): void => {
    const values: Values = {};
    for (const side of ['start', 'end'] as const) {
      const said = p.unsure?.[side];
      // Whoever has this hour already has a zone for it too.
      if (said === undefined) continue;
      const { local } = said;
      if (local !== now[side]?.local) values[side] = { ...said };
    }
    if (p.unsure?.isCancelled === true && now.status !== 'cancelled') values['status'] = 'cancelled';
    if (Object.keys(values).length === 0) return;
    const asked = store.write(
      t,
      { ...is, key: {}, recordId, values, evidence: [source] },
      { isOneAsk: true },
    );
    out.proposals.push(...asked.proposals);
  };
  // The first of a journey gives it its name, so that the parts of one mail always make the same one.
  const byTime = [...parts].sort((a, b) => dayText(a).localeCompare(dayText(b)));
  for (const p of byTime) {
    const all = segmentsIn(t, space);
    const own = segmentFrom(p);
    const free = all.filter((s) => !taken.has(s.id));
    const row = p.reference === null ? rowWithoutCode(own, free) : rowOfBooking(own, free);
    const service = row === null ? serviceOf(own, all, taken) : null;
    if (row === 'several' || (row === null && (p.reference === null || service === 'taken'))) {
      out.leftOut.push(nameOf(p));
      continue;
    }
    if (row === null) {
      const key = { provider: p.provider, reference: p.reference, service };
      const trips = p.isCancelled ? [] : tripsFor(own, all);
      const trip = trips.length === 1 ? (trips[0] ?? '') : newTrip(own, all);
      const { record } = store.write(t, {
        ...is,
        key,
        values: { ...valuesOf(p), ...key, trip, kind: p.kind, status: own.status },
        evidence: [source, { ...source, field: 'reference' }],
      });
      taken.add(record.id);
      out.records.push(record);
      out.empty.push(...missing(p));
      if (!p.isCancelled) out.trips.push(trip);
      if (trips.length > 1) ask(t, w, { id: record.id, part: p, trips });
      askUnsure(record.id, { start: null, end: null, status: own.status }, p);
      continue;
    }
    taken.add(row.id);
    const history = revisionsOf(t, row.id);
    if (mailsOf(history).some((e) => e.observedAt >= source.observedAt)) {
      out.records.push({ id: row.id, rev: row.rev, change: 'unchanged' });
      continue;
    }
    const isFromThem = mayChange(item.senderDomain, firstDomain(history), c.schema.booking_domains);
    // Without its code a mail can only ask, and only one from the right place.
    if (p.reference === null && !isFromThem) {
      out.leftOut.push(nameOf(p));
      continue;
    }
    const { record, proposals } = store.write(
      t,
      { ...is, key: {}, recordId: row.id, values: changesOf(row, p), evidence: [source] },
      // Nor does a mail bring back by itself what was cancelled.
      {
        isGenuine:
          p.reference !== null && isFromThem && row.status !== 'cancelled' && !couldBeAnother(own, row),
        isOneAsk: true,
      },
    );
    out.records.push(record);
    out.proposals.push(...proposals);
    askUnsure(row.id, row, p);
    if (record.change === 'changed') out.trips.push(row.trip);
  }
  out.trips = [...new Set(out.trips)];
  return out;
}
const dayText = (p: Booked): string => {
  const { start, end } = segmentFrom(p);
  return start?.local ?? end?.local ?? '9';
};
const hasKey = (s: Segment, all: readonly Segment[]): boolean =>
  all.some(
    (x) =>
      codeOf(x.reference) === codeOf(s.reference) &&
      codeOf(x.service) === codeOf(s.service) &&
      folded(x.provider) === folded(s.provider),
  );
/**
 * What tells the new row from the others of its code. A train without a number has its route there when another leg has the
 * code already. `taken`: the row of this key was another part of the same mail, so this one cannot be told from it.
 */
function serviceOf(s: Segment, all: readonly Segment[], taken: ReadonlySet<string>): string | null {
  const own = s.service === '' ? null : s.service;
  const ofMail = all.filter((x) => taken.has(x.id));
  if (own !== null || !isMove(s)) return hasKey(s, ofMail) ? 'taken' : own;
  if (!hasKey(s, all)) return null;
  const isSaidTwice = ofMail.some((x) => isSameRoute(s, x) && same(x.start, s.start));
  return (isSaidTwice ? null : legName(s, (service) => hasKey({ ...s, service }, all))) ?? 'taken';
}
/** Without a number nobody knows whether another day is a train that was moved or one more train. */
const couldBeAnother = (s: Segment, row: Segment): boolean =>
  s.service === '' &&
  isMove(s) &&
  s.start !== null &&
  row.start !== null &&
  dayOfWhen(s.start) !== dayOfWhen(row.start);
const missing = (p: Booked): string[] => {
  const values = valuesOf(p);
  return NEEDED[p.kind].filter((f) => values[f] === null).map((f) => `${nameOf(p)}: ${f}`);
};

/** Two journeys could have it, and only the owner knows. Until then it stands alone (rule 23). */
function ask(t: Tx, w: From, { id, part, trips }: { id: string; part: Booked; trips: string[] }): void {
  const asked = trips.slice(0, MOST_ASKED);
  const all = segmentsIn(t, w.space);
  const when = part.start ?? part.end;
  const on = when === null ? '' : ` on ${dayWords(dayOfWhen(when))}`;
  putQuestion(t, {
    ...{ kind: WHICH, asks: id, threadId: w.threadId, runId: w.runId, labels: w.item.labels },
    legacyAsks: (k) => (typeof k['row'] === 'string' ? k['row'] : ''),
    prompt: `Which trip does ${nameOf(part)}${on} belong to?`,
    options: [...asked, ALL, OWN],
    // The rows and not their words, so that nothing of a mail is kept beside the card.
    kept: {
      space: w.space,
      row: id,
      of: asked.map((name) => ofTrip(name, all)[0]?.id ?? ''),
    },
  });
}
interface WhichKept {
  space: string;
  row: string;
  of: string[];
}
/** What the answer names, by the places of the options. */
const chosenBy = (answer: string, options: readonly string[], of: readonly string[]): string[] => {
  const index = options.indexOf(answer);
  return answer === ALL ? [...of] : index < 0 ? [] : of.slice(index, index + 1);
};
/** The booking or each of the trips is gone, or the owner has put it into a trip by hand. */
function whichIsOver(r: Reader, { cardId, kept, answer }: CodeQuestion): string | null {
  if (answer === OWN) return null;
  const { space, row, of } = kept as unknown as WhichKept;
  const c = findCollection(r, space, TRIPS);
  const moved = c === null ? null : segmentIn(r, c, row);
  if (c === null || moved === null) return 'That booking is not there any more, so nothing was changed.';
  const { options = [] } = JSON.parse(
    String(r.prepare('SELECT body FROM cards WHERE id = ?').get([cardId])?.['body'] ?? '{}'),
  ) as { options?: string[] };
  const named = answer === undefined ? of : chosenBy(answer, options, of);
  if (named.every((id) => segmentIn(r, c, id) === null))
    return `${named.length === 1 ? 'That trip is not' : 'None of these trips is'} there any more, so the booking stays where it is.`;
  const first = revisionsOf(r, row)[0]?.after?.['trip'];
  const isPut = typeof first === 'string' && folded(first) !== folded(moved.trip);
  return isPut ? 'That booking has its trip by now.' : null;
}

/** In `wire`. The answer of the owner is their word: the parts have the name of the journey that they have chosen. */
export function onWhichTrip(store: () => RecordStore, clock: Clock): void {
  const act: QuestionAct = (t, card, { answer, kept }, { deviceId }) => {
    if (card.kind !== 'question' || answer === OWN) return;
    const { space, row, of } = kept as unknown as WhichKept;
    const c = findCollection(t, space, TRIPS);
    if (c === null) return;
    const chosen = chosenBy(answer, card.body.options ?? [], of);
    const selected = chosen.flatMap((id) => segmentIn(t, c, id) ?? []);
    const [into] = selected;
    const moved = segmentIn(t, c, row);
    if (into === undefined || moved === null) return;
    const question = t.prepare('SELECT labels FROM cards WHERE id = ?').get([card.id]);
    if (question === undefined) return;
    const labels = unionLabels(into.labels, labelsIn(question['labels']));
    const names = [moved, ...selected].map((s) => s.trip);
    const all = liveRows(t, c).map(segmentOf);
    const parts = new Map(names.flatMap((n) => ofTrip(n, all)).map((s) => [s.id, s]));
    const changeId = store().newChange();
    for (const s of parts.values())
      if (folded(s.trip) !== folded(into.trip) && (answer === ALL || s.id === moved.id))
        store().write(t, {
          ...{ space, collection: TRIPS, key: {}, recordId: s.id, changeId, values: { trip: into.trip } },
          ...{ origin: 'owner', deviceId, labels },
          evidence: [{ kind: 'owner', ref: deviceId, digest: '', observedAt: clock.now() }],
        });
  };
  onQuestion(WHICH, { act, over: whichIsOver });
}
const segmentIn = (r: Reader, c: Collection, id: string) => {
  const row = id === '' ? null : findRow(r, id);
  return row === null || row.deletedAt !== null || row.collection !== c.slug || row.space !== c.space
    ? null
    : { ...segmentOf(row), labels: row.labels };
};
