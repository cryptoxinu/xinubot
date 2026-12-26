import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HookKey } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { HookCaller } from '../support/hook-caller.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { beginNow } from '../support/triggers-now.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const CARD = calls({ name: 'send_card', args: { op: 'text', markdown: 'The parcel is here.' } });
const ROUTE = '/automations/primary/parcel/hooks/parcel/key';
const REFUSED = { status: 401, body: { code: 'unauthenticated', message: 'this call is not accepted' } };

async function start(t: TestContext) {
  const x = await wholeDaemon(t, [CARD, says('Done.')]);
  assert.equal(await x.host.need('triggers'), 'ready', x.lines.slice(-8).join(''));
  const app = automationApp(x.phone);
  const { ref, free } = await app.put(
    automation({
      ...{ slug: 'parcel', name: 'The parcel', prompt: 'Tell the owner about the parcel.' },
      trigger: { kind: 'webhook', hook: 'parcel' },
    }),
  );
  assert.equal(free, false, 'a call from outside starts nothing that the owner has not signed');
  await app.enable(ref);
  const newKey = async () => (await x.phone.change('POST', ROUTE, {})) as unknown as HookKey;
  const callerOf = (key: HookKey) => new HookCaller(key, () => x.host.clock.now());
  return { x, app, newKey, callerOf };
}
const done = (x: WholeDaemon): number => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length;

/** The files of the installation in which this text stands. */
const filesWith = (root: string, text: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .filter((path) => readFileSync(path).includes(text));

test('webhook.key_made: code makes the key, tells it once to the device that asks, and keeps it nowhere else', async (t) => {
  const { x, app, newKey, callerOf } = await start(t);
  assert.deepEqual((await app.one('parcel')).hooks, [{ hook: 'parcel', hasKey: false }]);
  const op = { clientOpId: 'op-new-key' };
  const first = (await x.phone.call('POST', ROUTE, op)) as unknown as HookKey;
  assert.deepEqual(first.headers, ['X-Xinu-Timestamp', 'X-Xinu-Delivery', 'X-Xinu-Signature']);
  assert.match(first.address, /^http:\/\/127\.0\.0\.1:\d+\/v1\/hooks\/parcel$/);
  assert.equal(Buffer.from(first.key, 'base64url').length, 32);
  assert.equal(x.mac.secrets.get('hook.parcel'), first.key);
  await assert.rejects(x.phone.call('POST', ROUTE, op), /conflict/, 'the same request is not told it again');
  const later = await app.list();
  assert.deepEqual(later.automations.find((a) => a.slug === 'parcel')?.hooks, [
    { hook: 'parcel', hasKey: true },
  ]);

  const parcel = callerOf(first);
  const called = await parcel.call({ delivery: 'one', body: '{"from":"the harbour"}' });
  assert.equal(called.status, 202);
  await until('it is done', () => done(x) === 1);
  assert.deepEqual(
    x.rows('SELECT id, trigger_key FROM occurrences').map((o) => ({ ...o })),
    [{ id: called.body['occurrenceId'], trigger_key: 'h:one' }],
  );
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
  const [run] = x.rows('SELECT r.attended, h.labels FROM runs r JOIN threads h ON h.id = r.thread_id');
  assert.equal(run?.['attended'], 0);
  assert.equal((JSON.parse(String(run['labels'])) as { untrusted: boolean }).untrusted, true);
  const asked = JSON.stringify(x.script.seen);
  assert.match(asked, /the harbour/);

  const second = await newKey();
  assert.notEqual(second.key, first.key);
  assert.deepEqual(await parcel.call(), REFUSED);
  assert.deepEqual(await parcel.call({ path: '/v1/hooks/window' }), REFUSED);
  const synced = JSON.stringify([later, await app.list(), x.rows('SELECT * FROM events')]);
  await x.stop();
  for (const { key } of [first, second]) {
    for (const text of [asked, synced, x.lines.join('')]) assert.ok(!text.includes(key));
    assert.deepEqual(filesWith(x.root, key), []);
  }
  x.script.check();
});

test('daemon.webhook_killed: killed around the call, the caller sends it again and it is done once', async (t) => {
  for (const point of ['before_hook_fire', 'after_hook_fire'])
    await t.test(point, async (t) => {
      const { x, app, newKey, callerOf } = await start(t);
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      const parcel = callerOf(await newKey());
      const call = { delivery: 'one' };
      await assert.rejects(parcel.call(call));
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      await beginNow(x.phone);
      const end = performance.now() + 60_000;
      const again = async (): Promise<number> =>
        (await parcel.call(call).catch(() => ({ status: 0 }))).status;
      // The way in opens a moment after its part has begun.
      while ((await again()) !== 202) assert.ok(performance.now() < end, second.lines().slice(-6).join('\n'));
      while ((await app.one('parcel')).last?.state !== 'done') {
        assert.ok(performance.now() < end, second.lines().slice(-6).join('\n'));
        await x.phone.sync();
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(x.rows('SELECT id FROM occurrences').length, 1);
      assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
    });
});
