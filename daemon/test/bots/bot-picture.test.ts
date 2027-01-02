import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { BlobAnswer, Json, NewBotAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import { Files, forgetUploadsOf, noteUpload } from '../../src/gateway/files.ts';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import { Eyes, copyOf, smallCopyOf, type Shown } from '../pictures/support/eyes.ts';
import { botsStart } from '../support/bots-start.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

const path = 'bots/pantry/BOT.yaml';
const look = { shape: 'bloom', colour: 'honey' };

async function lab(t: TestContext) {
  const eyes = new Eyes();
  const b = await botsStart(t, (h) => {
    h.provide('helper', {
      async call(method, params) {
        assert.equal(method, 'media.convert');
        const answer = eyes.fixtures[method];
        assert.ok(typeof answer === 'function');
        const made = (await answer(params as unknown as Json)) as { error?: 'invalid_file' | 'too_large' };
        if (made.error !== undefined) throw new XinuError(made.error, 'no picture');
        return made as never;
      },
    });
  });
  eyes.folder = b.f.dir.blobs;
  const phone = b.phone.deviceId;
  const mac = b.device('mac');
  const upload = (shown: Shown = {}, mediaType = 'image/png', isPart = false) => {
    const { bytes, blob } = eyes.picture(shown, { orders: 'GPS location' });
    b.tx((t) => {
      b.port('blobs').putIn(t, bytes, { mediaType, origin: 'owner', labels: NO_LABELS });
      noteUpload(t, { deviceId: phone, sha256: blob, at: b.clock.now(), mediaType, isPart });
    });
    return blob;
  };
  const draw = (blob: string, by = b.phone) =>
    b.route<BlobAnswer>('POST /bot-pictures', { body: { clientOpId: 'draw', blob } }, b.context(by));
  const ask = (picture: string, by = b.phone) =>
    b.route<NewBotAnswer>(
      'POST /bots',
      {
        body: {
          name: 'Pantry',
          job: 'Cook',
          spaces: ['personal'],
          clientOpId: picture,
          look: { ...look, picture },
        },
      },
      b.context(by),
    );
  const refs = (sha: string) =>
    b.read((r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha])?.['refs']);
  const files = (deviceId = mac.deviceId) => {
    const store = b.f.store;
    assert.ok(store);
    const read = <T>(fn: (f: Files) => T) =>
      store.readTx((r) => fn(new Files({ store, r, deviceId, now: b.clock.now() })));
    return {
      held: (sha: string) => read((f) => f.held(sha)),
      mayName: (sha: string, thread: string) => read((f) => f.mayName(sha, thread)),
    };
  };
  const expire = async () => {
    b.clock.set(SWEEP_AGE_MS + 1);
    await b.port('blobs').sweep(SWEEP_AGE_MS);
  };
  return { b, eyes, phone, mac, upload, draw, ask, refs, files, expire };
}

test('bot.picture: the signed folder and another device keep only the helper copy, even after a sweep and restart', async (t) => {
  const { b, eyes, phone, mac, upload, draw, ask, files, refs, expire } = await lab(t);
  const blob = upload({ takenAt: '2020-05-01T10:00:00' });
  const bytes = copyOf(blob);
  const picture = sha256Hex(bytes);
  assert.deepEqual(await draw(blob), { sha256: picture, size: bytes.length });
  assert.deepEqual(eyes.calls, [`convert ${blob.slice(0, 6)} 0`]);
  const small = sha256Hex(smallCopyOf(blob));
  for (const copy of [picture, small]) {
    assert.deepEqual(files(phone).held(copy), { mediaType: 'image/jpeg' });
    assert.equal(files().held(copy), null);
    assert.equal(refs(copy), 0);
  }
  const { proposal } = await ask(picture);
  const disk = join(b.root, 'bots/pantry/.xinu-picture.jpg');
  assert.ok(proposal.diff.includes(picture));
  assert.ok(!proposal.diff.includes(blob) && !proposal.diff.includes('2020-05'));
  assert.equal(b.text(path), null);
  assert.equal(existsSync(disk), false);
  await assert.rejects(b.accept(proposal.id, { plain: true }), codeIs('needs_approval'));
  await expire();
  assert.equal(refs(blob), undefined);
  assert.deepEqual([refs(picture), refs(small)], [1, 1]);
  for (const copy of [picture, small]) assert.deepEqual(files().held(copy), { mediaType: 'image/jpeg' });
  const sign = (diff: string) =>
    b.signedRoute(
      'POST /proposals/{id}/resolve',
      {
        kind: 'proposal',
        proposalId: proposal.id,
        diffDigest: sha256Hex(diff),
        confirmReplace: false,
      },
      { by: mac, params: { id: proposal.id }, beside: { decision: 'accept', clientOpId: 'accept' } },
    );
  await assert.rejects(sign(proposal.diff.replace(picture, blob)), codeIs('approval_mismatch'));
  assert.equal(b.text(path), null);
  await sign(proposal.diff);
  assert.deepEqual([refs(picture), refs(small)], [1, 1]);
  assert.deepEqual(readFileSync(disk), bytes);
  unlinkSync(disk);
  await b.crash();
  await expire();
  assert.deepEqual(
    b.read((r) => b.port('roster').look(r, 'pantry')),
    { ...look, picture, small },
  );
  assert.deepEqual(files().held(picture), { mediaType: 'image/jpeg' });
  assert.equal(files().mayName(picture, b.thread()), false);
  assert.deepEqual(b.port('blobs').readNow(picture), bytes);
  assert.ok(!readFileSync(disk).includes('GPS location'));
});

