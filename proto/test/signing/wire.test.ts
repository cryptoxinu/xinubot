import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ROUTE_CHECKS } from '../../gen/ts/checks.ts';
import { ROUTES } from '../../gen/ts/index.ts';
import { keyHashOf, keyIdOf, newKey, readKey } from '../../src/keys.ts';
import { verifySignature } from '../../src/signing.ts';
import { answerText, helloText, requestText, sixDigits, streamText } from '../../src/wire.ts';

test('wire.texts: the signed texts are these lines and no others', () => {
  const request = { method: 'GET', path: '/v1/sync?after=1&epoch=2', body: 'ab', time: 5, nonce: 'n' };
  assert.equal(
    requestText({ ...request, deviceId: 'dev_1', epoch: 7 }),
    'XINU1\nGET\n/v1/sync?after=1&epoch=2\nab\n5\nn\ndev_1\n7',
  );
  assert.equal(
    requestText({ ...request, deviceId: 'dev_1', epoch: '' }),
    'XINU1\nGET\n/v1/sync?after=1&epoch=2\nab\n5\nn\ndev_1\n',
  );
  assert.equal(answerText({ nonce: 'n', status: 200, body: 'ab' }), 'XINU1R\nn\n200\nab');
  assert.equal(helloText('n'), 'XINU1HELLO\nn');
  assert.equal(streamText({ challenge: 'c', epoch: 1, after: 2 }), 'XINU1WS\nc\n1\n2');
});

test('wire.six_digits: six digits from the daemon key and then the device key', () => {
  const [a, b] = [Buffer.from('daemon').toString('base64url'), Buffer.from('device').toString('base64url')];
  const hash = createHash('sha256').update('daemondevice').digest('hex');
  assert.equal(sixDigits(a, b), String(BigInt(`0x${hash.slice(0, 16)}`) % 1_000_000n).padStart(6, '0'));
  assert.notEqual(sixDigits(a, b), sixDigits(b, a));
  for (let i = 0; i < 50; i++) assert.match(sixDigits(newKey().publicKey, a), /^\d{6}$/);
});

test('wire.keys: a key reads back, signs texts and bytes alike, and has one id', () => {
  const key = newKey();
  const again = readKey(key.privateText());
  assert.equal(again.publicKey, key.publicKey);
  assert.ok(verifySignature('é', again.sign('é'), key.publicKey));
  assert.ok(verifySignature('é', again.sign(Buffer.from('é')), key.publicKey));
  const digest = createHash('sha256').update(Buffer.from(key.publicKey, 'base64url'));
  assert.equal(key.keyId, keyIdOf(key.publicKey));
  assert.equal(Buffer.from(key.keyId, 'base64url').toString('hex'), keyHashOf(key.publicKey));
  assert.equal(digest.digest('hex'), keyHashOf(key.publicKey));
  assert.throws(() => readKey('AAAA'));
});

test('wire.checks: every route has its check, and a query names its whole numbers', () => {
  assert.deepEqual(Object.keys(ROUTE_CHECKS), Object.keys(ROUTES));
  const { body, query, whole } = ROUTE_CHECKS['GET /sync'];
  assert.deepEqual([body, whole], [null, ['after', 'epoch']]);
  assert.equal(query?.({ after: 1, epoch: 1 }), true);
  assert.equal(query?.({ after: 1 }), false);
  for (const [id, { mutation }] of Object.entries(ROUTES)) {
    if (mutation) assert.ok(ROUTE_CHECKS[id as keyof typeof ROUTES].body !== null, id);
  }
});
