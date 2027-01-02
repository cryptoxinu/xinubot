import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PushBody, PushSealed } from '@xinu/proto';
import { seal } from '../../src/gateway/push/seal.ts';
import { PhoneBox } from '../support/fake-push.ts';

interface Vector {
  phone: { scalar: string; point: string; deviceId: string };
  cases: { name: string; sender: string; nonce: string; body: PushBody; sealed: PushSealed }[];
}
const bytes = (text: string): Buffer => Buffer.from(text, 'base64url');

test('PushSeal: the box is, byte for byte, the one that the phone opens in its own test', () => {
  const file = join(import.meta.dirname, '..', '..', '..', 'proto', 'vectors', 'push-v1.json');
  const { phone, cases } = JSON.parse(readFileSync(file, 'utf8')) as Vector;
  assert.ok(cases.length >= 3);
  for (const c of cases)
    assert.deepEqual(
      seal({ deviceId: phone.deviceId, pushKey: phone.point }, c.sealed.id, c.body, {
        secret: bytes(c.sender),
        nonce: bytes(c.nonce),
      }),
      c.sealed,
      c.name,
    );
});

test('PushSeal: two boxes of the same words have nothing in common, and none opens for another device', async () => {
  const phone = new PhoneBox();
  const body = { kind: 'question', title: 'Mara has a question', body: 'Window or aisle?', url: '' };
  const [one, two] = [1, 2].map(() => seal({ deviceId: 'dev_1', pushKey: phone.pushKey }, 'id', body));
  assert.ok(one !== undefined && two !== undefined);
  assert.notEqual(one.epk, two.epk);
  assert.notEqual(one.box.slice(0, 16), two.box.slice(0, 16));
  assert.deepEqual(await phone.open('dev_1', { x: { ...one } }), body);
  await assert.rejects(phone.open('dev_2', { x: { ...one } }));
  await assert.rejects(phone.open('dev_1', { x: { ...one, id: 'other' } }));
});
