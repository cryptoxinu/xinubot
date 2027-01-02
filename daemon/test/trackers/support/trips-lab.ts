import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { actOnAnswer } from '../../../src/gateway/asked.ts';
import { idMaker } from '../../../src/ids.ts';
import { cardRecord } from '../../../src/store/index.ts';
import { NONE } from '../../../src/tools/labels.ts';
import type { Booked } from '../../../src/trackers/extractors/booking.ts';
import type { SourceItem } from '../../../src/trackers/items.ts';
import { type Segment, type When, segmentOf } from '../../../src/trackers/segments.ts';
import { RecordStore } from '../../../src/trackers/store.ts';
import { type WrittenTrips, writeBooked } from '../../../src/trackers/trip-rows.ts';
import { DEVICE } from '../../support/temp-store.ts';
import { type TrackerLab, shippedTracker, trackerLab } from './lab.ts';

const MINUTE = 60_000;
export const AIR = 'mail.blueair.example';
export const HOTEL = 'casaverde.example';
export const CARS = 'suncars.example';
export const ACCOUNT = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ1';

export const when = (local: string, timeZone = 'Europe/Lisbon'): When => ({ local, timeZone });
/** A part of a mail as the reader hands it on. */
export const part = (o: Partial<Booked> & Pick<Booked, 'kind' | 'provider'>): Booked => ({
  ...{ reference: null, service: null, start: null, end: null, startPlace: null, endPlace: null },
  ...{ hours: null, isCancelled: false },
  ...o,
});
/** Over the night, and over five hours of the clock. */
export const flight = (o: Partial<Booked> = {}): Booked =>
  part({
    ...{ kind: 'flight', provider: 'Blue Air', reference: 'QX7K2M', service: 'BA 212' },
    ...{ start: when('2027-05-06T21:30', 'America/New_York'), end: when('2027-05-07T09:20') },
    ...{ startPlace: 'New York (JFK)', endPlace: 'Lisbon (LIS)' },
    ...o,
  });
export const hotel = (o: Partial<Booked> = {}): Booked =>
  part({
    ...{ kind: 'hotel', provider: 'Casa Verde', reference: 'CV-48213' },
    ...{ start: when('2027-05-07T00:00'), end: when('2027-05-10T00:00') },
    startPlace: 'Casa Verde, Rua Augusta 12, 1100-053 Lisbon, Portugal',
    ...o,
  });
export const car = (o: Partial<Booked> = {}): Booked =>
  part({
    ...{ kind: 'car', provider: 'Sun Cars', reference: 'SC9921' },
    ...{ start: when('2027-05-07T11:00'), end: when('2027-05-11T10:00') },
    ...{ startPlace: 'Lisbon Airport, Terminal 1', hours: '08:00 - 20:00' },
    ...o,
  });

export interface TripsLab extends TrackerLab {
  tripThread: string;
  /** A new mail arrives a minute later unless `ago` gives its age. The same input replays the same mail. */
  mail(parts: Booked[], domain: string, o?: { ago?: number }): WrittenTrips;
  segments(): Segment[];
  segment(kind: Segment['kind']): Segment;
  /** What a device of the owner answers to the last question. */
  answers(answer: string): void;
  questions(): { id: string; prompt: string; options: string[] }[];
}

/** The trips of Personal, filled as a run fills them, with no mailbox and no model. */
export async function tripsLab(t: TestContext): Promise<TripsLab> {
  const x = (await trackerLab(t)) as TripsLab;
  x.put(shippedTracker('personal', 'trips'));
  const threadId = x.chat({ space: 'personal' });
  x.tripThread = threadId;
  await x.tell(threadId, 'Hello.');
  const read: typeof x.store.readTx = (fn) => x.store.readTx(fn);
  const runId = read((r) => r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([threadId])?.['id']);
  assert.ok(typeof runId === 'string', 'no run in the trip chat');
  const nobody = (): null => null;
  const store = new RecordStore({
    ...{ clock: x.clock, newId: idMaker(x.clock) },
    ...{ saidOn: nobody, givenOn: nobody, keeperOf: nobody, fromTemplate: nobody },
    guarded: (_, c) => c,
    blobs: () => x.port('blobs'),
    proposals: () => x.port('proposals'),
  });
  const mails = new Map<string, { ref: string; at: number }>();
  x.mail = (parts, domain, { ago } = {}) => {
    const now = x.clock.now();
    // A rejected proposal is identified by its source. Replay it through writeBooked with that source intact.
    const key = JSON.stringify([domain, parts, ago]);
    const n = mails.size + 1;
    const source = mails.get(key) ?? {
      ref: `${ACCOUNT}/t${n}/m${n}`,
      at: ago === undefined ? now - 600 * MINUTE + n * MINUTE : now - ago,
    };
    mails.set(key, source);
    const { ref, at } = source;
    const item: SourceItem = {
      ...{ kind: 'mail', ref, accountId: ACCOUNT, at, text: '', content: ref, subject: 'Your booking' },
      ...{ senderDomain: domain, people: [{ address: `bookings@${domain}`, name: null }] },
      labels: { ...NONE, untrusted: true, private: true, spaces: ['personal'], privateSources: [ACCOUNT] },
      ...{ link: '', sender: '', isAutomatic: true, isAnswered: false },
    };
    return x.tx((tx) => writeBooked(tx, store, parts, { space: 'personal', threadId, runId, item, now }));
  };
  x.segments = () =>
    x
      .records('trips')
      .filter((r) => r.deletedAt === null)
      .map(segmentOf);
  x.segment = (kind) => {
    const all = x.segments().filter((s) => s.kind === kind);
    assert.equal(all.length, 1, `${kind}: ${all.length}`);
    return all[0] as Segment;
  };
  x.questions = () =>
    read((r) =>
      r
        .prepare("SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open' ORDER BY id")
        .all()
        .map((c) => ({ id: String(c['id']), ...(JSON.parse(String(c['body'])) as object) })),
    ) as ReturnType<TripsLab['questions']>;
  x.answers = (answer) => {
    const { id } = x.questions().at(-1) ?? assert.fail('nothing was asked');
    x.tx((tx) => {
      const card = cardRecord(tx.prepare('SELECT * FROM cards WHERE id = ?').get([id]) ?? assert.fail());
      assert.ok(card.kind === 'question');
      tx.updateCard(id, { body: { ...card.body, answer }, state: 'resolved', resolvedBy: DEVICE });
      actOnAnswer(tx, card, answer, { deviceId: DEVICE, kind: 'phone', epoch: 1 });
    });
  };
  return x;
}
