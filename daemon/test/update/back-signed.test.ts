import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const PAUSED = "SELECT value FROM meta WHERE key = 'paused'";

test('update.back_signed, journey.OJ17: after a schema change nothing switches by itself, two routes answer, and the signed way back brings the data of before', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0', true));
  await mac.up();
  await mac.pair();
  const { entry } = shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  const s = await mac.status();
  assert.equal(s.state?.state, 'waits_for_owner');
  assert.equal(s.current.version, '1.0.0');
  assert.equal(s.previous?.version, '1.0.0');
  assert.ok(s.previous.dataFrom !== undefined);

  // Everything else says why it does not answer, also to a stranger.
  for (const [method, path] of [
    ...[
      ['GET', '/snapshot'],
      ['GET', '/health'],
      ['GET', '/devices'],
      ['POST', '/pause'],
    ],
  ] as const) {
    const a = await mac.phone.raw(method, path, method === 'POST' ? { clientOpId: 'x' } : null);
    assert.equal((a.body['details'] as { reason?: string } | undefined)?.reason, 'update_waits', path);
  }
  const resumed = await mac.phone.raw('POST', '/resume', {
    ...{ clientOpId: 'r', authority: mac.phone.own({ kind: 'resume' }) as never },
  });
  assert.equal(resumed.status, 409);
  await assert.rejects(mac.daemon.helper.call('daemon.resume', {}));
  // Neither the plain key of the device nor another loss than the one that was shown.
  await assert.rejects(mac.phone.change('POST', '/update/back', {}), { code: 'needs_approval' });
  await assert.rejects(mac.goBack({ version: '1.0.0' }), { code: 'approval_mismatch' });
  assert.deepEqual(
    mac.calls.map((c) => c.method).filter((m) => m === 'back'),
    [],
  );

  // Xinu Host does not take it: it goes on waiting, and a next signature counts.
  mac.refuses = { back: 'not_placed' };
  await mac.goBack(s.previous);
  await mac.settledBack();
  mac.refuses = {};
  assert.equal((await mac.status()).state?.state, 'waits_for_owner');

  // A restart changes nothing: it still waits.
  await mac.down();
  await mac.up();
  assert.equal((await mac.status()).state?.state, 'waits_for_owner');

  await mac.goBack(s.previous);
  await mac.daemon.ended;
  await mac.up();
  // The phone is still paired; it has to take the new epoch.
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  const after = await mac.rests('went_back');
  assert.equal(after.current.version, '1.0.0');
  assert.deepEqual([after.state?.version, after.state?.reason], ['2.0.0', undefined]);
  assert.equal(after.previous, undefined);
  await mac.phone.snapshot();
  await mac.down();
  assert.deepEqual(mac.rows(PAUSED), ['1'], 'a way back always starts paused');
  assert.deepEqual(mac.rows("SELECT count(*) FROM sqlite_schema WHERE name = 'planted'"), ['0']);
  assert.deepEqual(mac.left(), ['previous/aside']);
});
