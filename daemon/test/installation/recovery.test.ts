import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { InstallationView, JsonObject, RelayAnswer } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { InstallationService } from '../../src/installation/service.ts';
import { readyIn } from '../../src/installation/ready.ts';
import { checkPlacement } from '../../src/update/placement.ts';
import { REPOSITORY } from '../support/update-lab.ts';
import { claims, proves, signNotice, signs } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import { hostedOffer } from '../support/updating.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOST = 'Robin';
const answer = { events: [{ text: 'It is noted.' }, { stop: 'end' as const }] };

/** A hosted bot whose person has a recovery key, and a place for the sets that the operator gave. */
async function lived(t: TestContext, opts: Parameters<typeof wholeDaemon>[2] = {}) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = randomBytes(32);
  const bundle = await deriveBundle(key);
  const d = await wholeDaemon(t, [answer, answer], {
    ...opts,
    ...{ hosted: { operatorName: HOST }, backup: { root: disk, key: JSON.stringify(bundle) } },
  });
  return { d, disk, key, bundle };
}
const view = (d: WholeDaemon): Promise<InstallationView> =>
  d.phone.call('GET', '/installation') as unknown as Promise<InstallationView>;

test('recovery.proof: a new phone gets in with the code at the host and the recovery key alone, and every one before it ends', async (t) => {
  const { d, key } = await lived(t);
  const next = d.device('phone');
  const confirmed = (): number => d.mac.calls.filter((c) => c.method === 'system.local_auth').length;
  const before = confirmed();
  const claimed = await claims(next, d.host.port('pairing').begin().qr);
  assert.deepEqual([claimed['hosted'], claimed['fresh'], claimed['operatorName']], [true, false, HOST]);
  const answered = await next.raw(
    'POST',
    '/pair/complete',
    next.answerPairing(claimed['deviceId'] as string, true),
    {
      unsigned: true,
    },
  );
  assert.equal(answered.status, 200);

  const asked = await proves(next);
  assert.equal(asked.body['needed'], true);
  const challenge = asked.body['challenge'] as string;
  // Nobody at the host is asked before: the one who sits there is not the owner.
  assert.equal(confirmed(), before);
  assert.equal((await next.status()).body['code'], 'pairing_pending');

  const wrong = await proves(next, { challenge, key: randomBytes(32) });
  assert.equal(wrong.body['code'], 'unauthenticated');
  const stale = await proves(next, { challenge: randomBytes(32).toString('base64url'), key });
  assert.equal(stale.body['code'], 'unauthenticated');
  assert.equal(confirmed(), before);

  assert.deepEqual((await proves(next, { challenge, key })).body, { needed: false });
  await next.wait();
  assert.equal(confirmed(), before + 1);
  await assert.rejects(d.phone.call('GET', '/installation'), { code: 'device_revoked' });
  const left = d.rows("SELECT id FROM devices WHERE state = 'enrolled'");
  assert.deepEqual(
    left.map((r) => r['id']),
    [next.id],
  );
  assert.equal(d.rows("SELECT count(*) AS n FROM approval_keys WHERE state = 'active'")[0]?.['n'], 1);
  assert.equal((await next.call('GET', '/installation'))['notice'], 'signed');
});

test('recovery.proof: whoever is wrong too often begins anew, and without a recovery key nobody can prove anything', async (t) => {
  const { d } = await lived(t);
  const other = d.device('phone');
  await claims(other, d.host.port('pairing').begin().qr);
  const challenge = (await proves(other)).body['challenge'] as string;
  for (let i = 0; i < 5; i++)
    assert.equal((await proves(other, { challenge, key: randomBytes(32) })).body['code'], 'unauthenticated');
  assert.equal((await proves(other, { challenge })).body['code'], 'not_found');

  d.mac.secrets.delete('backup.key');
  const late = d.device('phone');
  await claims(late, d.host.port('pairing').begin().qr);
  const again = (await proves(late)).body['challenge'] as string;
  const said = await proves(late, { challenge: again, key: randomBytes(32) });
  assert.equal((said.body['details'] as JsonObject)['reason'], 'no_recovery_key');
  assert.equal((await view(d)).notice, 'signed');
});

