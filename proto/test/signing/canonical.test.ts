import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import type { Json } from '../../gen/ts/index.ts';
import { canonicalJson, verifySignature } from '../../src/signing.ts';

test('canonical JSON sorts by UTF-16 units and writes the least escapes', () => {
  assert.equal(
    canonicalJson({ '\ufb33': 1, '\u{1f600}': 2, b: [], a: {} }),
    '{"a":{},"b":[],"\u{1f600}":2,"\ufb33":1}',
  );
  assert.equal(canonicalJson('\u0001\n"\\/\u2028é'), '"\\u0001\\n\\"\\\\/\u2028é"');
  assert.equal(canonicalJson(-0), '0');
  assert.equal(canonicalJson(JSON.parse('{"__proto__":1}') as Json), '{"__proto__":1}');
});

test('canonical JSON refuses what two languages could write in two ways', () => {
  const refused: unknown[] = [0.5, NaN, Infinity, 2 ** 53, 1e21, '\ud800', { '\udc00': 1 }, undefined, 1n];
  for (const v of refused) assert.throws(() => canonicalJson(v as Json));
  assert.throws(() => canonicalJson({ a: undefined } as unknown as Json));
});

test('canonical JSON refuses deep nesting before the stack is at risk', () => {
  let deep: Json = [];
  for (let i = 0; i < 100_000; i++) deep = [deep];
  assert.throws(() => canonicalJson(deep), /nested too deeply/);
});

test('a signature or key in another form is false, not an error', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x = '', y = '' } = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  const point = raw.toString('base64url');
  const signature = sign('sha256', Buffer.from('text'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  const good = signature.toString('base64url');
  const der = sign('sha256', Buffer.from('text'), privateKey).toString('base64url');
  assert.equal(verifySignature('text', good, point), true);
  const offCurve = Buffer.from(raw);
  offCurve[40] = (offCurve[40] ?? 0) ^ 1;
  const cases: [string, string][] = [
    [der, point],
    [`${good}=`, point],
    [` ${good}`, point],
    [signature.toString('base64'), `${point}=`],
    ['', point],
    [good, ''],
    [good, raw.subarray(1).toString('base64url')],
    [good, offCurve.toString('base64url')],
  ];
  for (const [s, k] of cases) assert.equal(verifySignature('text', s, k), false);
});
