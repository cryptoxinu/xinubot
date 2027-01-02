import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { REMINDERS } from '../../src/trackers/reminders.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { until } from '../support/model-lab.ts';
import { BOT, booking, tripsDaemon } from '../support/trips-daemon.ts';

const HOUR = 60 * 60_000;
const automation = { bot: BOT, slug: REMINDERS };

for (const count of [1, 2]) {
  test(`reminders.undo: removing the first of ${count} queued rentals and undoing delivers each once`, async (t) => {
    const x = await tripsDaemon(t);
    const { d } = x;
    const start = x.at(60);
    const end = x.at(100);
    for (const reference of ['SC9921', 'SC9922'].slice(0, count))
      x.comes(
        booking(
          { kind: 'car', provider: 'Sun Cars', reference, start, end, startPlace: 'Lisbon Airport' },
          'desk@suncars.example',
        ),
      );
    await x.looked();
    const rows = await x.rowsOf();
    assert.equal(rows.length, count);

    // Stop between the source committing its batch and the scheduler starting it.
    const holds = d.host.port('holds');
    let held = false;
    t.after(() => watchFaults(null));
    watchFaults((point) => {
      if (point !== 'before_occ_start' || !x.states(REMINDERS).includes('due')) return;
      watchFaults(null);
      d.store.tx((tx) => holds.add(tx, automation, 'owner'));
      held = true;
    });
    await x.to(momentOf(start) - 24 * HOUR);
    await until('the rental reminders were queued', () => held);
    assert.deepEqual(x.states(REMINDERS), count === 1 ? ['due'] : ['due', 'coalesced']);
    const key = d.rows(
      "SELECT trigger_key FROM occurrences WHERE automation = ? AND state = 'due'",
      REMINDERS,
    )[0]?.['trigger_key'];
    const removed = rows.find((r) => String(key).startsWith(`car:${r.id}:pickup:`));
    assert.ok(removed);
    const { id, rev } = removed;
    const remove = async (revision: number) => {
      const op = { type: 'remove', recordId: id, rev: revision };
      await d.phone.change('POST', '/trackers/personal/trips/records', { op });
    };
    const undo = async (revision: number) => {
      await d.phone.change('POST', `/records/${id}/undo`, { rev: revision });
    };
    const told = () => x.told().map((item) => item.source.ref);
    await remove(rev);
    d.store.tx((tx) => holds.end(tx, automation, 'owner'));
    await x.quiet();
    const others = rows.filter((r) => r.id !== id).map((r) => r.id);
    assert.deepEqual(told(), others);

    await undo(rev + 1);
    await x.hasTold(count);
    assert.deepEqual(told(), [...others, id]);
    // Undo after delivery and a later clock poll both see the same pickup again.
    await remove(rev + 2);
    await undo(rev + 3);
    await x.to(d.host.clock.now() + HOUR);
    await x.quiet();
    assert.deepEqual(told(), [...others, id]);
  });
}
