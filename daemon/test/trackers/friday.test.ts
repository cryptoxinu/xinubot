import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerZone } from '../../src/engine/zone.ts';
import { weekOf } from '../../src/trackers/friday.ts';
import { textOf } from '../../src/trackers/types.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
const dayAt = (x: TrackerLab, days: number): string =>
  Temporal.Instant.fromEpochMilliseconds(x.clock.now() + days * DAY)
    .toZonedDateTimeISO(x.store.readTx(ownerZone))
    .toPlainDate()
    .toString();
const week = (x: TrackerLab, bot = 'primary') =>
  x.store.readTx((r) => weekOf(r, { space: 'work', bot, now: x.clock.now() }));

test('pipeline.friday: overdue, quiet and moved, each once with its reason, and nothing when there is nothing', async (t) => {
  const x = await trackerLab(t);
  assert.equal(week(x), null, 'there is no pipeline');
  x.put(shippedTracker('work', 'pipeline'));
  const at = 'work/pipeline';
  const add = async (values: Record<string, string>): Promise<string> =>
    textOf((await x.edit(byHand(values), at))['id']);
  const stage = async (id: string, to: string): Promise<void> => {
    await x.edit({ type: 'upsert', recordId: id, rev: x.row(id).rev, values: { stage: to } }, at);
  };
  const met = { last_contact: dayAt(x, 0) };
  const birch = await add({ firm: 'Birch', stage: 'meeting', ...met });
  await add({ firm: 'Ash', next_step: 'send the deck', next_step_due: dayAt(x, 30) });
  await add({ firm: 'Over', stage: 'passed', next_step_due: dayAt(x, -5) });
  const back = await add({ firm: 'Back', stage: 'lead', ...met });
  assert.equal(week(x), null, 'a row that is new has not moved');

  await x.away(20 * DAY);
  await stage(birch, 'diligence');
  await stage(back, 'meeting');
  await stage(back, 'lead');
  await add({ firm: 'Cedar', contact: 'Mia Cedar', last_contact: dayAt(x, -14) });
  await add({
    firm: 'Dogwood',
    next_step: 'call them',
    next_step_due: dayAt(x, -1),
    last_contact: dayAt(x, -15),
  });
  await add({
    firm: 'Elm',
    next_step: 'write to them',
    next_step_due: dayAt(x, 0),
    last_contact: dayAt(x, -3),
  });
  const found = week(x);
  assert.deepEqual(
    found?.card.rows.map((r) => r.join(' | ')),
    [
      `Overdue | Dogwood |  | call them, due ${dayAt(x, -1)}`,
      // Nobody was ever in touch with this one, who came into the list three weeks ago.
      'No contact in 14 days | Ash |  | none yet',
      `No contact in 14 days | Birch |  | last on ${dayAt(x, -20)}`,
      `No contact in 14 days | Back |  | last on ${dayAt(x, -20)}`,
      `No contact in 14 days | Dogwood |  | last on ${dayAt(x, -15)}`,
      'Stage changed | Birch |  | meeting → diligence',
    ],
  );
  assert.equal(found?.card.records?.length, 6);
  assert.deepEqual(found?.labels.spaces, ['work']);

  await x.away(8 * DAY);
  assert.ok(!week(x)?.card.rows.some(([what]) => what === 'Stage changed'), 'that was the week before');
});
