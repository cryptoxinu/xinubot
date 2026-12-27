import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { threadOfRef } from '../connectors/mail/waiting.ts';
import { domainOf, parseHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import type { DraftArgs } from '../voices/pipeline.ts';
import { TRIPS, isShared, registrable } from './domains.ts';
import type { Booked } from './extractors/booking.ts';
import { SAME_ARRIVAL_MS, dayWords, gapsOf } from './gaps.ts';
import type { SourceItem } from './items.ts';
import { sharesPlace } from './places.ts';
import { mailOf } from './rental.ts';
import { liveRows } from './rows.ts';
import { type Segment, codeOf, dayOfWhen, hourOfWhen, ofTrip, segmentOf } from './segments.ts';
import type { Evidence } from './types.ts';
import { folded, momentOf } from './values.ts';

// The desk of a rented car that is closed when the owner lands: the bot drafts one message to the company, and the owner
// decides whether it goes (rule 27).

export interface Desk {
  car: Segment;
  flight: Segment;
  /** One for each landing: a flight that is moved again is told again. */
  key: `trip_desk:${string}`;
  /** The mail that the booking came with. */
  mail: Evidence;
}

/** A car booked earlier may be affected by this landing or a change of its own. Stay in the watched mailbox. */
export function deskRefs(r: Reader, space: string, parts: readonly Booked[], item: SourceItem): Set<string> {
  const refs = new Set<string>();
  for (const car of liveRows(r, { space, slug: TRIPS }).map(segmentOf)) {
    if (car.kind !== 'car' || car.status === 'cancelled') continue;
    const matches = parts.some((p) => {
      if (p.isCancelled || p.reference === null) return false;
      if (p.kind === 'car')
        return folded(p.provider) === folded(car.provider) && codeOf(p.reference) === codeOf(car.reference);
      return (
        p.kind === 'flight' &&
        p.end !== null &&
        car.start !== null &&
        Math.abs(momentOf(p.end) - momentOf(car.start)) < SAME_ARRIVAL_MS &&
        (p.endPlace === null || sharesPlace(p.endPlace, car.startPlace))
      );
    });
    if (!matches) continue;
    const ref = mailOf(r, car.id)?.ref;
    if (ref !== undefined && ref !== item.ref && threadOfRef(ref)?.account === item.accountId) refs.add(ref);
  }
  return refs;
}

/** Those without a saved draft, while there is still time to write. */
export function desksToTell(r: Reader, space: string, now: number, changed: ReadonlySet<string>): Desk[] {
  const all = liveRows(r, { space, slug: TRIPS }).map(segmentOf);
  const trips = new Map(all.filter((s) => changed.has(s.id)).map((s) => [folded(s.trip), s.trip]));
  return [...trips.values()].flatMap((name) => {
    const parts = ofTrip(name, all);
    return gapsOf(parts).flatMap(({ desk }): Desk[] => {
      if (desk === undefined || Date.parse(desk.lands) <= now) return [];
      if (!changed.has(desk.car) && !changed.has(desk.flight)) return [];
      const [car, flight] = [desk.car, desk.flight].map((id) => parts.find((s) => s.id === id));
      const mail = mailOf(r, desk.car);
      const key = `trip_desk:${desk.car}:${sha256Hex(desk.lands).slice(0, 16)}` as const;
      return car === undefined || flight === undefined || mail === undefined || readMeta(r, key, 0) !== 0
        ? []
        : [{ car, flight, key, mail }];
    });
  });
}
export const noteTold = (t: Tx, d: Desk, now: number): void => {
  writeMeta(t, d.key, now, now);
};

const NOBODY =
  /^(?:no|not|do-?not|dont|never)[-_.]?(?:reply|answer|respond)|^(?:notifications?|mailer|bounces?)\b/i;
const ADDRESS = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+\.\p{L}{2,}/gu;
/** Who reads an answer: the sender, or an address of the same company in their own mail. Null: nobody does. */
function readerOf(item: SourceItem): string | null {
  const from = item.people[0]?.address ?? '';
  const own = registrable(domainOf(from));
  if (own === null || isShared(own)) return null;
  const all = [from, ...[...item.text.matchAll(ADDRESS)].map(([a]) => a)];
  return (
    all
      .flatMap((a) => parseHandle('email', a)?.value ?? [])
      .find((a) => registrable(domainOf(a)) === own && !NOBODY.test(a)) ?? null
  );
}

/**
 * What the run is to call, with every word of ours: codes and times are all that comes from a mail. Null: there is no way to
 * write to them, and the card says already what does not fit.
 */
export function draftFor({ car, flight, key }: Desk, item: SourceItem): (JsonObject & DraftArgs) | null {
  const [handle, thread] = [readerOf(item), threadOfRef(item.ref)];
  const lands = flight.end;
  if (handle === null || thread === null || lands === null || car.start === null) return null;
  const at = (w: NonNullable<Segment['end']>): string => `${dayWords(dayOfWhen(w))} at ${hourOfWhen(w)}`;
  const code = codeOf(car.reference);
  return {
    desk: key,
    intent: 'review',
    ...{ channel: 'mail', account: thread.account, thread: { ...thread } },
    recipients: [{ handle }],
    brief:
      'Ask the rental company whether the car can still be picked up after this landing, and how. Change and cancel nothing.',
    points: [
      ...(code === '' ? [] : [`The booking has the code ${code}.`]),
      `The pick-up is booked for ${at(car.start)}.`,
      `The flight ${codeOf(flight.service)} lands on ${at(lands)}, local time.`,
    ],
  };
}
