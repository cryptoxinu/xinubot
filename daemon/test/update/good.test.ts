import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shelf, UpdateMac } from '../support/update-lab.ts';

const PAUSED = "SELECT value FROM meta WHERE key = 'paused'";

test('update.good: one signature on the phone, and the new build runs as the old one did, with the way back kept', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  mac.placed = { version: '1.0.0', permissions: { 'apple.contacts': 'ok', 'apple.calendar': 'ok' } };
  mac.builds.set('1.1.0', {
    version: '1.1.0',
    permissions: { 'apple.contacts': 'ok', 'apple.calendar': 'missing' },
  });
  await mac.up();
  await mac.pair();
  const { entry } = shelf.put('1.1.0');
  const offer = await mac.offered('1.1.0');
  assert.deepEqual(offer.available, {
    ...{ version: '1.1.0', commit: entry.commit, digest: entry.sha256, notes: 'What 1.1.0 brings.' },
  });
  assert.equal(shelf.images(), 0, 'nothing is fetched before the owner has signed');
  await mac.sign(entry);
  await mac.hostGoesOn();
  const after = await mac.rests('good');
  assert.equal(after.current.version, '1.1.0');
  assert.equal(after.available, undefined);
  assert.equal(after.previous?.version, '1.0.0');
  assert.equal(after.previous.dataFrom, undefined, 'the schema is the same, so nothing would be lost');
  assert.deepEqual(
    mac.calls.map((c) => c.method),
    ['order', 'verify', 'install'],
  );
  // The request uses only the private reader.
  const [asked] = shelf.web.asked;
  assert.deepEqual(Object.keys(asked?.headers ?? {}).sort(), [
    ...['accept', 'accept-encoding', 'authorization', 'cache-control', 'connection', 'host', 'user-agent'],
  ]);
  await mac.down();
  // macOS took one grant away with the new build: that is said, and the update stays.
  assert.match(mac.notice('update_grants_lost'), /: apple.calendar\./);
  assert.deepEqual(mac.rows(PAUSED), ['0']);
  assert.deepEqual(mac.left(), ['previous/snapshot', 'update/kept.json']);
});