test('bot.picture: a private proposal only shows the picture to its own device', async (t) => {
  const { b, phone, upload, draw, ask, files, expire } = await lab(t);
  const { sha256 } = await draw(upload());
  const { proposal } = await ask(sha256);
  const thread = b.thread('personal');
  b.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([phone, thread]);
    tx.prepare("UPDATE proposals SET source = json_set(source, '$.threadId', ?) WHERE id = ?").run([
      thread,
      proposal.id,
    ]);
  });
  await expire();
  assert.equal(files().held(sha256), null);
  assert.deepEqual(files(phone).held(sha256), { mediaType: 'image/jpeg' });
  await b.reject(proposal.id);
  assert.equal(files(phone).held(sha256), null);
});

test('bot.picture: no raw upload, part, expired preview, other device or arbitrary digest can be adopted', async (t) => {
  const { b, eyes, mac, upload, draw, ask, expire } = await lab(t);
  const blob = upload();
  await assert.rejects(draw(blob, mac), codeIs('not_found'));
  await assert.rejects(draw(upload({}, 'image/png', true)), codeIs('not_found'));
  await assert.rejects(draw(upload({}, 'text/plain')), codeIs('invalid_argument'));
  assert.deepEqual(eyes.calls, []);
  for (const error of ['invalid_file', 'too_large'] as const)
    await assert.rejects(draw(upload({ error })), codeIs(error));
  const { sha256 } = await draw(blob);
  await assert.rejects(ask(blob), codeIs('not_found'));
  await assert.rejects(ask(sha256, mac), codeIs('not_found'));
  await assert.rejects(ask('f'.repeat(64)), codeIs('not_found'));
  await expire();
  await assert.rejects(ask(sha256), codeIs('not_found'));
  assert.deepEqual(b.proposals('bot'), []);
});

test('bot.picture: MIME cannot turn a PDF into a picture, and the device must still own the upload after drawing', async (t) => {
  const { b, eyes, phone, upload, draw, files } = await lab(t);
  const blob = upload();
  const sha = sha256Hex(copyOf(blob));
  const convert = eyes.fixtures['media.convert'];
  assert.ok(typeof convert === 'function');
  for (const [fields, code] of [
    [{ pages: 1 }, 'invalid_file'],
    [{ width: 1569 }, 'too_large'],
  ] as const) {
    eyes.fixtures['media.convert'] = async (params) => ({
      ...((await convert(params)) as { blob: string }),
      ...fields,
    });
    await assert.rejects(draw(blob), codeIs(code));
    assert.equal(existsSync(join(eyes.folder, `.up-media-${sha}`)), false);
  }
  eyes.fixtures['media.convert'] = convert;
  eyes.before = () => b.tx((tx) => forgetUploadsOf(tx, phone));
  await assert.rejects(draw(blob), codeIs('not_found'));
  assert.equal(files(phone).held(sha), null);
});

test('bot.picture: lapse, rejection, replacement, clearing and bot removal release the right references', async (t) => {
  const { b, phone, upload, draw, ask, files, refs, expire } = await lab(t);
  const [one, two] = [upload(), upload()];
  const [first, second] = [(await draw(one)).sha256, (await draw(two)).sha256];
  const [firstSmall, secondSmall] = [one, two].map((blob) => sha256Hex(smallCopyOf(blob))) as [
    string,
    string,
  ];
  await ask(first);
  const { proposal } = await ask(second);
  assert.equal(refs(first), 0);
  assert.equal(files().held(first), null);
  await b.reject(proposal.id);
  assert.equal(refs(second), 0);
  assert.equal(files().held(second), null);
  await b.accept((await ask(first)).proposal.id);
  const disk = join(b.root, 'bots/pantry/.xinu-picture.jpg');
  const text = b.text(path) ?? '';
  await assert.rejects(b.edit(path, text.replace(first, upload())), codeIs('not_found'));
  assert.equal(b.text(path), text);
  await b.route('POST /bots/{slug}/archive', { params: { slug: 'pantry' }, body: { archived: true } });
  assert.equal(refs(first), 1);
  await b.route('POST /bots/{slug}/archive', { params: { slug: 'pantry' }, body: { archived: false } });
  await b.edit(path, text.replace(first, second));
  assert.deepEqual([refs(first), refs(second)], [0, 1]);
  assert.deepEqual([refs(firstSmall), refs(secondSmall)], [0, 1], 'the small copy goes with its picture');
  assert.equal(files(phone).held(first), null);
  assert.equal(sha256Hex(readFileSync(disk)), second);
  await expire();
  assert.equal(files().held(first), null);
  const changed = b.text(path) ?? '';
  const clear = await b.edit(path, changed.replace(/^ *picture: .*\n/m, ''));
  assert.equal(refs(second), 0);
  assert.equal(files().held(second), null);
  assert.equal(existsSync(disk), false);
  await b.route('POST /home/revert', { body: { commit: clear.commit } });
  assert.equal(refs(second), 1);
  await b.route('DELETE /bots/{slug}', { params: { slug: 'pantry' }, body: { keepKnowledge: false } });
  assert.deepEqual(
    b.read((r) => b.port('roster').look(r, 'pantry')),
    { ...look, gone: true },
  );
  assert.equal(existsSync(disk), false);
  assert.equal(files().held(second), null);
  assert.deepEqual([refs(second), refs(secondSmall)], [0, 0]);
  await expire();
  assert.deepEqual([refs(second), refs(secondSmall)], [undefined, undefined]);
  await b.crash();
  assert.deepEqual(
    b.read((r) => r.prepare("SELECT key FROM meta WHERE key GLOB 'bot_small*'").all([])),
    [],
  );
});
