import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shelf, UpdateMac } from '../support/update-lab.ts';

test('two installations on one Mac update apart: one goes back while the other stays on the new build, and a third did nothing', async (t) => {
  const shelf = await Shelf.open(t);
  const [owner, friend, other] = [0, 1, 2].map(() => new UpdateMac(t, shelf)) as [
    ...[UpdateMac, UpdateMac, UpdateMac],
  ];
  for (const mac of [owner, friend, other]) {
    await mac.up();
    await mac.pair();
  }
  const { entry } = shelf.put('1.1.0');
  friend.builds.set('1.1.0', { version: '1.1.0', args: ['--sick'] });
  for (const mac of [owner, friend]) await mac.offered('1.1.0');

  // The signature of the one is nothing to the other.
  const authority = owner.signed(entry);
  await assert.rejects(friend.phone.change('POST', '/update/start', { authority }));
  assert.equal(friend.calls.length, 0);

  await Promise.all(
    [owner, friend].map(async (mac) => {
      await mac.sign(entry);
      await mac.hostGoesOn();
    }),
  );
  const [a, b, c] = await Promise.all([owner.rests('good'), friend.rests('went_back'), other.status()]);
  assert.deepEqual(
    [a, b, c].map((s) => s.current.version),
    ['1.1.0', '1.0.0', '1.0.0'],
  );
  assert.equal(c.state, undefined);
  assert.equal(b.previous, undefined);
  for (const mac of [owner, friend, other]) await mac.phone.snapshot();

  // The way back of one leaves the other where it is.
  await owner.settled();
  await owner.goBack({ version: '1.0.0' });
  await owner.hostGoesOn();
  owner.phone.epoch = Number((await owner.daemon.helper.call('daemon.status', {})).epoch);
  await owner.rests('went_back');
  assert.equal((await friend.status()).state?.state, 'went_back');
  await Promise.all([owner.down(), friend.down(), other.down()]);
  const paused = "SELECT value FROM meta WHERE key = 'paused'";
  assert.deepEqual(
    [owner, friend, other].map((m) => m.rows(paused)[0]),
    ['1', '0', '0'],
  );
});
