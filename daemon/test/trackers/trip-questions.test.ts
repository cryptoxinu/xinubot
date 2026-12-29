import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { closeQuestions } from '../../src/tools/cards/ask-owner.ts';
import { CARS, car, tripsLab, when } from './support/trips-lab.ts';

/** A car between two trips, so that code asks which one it belongs to. */
async function asked(t: TestContext) {
  const x = await tripsLab(t);
  for (const [trip, from, to] of [
    ['With Mia', '2027-05-05T15:00', '2027-05-07T10:00'],
    ['The fair', '2027-05-11T15:00', '2027-05-13T10:00'],
  ] as const) {
    const about = { trip, kind: 'hotel', provider: trip, reference: trip, start_place: 'Lisbon' };
    const values = { ...about, start: { ...when(from) }, end: { ...when(to) } };
    await x.edit({ type: 'upsert', values }, 'personal/trips');
  }
  x.mail([car()], CARS);
  assert.equal(x.questions().length, 1);
  return {
    x,
    upkeep: (): number => {
      x.tx((tx) => {
        closeQuestions(tx);
      });
      return x.questions().length;
    },
    remove: (...ids: string[]) => {
      x.tx((tx) => {
        for (const id of ids) tx.prepare('UPDATE records SET deleted_at = 1 WHERE id = ?').run([id]);
      });
    },
    said: (): string => {
      const [m] = x.store.readTx((r) =>
        r.prepare("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY rowid DESC LIMIT 1").all(),
      );
      return (JSON.parse(String(m?.['blocks'])) as { text: string }[])[0]?.text ?? '';
    },
  };
}

test('trips.question: it outlives the run that read the mail, and ends when the booking has gone or has its trip', async (t) => {
  const answered = await asked(t);
  assert.equal(answered.upkeep(), 1, 'its run is over, and the car has no trip yet');
  answered.x.answers('The fair');
  assert.equal(answered.x.segment('car').trip, 'The fair');

  const gone = await asked(t);
  gone.remove(gone.x.segment('car').id);
  assert.equal(gone.upkeep(), 0);

  const put = await asked(t);
  const { id, rev } = put.x.segment('car');
  await put.x.edit({ type: 'upsert', recordId: id, rev, values: { trip: 'With Mia' } }, 'personal/trips');
  assert.equal(put.x.segment('car').trip, 'With Mia');
  assert.equal(put.upkeep(), 0);
});

test('trips.question: an answer that comes too late says what is not there any more', async (t) => {
  const booking = await asked(t);
  booking.remove(booking.x.segment('car').id);
  booking.x.answers('The fair');
  assert.equal(booking.said(), 'That booking is not there any more, so nothing was changed.');

  const trip = await asked(t);
  const fair = trip.x.segments().find((s) => s.trip === 'The fair');
  trip.remove(fair?.id ?? '');
  assert.equal(trip.upkeep(), 1, 'the other trip is there still');
  trip.x.answers('The fair');
  assert.equal(trip.said(), 'That trip is not there any more, so the booking stays where it is.');
  assert.equal(trip.x.segment('car').trip, 'Lisbon, May 2027');
});

test('trips.question: a tap before upkeep leaves a manual assignment in place', async (t) => {
  const { x, said } = await asked(t);
  const { id, rev } = x.segment('car');
  await x.edit({ type: 'upsert', recordId: id, rev, values: { trip: 'With Mia' } }, 'personal/trips');
  x.answers('All of it is one trip');
  assert.equal(x.segment('car').trip, 'With Mia');
  assert.ok(x.segments().some((s) => s.trip === 'The fair'));
  assert.equal(said(), 'That booking has its trip by now.');
});