test('recovery.on_phone: the working key that the app made goes to the Keychain, and nothing else passes for one', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const bundle = await deriveBundle(randomBytes(32));
  const put = (value: string): Promise<JsonObject> =>
    d.phone.change('POST', '/secrets/backup.key', { value });
  await assert.rejects(put('not a key'), { code: 'invalid_argument' });
  await assert.rejects(put(JSON.stringify({ ...bundle, fingerprint: '0'.repeat(16) })), {
    code: 'invalid_argument',
  });
  assert.ok(!d.mac.secrets.has('backup.key'));
  await put(JSON.stringify(bundle));
  assert.deepEqual(JSON.parse(d.mac.secrets.get('backup.key') ?? ''), { ...bundle });

  const own = await wholeDaemon(t, []);
  await assert.rejects(
    own.phone.change('POST', '/secrets/backup.key', { value: JSON.stringify(bundle) }),
    { code: 'policy_blocked' },
    'at a Mac of the own the key is made there',
  );
});

test('copy.carried, retire.signed: the sealed files go to the phone one by one, and only a checked copy counts', async (t) => {
  const { d, disk, bundle } = await lived(t);
  await d.ask(await d.thread(), 'remember the word marzipan');
  assert.deepEqual(
    await d.phone.call('GET', '/backup/relay').catch((e: { code: string }) => e.code),
    'unsupported',
  );
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: bundle.fingerprint });
  await until('the first set', () => d.host.port('backupService').state() === 'ok', 120_000);

  const listed = (await d.phone.call('GET', '/backup/relay')) as unknown as RelayAnswer;
  const names = listed.files.map((f) => f.name);
  assert.ok(
    listed.set !== undefined && names.includes('format.json') && names.some((n) => n.endsWith('/db.age')),
  );
  for (const { name, size, sha256 } of listed.files) {
    const got = await d.phone.raw('GET', `/backup/relay/${name.replaceAll('/', ':')}`);
    assert.deepEqual([got.status, got.signed], [200, true], name);
    assert.equal(got.bytes.length, size);
    assert.equal(createHash('sha256').update(got.bytes).digest('hex'), sha256);
    assert.deepEqual(got.bytes, readFileSync(join(disk, name)));
  }
  await until('no file stays on the volume', () => readdirSync(join(d.root, 'tmp', 'relay')).length === 0);
  const none = await d.phone.raw('GET', '/backup/relay/blobs:..:x.age');
  assert.equal(none.body['code'], 'not_found');

  const leave = (body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/installation/retire', {
      authority: signs(d.phone, { kind: 'retire', ...body }),
    });
  const { set, files } = listed;
  await assert.rejects(leave({ choice: 'copy', set }), { code: 'conflict' }, 'nobody carried it yet');
  const carried = (o: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/backup/relay/carried', { set, files: files.length, checked: true, ...o });
  await assert.rejects(carried({ checked: false }), { code: 'invalid_argument' });
  await assert.rejects(carried({ files: files.length - 1 }), { code: 'conflict' });
  assert.equal(typeof (await carried({}))['carriedAt'], 'number');

  await assert.rejects(leave({ choice: 'discard', set }), { code: 'invalid_argument' });
  assert.equal((await leave({ choice: 'copy', set }))['retiring'], true);
  await assert.rejects(leave({ choice: 'discard' }), { code: 'conflict' }, 'it is signed once');
  await until('the report', () => d.mac.report?.retire?.choice === 'copy');
  assert.equal(d.mac.report?.retire?.set, set);
  // Nothing goes on from here, and no resume brings it back.
  assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
  const resumed = await d.phone
    .change('POST', '/resume', { authority: signs(d.phone, { kind: 'resume' }) })
    .catch((e: { code: string }) => e.code);
  assert.equal(resumed, 'conflict');
});

