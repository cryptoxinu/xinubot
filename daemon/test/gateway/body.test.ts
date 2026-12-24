import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { type ClientRequest, type IncomingMessage, request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { MAX_BLOB_BYTES } from '../../src/gateway/body.ts';
import { settle } from '../support/fake-clock.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

interface Upload {
  req: ClientRequest;
  answer: Promise<{ status: number; text: string }>;
  broken: boolean;
}

/** An upload whose bytes the test sends one by one. */
function upload(d: ScriptedDevice, whole: Buffer, length: number | null = whole.length): Upload {
  const headers = {
    ...d.headers('POST', '/v1/blobs', whole),
    'content-type': 'text/plain',
    ...(length === null ? {} : { 'content-length': String(length) }),
  };
  const req = request({
    host: '127.0.0.1',
    port: d.port,
    method: 'POST',
    path: '/v1/blobs',
    headers,
    agent: false,
  });
  const u = { req, broken: false } as Upload;
  u.answer = new Promise((resolve) => {
    req.on('error', () => (u.broken = true));
    req.on('response', (res: IncomingMessage) => {
      let text = '';
      res.on('data', (part: Buffer) => (text += part.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
  });
  req.flushHeaders();
  return u;
}

test('body.limits: an upload that keeps moving may take five minutes, one that stops may not', async (t) => {
  const { g, phone } = await paired(t);
  const whole = Buffer.from('0123456789ab');
  /** Time goes on only when the daemon has written this many bytes and waits for the next. */
  const arrived = async (size: number): Promise<void> => {
    await until(() =>
      readdirSync(g.dir.blobs).some(
        (f) => f.startsWith('.up-') && statSync(join(g.dir.blobs, f)).size === size,
      ),
    );
    await settle();
  };
  let sent = 0;
  const slow = upload(phone, whole);
  for (const byte of whole.toString()) {
    slow.req.write(byte);
    await arrived(++sent);
    await g.clock.advance(30_000);
  }
  slow.req.end();
  const { status, text } = await slow.answer;
  assert.equal(status, 201);
  assert.deepEqual(JSON.parse(text), { sha256: sha256Hex(whole), size: 12 });

  const stalled = upload(phone, whole);
  stalled.req.write('0123');
  await arrived(4);
  await g.clock.advance(59_999);
  await phone.call('GET', '/state?after=0');
  assert.equal(stalled.broken, false);
  await g.clock.advance(1);
  await until(() => stalled.broken);
  assert.equal(g.rows('SELECT sha256 FROM blobs').length, 1);
});

test('body.limits: one that is too large is refused before a byte of it is read', async (t) => {
  const { phone } = await paired(t);
  const refused = await upload(phone, Buffer.from('x'), MAX_BLOB_BYTES + 1).answer;
  assert.equal(refused.status, 413);
  const said = JSON.parse(refused.text) as { code: string; details: unknown };
  assert.deepEqual([said.code, said.details], ['invalid_argument', { maxBytes: MAX_BLOB_BYTES }]);

  const big = { clientOpId: 'a', bot: 'primary', space: 'work', title: 'x'.repeat(1024 * 1024) };
  const json = await phone.raw('POST', '/threads', big);
  assert.deepEqual([json.status, json.body['details'], json.signed], [413, { maxBytes: 1024 * 1024 }, true]);
});

test('body.limits: a body that is not the signed one leaves nothing behind', async (t) => {
  const { g, phone } = await paired(t);
  const wrong = phone.call('POST', '/blobs', new Uint8Array(Buffer.from('one')), {
    signedBody: sha256Hex('two'),
  });
  await assert.rejects(wrong, { code: 'bad_signature' });
  assert.deepEqual(g.rows('SELECT sha256 FROM blobs'), []);
});
