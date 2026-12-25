import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteId } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import { beforeEachRequest } from '../../src/gateway/mount.ts';
import { paired } from '../support/paired.ts';
import { held } from '../support/newcomers.ts';
import { ALL } from '../support/routes.ts';
import { until } from '../support/scripted-client.ts';

test('before_each: a closed gateway is closed on every route, upload and stream, before a body is read', async (t) => {
  let isClosed = false;
  const asked: [RouteId, string | null][] = [];
  const wire = (): void =>
    beforeEachRequest('a test', (id, device) => {
      asked.push([id, device?.id ?? null]);
      if (isClosed) throw new XinuError('paused', 'closed for now');
    });
  const { g, phone } = await paired(t, { wire });
  asked.length = 0;
  await phone.call('GET', '/inbox');
  assert.deepEqual(asked.splice(0), [['GET /inbox', phone.id]]);

  isClosed = true;
  const { seq } = g.host.store.head();
  for (const { id, route, path } of ALL) {
    const isOpen = route.auth === 'none';
    if (route.method === 'WS') {
      // The other one is for nodes, and a phone is told that before.
      const code = id === 'WS /node' ? 'policy_blocked' : 'paused';
      await assert.rejects(phone.connect({ path }), { code }, id);
      if (id === 'WS /node') continue;
    } else {
      // No body fits any schema: who had read it would say so.
      const body = ['GET', 'DELETE'].includes(route.method) ? null : { isWrong: true };
      const answer = await phone.raw(route.method, path, body, isOpen ? { unsigned: true } : {});
      assert.equal(answer.body['code'], 'paused', id);
    }
    assert.deepEqual(asked.splice(0), [[id, isOpen ? null : phone.id]], id);
  }
  const bytes = Buffer.from('a picture');
  const upload = await phone.raw('POST', '/blobs', bytes, { signedBody: sha256Hex(bytes) });
  assert.equal(upload.body['code'], 'paused');
  assert.equal(g.host.store.head().seq, seq);

  // Who is not known hears that, and not what state the daemon is in.
  const unsigned = await phone.raw('GET', '/inbox', null, { unsigned: true });
  assert.equal(unsigned.body['code'], 'unauthenticated');
  isClosed = false;
  await phone.call('GET', '/inbox');
});

test('before_each: a file whose last bytes come after the gateway was closed is not taken', async (t) => {
  let isClosed = false;
  const seen: RouteId[] = [];
  const wire = (): void =>
    beforeEachRequest('a test', (id) => {
      seen.push(id);
      if (isClosed) throw new XinuError('paused', 'closed for now');
    });
  const { g, phone } = await paired(t, { wire });
  const send = async (closes: boolean): Promise<number | null> => {
    const bytes = Buffer.from(`a picture ${String(closes)}`);
    seen.length = 0;
    const h = held(phone, 'POST', '/blobs', bytes);
    h.req.write(bytes.subarray(0, 4));
    await until(() => seen.includes('POST /blobs'), 'the start of the file');
    isClosed = closes;
    h.req.end(bytes.subarray(4));
    return h.answer;
  };
  const kept = (): number => g.rows("SELECT key FROM meta WHERE key GLOB 'blob_upload:*'").length;
  assert.deepEqual([await send(false), kept()], [201, 1]);
  assert.deepEqual([await send(true), kept()], [409, 1]);
});

test('before_each: whoever closes the gateway closes what is open too, and only that', async (t) => {
  const closed = new Set<string>();
  const wire = (): void =>
    beforeEachRequest('a test', (_, device) => {
      if (device !== null && closed.has(device.id)) throw new XinuError('paused', 'closed for now');
    });
  const p = await paired(t, { wire });
  const mac = await p.add('mac');
  for (const d of [p.phone, mac]) {
    await d.sync();
    await d.connect();
  }
  closed.add(mac.id);
  p.g.host.port('openStreams').askAgain();
  await until(() => mac.closed !== null, 'the stream of the Mac');
  assert.equal(mac.closed?.code, 1008);
  assert.equal(p.phone.closed, null);
  // The question whose the Mac is has opened a talk before.
  const talks = (d: typeof mac): number => d.applied().filter((e) => e.type === 'thread.created').length;
  const before = [talks(p.phone), talks(mac)] as const;
  await p.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  await until(() => talks(p.phone) > before[0], 'the event');
  assert.equal(talks(mac), before[1]);
});