test('ready.after_signature: a build is named ready only when Xinu Host agreed and the backup is made', async (t) => {
  const { options, offer, release, shelf, restoreProof } = await hostedOffer(t);
  const { d, bundle } = await lived(t, options);
  const { digest } = release;
  const sign = (): Promise<JsonObject> =>
    d.phone.change('POST', '/installation/ready', { authority: signs(d.phone, release) });
  const state = async (): Promise<string | undefined> => (await view(d)).ready?.state;
  const ended = async (): Promise<void> => {
    await until('ready or not', () => d.host.store.readTx((r) => readyIn(r)?.state) !== 'saving', 120_000);
  };

  await assert.rejects(sign(), { code: 'approval_mismatch' });
  await offer(d);
  await assert.rejects(
    d.phone.change('POST', '/installation/ready', {
      authority: signs(d.phone, { ...release, commit: 'b'.repeat(40) }),
    }),
    { code: 'approval_mismatch' },
  );
  // There is no place for a backup yet.
  assert.equal(((await sign())['ready'] as JsonObject)['state'], 'saving');
  await ended();
  assert.deepEqual([await state(), d.mac.report?.ready], ['failed', undefined]);
  assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '0');

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: bundle.fingerprint });
  await until('the first set', () => d.host.port('backupService').state() === 'ok', 120_000);
  await sign();
  await ended();
  assert.equal(await state(), 'ready');
  await until('the report', () => d.mac.report?.ready === digest);
  assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '0', 'the bot goes on');
  assert.ok(d.mac.calls.some((c) => c.method === 'system.update.agree'));

  // The stopped account uses the real reader and the same snapshot, with a private test feed.
  const placement = (at: number): Promise<number> =>
    checkPlacement(
      d.root,
      [REPOSITORY, options.update.version, release.version, release.commit, digest, at].join(':'),
      { ...options.web, proves: options.update.proves },
    );
  const checked = Date.now();
  assert.equal(await placement(checked), 0);
  shelf.proofStatus(release.version, 404);
  assert.equal(await placement(checked), 2, 'even an instant withdrawal wins');
  shelf.proofStatus(release.version, 503);
  assert.equal(await placement(checked), 0, 'outage during the grace interval');
  assert.equal(await placement(checked - 120_000), 1, 'a stale proof cannot place');
  d.mac.operatorActs = [{ kind: 'placed', n: 1, askedAt: d.host.clock.now() }];
  await d.mac.call('daemon.installation_changed', {});
  await until('no placement while offline', () => d.mac.report?.ready === undefined);
  assert.equal(await state(), 'ready');
  assert.equal((await view(d)).ready?.reason, 'not_reached');
  await (d.host.port('installation') as InstallationService).idle();
  d.mac.operatorActs = [];
  restoreProof();
  await d.waited(61_000);
  await until('the next look recovers without another signature', () => d.mac.report?.ready === digest);
  assert.equal((await view(d)).ready?.reason, undefined);

  shelf.proofStatus(release.version, 404);
  d.mac.operatorActs = [{ kind: 'placed', n: 2, askedAt: d.host.clock.now() }];
  await d.mac.call('daemon.installation_changed', {});
  await until('stale placement refused', () => d.mac.report?.ready === undefined);
  assert.deepEqual([await state(), d.mac.report?.ready], ['failed', undefined]);
  assert.equal((await view(d)).ready?.reason, 'withdrawn');
  // Of a build that Xinu Host has not checked, nothing is ready.
  d.mac.agrees = false;
  await sign();
  await ended();
  assert.deepEqual([await state(), d.mac.report?.ready], ['failed', undefined]);
});

test('notice.order: a new phone of an installation whose notice is signed needs no second one', async (t) => {
  const { d } = await lived(t);
  await signNotice(d.phone, HOST);
  assert.equal(d.rows("SELECT count(*) AS n FROM audit_log WHERE kind = 'notice.signed'")[0]?.['n'], 2);
});
