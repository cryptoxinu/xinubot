import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Shelf, UpdateMac } from '../support/update-lab.ts';

test('update.signed_only: only the build that the owner has signed for is put in place, whoever lays another one there', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await mac.up();
  await mac.pair();
  const { entry, image } = shelf.put('1.1.0');
  await mac.offered('1.1.0');

  // What is no signature for this build never begins.
  const start = (authority?: JsonObject): Promise<JsonObject> =>
    mac.phone.change('POST', '/update/start', authority === undefined ? {} : { authority });
  await assert.rejects(start(), { code: 'needs_approval' });
  await assert.rejects(start(mac.phone.own({ kind: 'resume' }) as unknown as JsonObject));
  await assert.rejects(start(mac.phone.own({ kind: 'rollback', version: '1.1.0' }) as unknown as JsonObject));
  const plain = mac.phone.sign;
  const { version, commit, sha256: digest } = entry;
  const release = { kind: 'release', version, commit, digest } as const;
  await assert.rejects(start(mac.phone.own(release, plain) as unknown as JsonObject), {
    code: 'bad_signature',
  });
  for (const change of [{ digest: 'ab'.repeat(32) }, { commit: 'ab'.repeat(20) }, { version: '1.2.0' }])
    await assert.rejects(mac.sign(entry, change), { code: 'approval_mismatch' });
  await assert.rejects(mac.sign(entry, { expiresAt: 1 }));
  assert.equal(shelf.images(), 0);

  // The owner signed for the true build, and something else lies there or Xinu Host does not find it right.
  const other = randomBytes(image.length);
  const cases: { reason: string; lay?: () => void; refuses?: string }[] = [
    { reason: 'wrong_digest', lay: () => shelf.lay(entry, other) },
    { reason: 'wrong_digest', lay: () => shelf.lay(entry, Buffer.concat([image, other])) },
    // What is not whole may have broken off on the way, and nobody is called a forger for that.
    { reason: 'not_reached', lay: () => shelf.lay(entry, image.subarray(1)) },
    { reason: 'no_provenance', lay: () => shelf.lay(entry, image, shelf.proof(entry, { commit: 'x' })) },
    {
      reason: 'no_provenance',
      lay: () => shelf.lay(entry, image, JSON.stringify({ said: '{}', signature: 'AA' })),
    },
    { reason: 'bad_signature', refuses: 'bad_signature' },
    { reason: 'not_newer', refuses: 'not_newer' },
    { reason: 'not_signed', refuses: 'not_signed' },
  ];
  for (const c of cases) {
    shelf.lay(entry, image);
    c.lay?.();
    mac.refuses = c.refuses === undefined ? {} : { verify: c.refuses };
    const before = mac.calls.length;
    await mac.sign(entry);
    const s = await mac.rests('refused');
    assert.equal(s.state?.reason, c.reason);
    const asked = mac.calls.slice(before).map((x) => x.method);
    assert.deepEqual(asked, c.refuses === undefined ? ['order'] : ['order', 'verify'], c.reason);
    assert.equal(s.available?.version, '1.1.0', 'the owner may try again');
    // The state is written before the last file goes.
    await mac.settled();
  }
  await mac.down();
  assert.deepEqual(mac.left(), []);
  assert.deepEqual(mac.rows("SELECT value FROM meta WHERE key = 'paused'"), ['0']);
  assert.match(mac.notice('update_forged'), /was refused/);

  // What a restore changed is read first, or a way back of this update would hide it.
  const restored = {
    ...{ kind: 'restore', set: 'a-set', startedAt: 1, at: 1, epoch: 7, setAt: 1, auditN: 0 },
    ...{ lost: [], lostBefore: [] },
  };
  mac.change(
    "INSERT INTO meta (key, value, created_at) VALUES ('restored_from', ?, 1)",
    JSON.stringify([restored]),
  );
  shelf.lay(entry, image);
  mac.refuses = {};
  await mac.up();
  // After a restore a phone is served nothing else before it has sent what it knows.
  await mac.phone.call('POST', '/sync/ledger', { entries: [] });
  const calls = mac.calls.length;
  await assert.rejects(mac.sign(entry), /restore_unread/);
  assert.equal(mac.calls.length, calls);
  await mac.phone.change('POST', '/restore/seen', { restore: 7 });

  // And the true one goes through with the next signature.
  await mac.sign(entry);
  await mac.hostGoesOn();
  await mac.rests('good');
});

test('update.signed_only: an older release is no offer, and a Mac without the part that places builds says so', async (t) => {
  const shelf = await Shelf.open(t);
  shelf.put('0.9.0');
  const [old, bare] = [new UpdateMac(t, shelf), new UpdateMac(t, shelf)];
  bare.seen = { ...bare.seen, updater: false };
  for (const mac of [old, bare]) {
    await mac.up();
    await mac.pair();
  }
  const s = await old.looked();
  assert.equal(s.available, undefined);
  const { entry } = shelf.put('1.1.0');
  await assert.rejects(old.sign(entry), { code: 'approval_mismatch' });
  // A hosted installation needs the exact offer to ask its operator, even without a local placer.
  const offer = await bare.offered(entry.version);
  assert.equal(offer.ways, 'no_updater');
  assert.equal(offer.available?.digest, entry.sha256);
  await assert.rejects(bare.sign(entry), { code: 'unsupported' });
  assert.equal(shelf.images(), 0);
  assert.deepEqual(bare.calls, []);
});
