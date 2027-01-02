import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';
import { THREADS, both, cases, signUp, wayBack } from './support/power.ts';

test('update.power: a stop at every step of a way back over a schema change', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0', { sick: true }));
  await signUp(mac, shelf, '2.0.0');
  const { previous, state } = await mac.status();
  assert.equal(state?.state, 'waits_for_owner');
  await mac.down();
  await cases(t, mac, both(['back_asked', 'back_agreed', 'back_returned']), async (m, point) => {
    await wayBack(m, point, previous as { version: string; dataFrom: number });
    assert.deepEqual(m.rows("SELECT count(*) FROM sqlite_schema WHERE name = 'planted'"), ['0']);
    assert.deepEqual(m.rows(THREADS), ['1']);
  });
});
