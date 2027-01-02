import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, NewBotAnswer, ProposalsPage } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { Eyes, copyOf } from '../pictures/support/eyes.ts';
import { openSet } from '../support/backup-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, resume } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('restore.bot_pictures: another phone can read both copies, but rejecting the proposal releases only its picture', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const eyes = new Eyes();
  const old = await wholeDaemon(t, [], {
    fixtures: eyes.fixtures,
    backup: { root: disk, key: JSON.stringify(key) },
  });
  assert.equal(await old.host.need('bots'), 'ready');
  eyes.folder = dataDir(old.root).blobs;
  const other = await old.clients.device('phone').pair(old.host.port('pairing').begin().qr);
  const thread = await old.thread();
  const propose = async (name: string) => {
    const { bytes, blob } = eyes.picture();
    await old.phone.call('POST', '/blobs', new Uint8Array(bytes), {
      headers: { 'content-type': 'image/png' },
    });
    const copy = copyOf(blob);
    const picture = sha256Hex(copy);
    const drawn = await old.phone.change('POST', '/bot-pictures', { blob });
    assert.equal(drawn['sha256'], picture);
    const { slug, proposal } = (await old.phone.change('POST', '/bots', {
      name,
      job: 'Plan meals',
      spaces: ['personal'],
      look: { shape: 'bloom', colour: 'honey', picture },
    })) as unknown as NewBotAnswer;
    return { slug, blob, copy, picture, proposal };
  };
  const saved = await propose('Pantry');
  const authority = old.phone.own({
    kind: 'proposal',
    proposalId: saved.proposal.id,
    diffDigest: sha256Hex(saved.proposal.diff),
    confirmReplace: false,
  });
  await old.phone.change('POST', `/proposals/${saved.proposal.id}/resolve`, {
    decision: 'accept',
    authority: authority as unknown as JsonObject,
  });
  const pending = await propose('Kitchen');
  await old.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(old)).sets;
  assert.ok(set);
  await old.host.port('backupService').idle();
  await old.stop();

  // Both original uploads are still recent. Only the helper copies belong in the set.
  const { manifest } = await openSet(t, disk, key, set.name);
  const kept = new Set(manifest.blobs.map((b) => b.plain));
  for (const { blob, picture } of [saved, pending]) {
    assert.ok(kept.has(picture));
    assert.ok(!kept.has(blob));
  }

  const d = await onNewMac(t, newMac(t, { disk, key, set: set.name }), []);
  const phone = await pairAgain(d, old.phone);
  await resume(phone);
  assert.equal(await d.host.need('bots'), 'ready');
  const viewer = await pairAgain(d, other);
  const snapshot = viewer.snapshots.at(-1);
  assert.ok(snapshot);
  assert.ok(snapshot.threads.some((item) => item.id === thread));
  assert.equal(snapshot.bots.find((bot) => bot.slug === saved.slug)?.look?.picture, saved.picture);
  assert.ok(!snapshot.bots.some((bot) => bot.slug === pending.slug));
  const { proposals } = (await viewer.call('GET', '/proposals?state=open')) as unknown as ProposalsPage;
  assert.ok(proposals.find((p) => p.id === pending.proposal.id)?.diff.includes(pending.picture));
  const read = (sha: string) => viewer.raw('GET', `/blobs/${sha}`);
  for (const { blob, copy, picture } of [saved, pending]) {
    const got = await read(picture);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    assert.deepEqual(got.bytes, copy);
    assert.equal((await read(blob)).status, 404);
    // Seeing a picture on the roster or a proposal does not grant an upload for a chat.
    const file = {
      type: 'attachment',
      blob: picture,
      name: 'photo.jpg',
      mediaType: 'image/jpeg',
      size: copy.length,
    };
    await assert.rejects(viewer.putState(`unsent:${thread}`, { text: '', ranges: [], attachments: [file] }), {
      code: 'not_found',
    });
  }

  await phone.change('POST', `/proposals/${pending.proposal.id}/resolve`, { decision: 'reject' });
  assert.equal((await read(pending.picture)).status, 404);
  assert.deepEqual(d.host.port('blobs').readNow(pending.picture), pending.copy);
  d.later(SWEEP_AGE_MS + 1);
  await d.host.port('blobs').sweep(SWEEP_AGE_MS);
  assert.equal(d.host.port('blobs').readNow(pending.picture), null);
  assert.deepEqual((await read(saved.picture)).bytes, saved.copy);
});
