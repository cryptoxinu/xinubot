import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { HomeFile, JsonObject, NewBotAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { Eyes, copyOf, smallCopyOf } from '../pictures/support/eyes.ts';
import { newMac } from '../support/new-mac.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, resume } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const look = { shape: 'bloom', colour: 'honey' };
const diskCopy = (d: WholeDaemon, slug: string) => join(d.root, 'home', 'bots', slug, '.xinu-picture.jpg');
const refs = (d: WholeDaemon, sha: string) =>
  d.rows('SELECT refs FROM blobs WHERE sha256 = ?', sha)[0]?.['refs'];
const shown = (d: WholeDaemon, slug: string) => d.store.readTx((r) => d.host.port('roster').look(r, slug));

async function draw(phone: ScriptedDevice, { bytes, blob }: ReturnType<Eyes['picture']>): Promise<string> {
  await phone.call('POST', '/blobs', new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } });
  const { sha256 } = await phone.change('POST', '/bot-pictures', { blob });
  assert.equal(sha256, sha256Hex(copyOf(blob)));
  return sha256;
}

async function propose(phone: ScriptedDevice, name: string, picture: string): Promise<NewBotAnswer> {
  return (await phone.change('POST', '/bots', {
    name,
    job: 'Plan meals',
    spaces: ['personal'],
    look: { ...look, picture },
  })) as unknown as NewBotAnswer;
}

async function accept(phone: ScriptedDevice, { proposal }: NewBotAnswer): Promise<void> {
  const signed = { proposalId: proposal.id, diffDigest: sha256Hex(proposal.diff), confirmReplace: false };
  const authority = phone.own({ kind: 'proposal', ...signed }) as unknown as JsonObject;
  await phone.change('POST', `/proposals/${proposal.id}/resolve`, { decision: 'accept', authority });
}

/** Both sizes of it. */
async function checkCopy(phone: ScriptedDevice, blob: string): Promise<void> {
  for (const copy of [copyOf(blob), smallCopyOf(blob)]) {
    const got = await phone.raw('GET', `/blobs/${sha256Hex(copy)}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    assert.deepEqual(got.bytes, copy);
  }
}
const lookWith = (blob: string) => ({
  ...{ ...look, picture: sha256Hex(copyOf(blob)), small: sha256Hex(smallCopyOf(blob)) },
});

test('bot.picture: after an expired undo only a fresh preview on the editing device can restore identical bytes', async (t) => {
  const eyes = new Eyes();
  const d = await wholeDaemon(t, [], { fixtures: eyes.fixtures });
  assert.equal(await d.host.need('bots'), 'ready');
  eyes.folder = dataDir(d.root).blobs;
  const { phone } = d;
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const original = eyes.picture();
  const picture = await draw(phone, original);
  const bot = await propose(phone, 'Pantry', picture);
  await accept(phone, bot);
  const path = `bots/${bot.slug}/BOT.yaml`;
  const read = async () =>
    (await phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`)) as unknown as HomeFile;
  const file = await read();
  const clear = await phone.change('POST', '/home/file', {
    path,
    text: file.text.replace(/^ *picture: .*\n/m, ''),
    baseCommit: file.commit,
  });
  assert.ok(typeof clear['commit'] === 'string');
  assert.equal(refs(d, picture), 0);
  d.later(SWEEP_AGE_MS + 1);
  await d.host.port('blobs').sweep(SWEEP_AGE_MS);
  assert.equal(refs(d, picture), undefined);
  await phone.change('POST', '/home/revert', { commit: clear['commit'] });
  const undone = await read();
  assert.equal(undone.text, file.text);
  assert.deepEqual(shown(d, bot.slug), look);
  assert.equal(existsSync(diskCopy(d, bot.slug)), false);
  const save = (by: ScriptedDevice) =>
    by.change('POST', `/bots/${bot.slug}/files`, {
      path: 'BOT.yaml',
      text: undone.text,
      baseCommit: undone.commit,
    });
  await assert.rejects(save(phone), { code: 'not_found' });
  assert.equal(await draw(phone, original), picture);
  await checkCopy(phone, original.blob);
  await assert.rejects(save(other), { code: 'not_found' });
  assert.equal((await other.raw('GET', `/blobs/${picture}`)).status, 404);
  assert.equal(refs(d, picture), 0);
  assert.equal((await save(phone))['commit'], undone.commit);
  assert.deepEqual(shown(d, bot.slug), lookWith(original.blob));
  assert.deepEqual(readFileSync(diskCopy(d, bot.slug)), copyOf(original.blob));
  await checkCopy(other, original.blob);
  await assert.rejects(propose(phone, 'Kitchen', picture), { code: 'not_found' });
  await save(phone);
  assert.equal(refs(d, picture), 1);
  unlinkSync(diskCopy(d, bot.slug));
  await d.stop();

  const next = await wholeDaemon(t, [], { root: d.root, clockOff: 2 * (SWEEP_AGE_MS + 1) });
  assert.equal(await next.host.need('bots'), 'ready');
  await next.host.port('blobs').sweep(SWEEP_AGE_MS);
  assert.equal(refs(next, picture), 1);
  await checkCopy(next.phone, original.blob);
  assert.deepEqual(readFileSync(diskCopy(next, bot.slug)), copyOf(original.blob));
});

test('bot.picture: a backup restores a saved photo and holds a second one until its proposal is signed', async (t) => {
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
  const first = eyes.picture();
  const second = eyes.picture();
  const saved = await draw(old.phone, first);
  const pantry = await propose(old.phone, 'Pantry', saved);
  await accept(old.phone, pantry);
  const held = await draw(old.phone, second);
  const kitchen = await propose(old.phone, 'Kitchen', held);
  await old.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(old)).sets;
  assert.ok(set);
  await old.host.port('backupService').idle();
  await old.stop();

  const d = await onNewMac(t, newMac(t, { disk, key, set: set.name }), []);
  const phone = await pairAgain(d, old.phone);
  await resume(phone);
  assert.equal(await d.host.need('bots'), 'ready');
  assert.deepEqual(shown(d, pantry.slug), lookWith(first.blob));
  assert.deepEqual(readFileSync(diskCopy(d, pantry.slug)), copyOf(first.blob));
  assert.equal(existsSync(diskCopy(d, kitchen.slug)), false);
  assert.deepEqual([refs(d, saved), refs(d, held)], [1, 1]);
  for (const { blob } of [first, second]) {
    await checkCopy(phone, blob);
    assert.equal((await phone.raw('GET', `/blobs/${blob}`)).status, 404);
  }
  await accept(phone, kitchen);
  assert.deepEqual(shown(d, kitchen.slug), lookWith(second.blob));
  assert.deepEqual(readFileSync(diskCopy(d, kitchen.slug)), copyOf(second.blob));
  assert.deepEqual([refs(d, saved), refs(d, held)], [1, 1]);
});
