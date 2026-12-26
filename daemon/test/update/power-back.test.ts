import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';
import { THREADS, both, cases, signUp, wayBack } from './support/power.ts';

test('update.power: a stop at every step of a way back that keeps the data', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await signUp(mac, shelf, '1.1.0');
  await mac.rests('good');
  await mac.settled();
  await mac.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await mac.down();
  const threads = mac.rows(THREADS);
  await cases(t, mac, both(['back_asked', 'back_returned']), async (m, point) => {
    await wayBack(m, point, { version: '1.0.0' });
    assert.deepEqual(m.rows(THREADS), threads, 'nothing of after the update is lost either');
  });
});

test('update.power: a stop at every step of a way back out of a good build that has changed the schema', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  await signUp(mac, shelf, '2.0.0');
  const { previous } = await mac.rests('good');
  await mac.settled();
  await mac.down();
  await cases(t, mac, both(['back_asked', 'back_returned']), async (m, point) => {
    await wayBack(m, point, previous as { version: string; dataFrom: number });
    assert.deepEqual(m.rows("SELECT count(*) FROM sqlite_schema WHERE name = 'planted'"), ['0']);
    assert.deepEqual(m.rows(THREADS), ['1']);
  });
});
