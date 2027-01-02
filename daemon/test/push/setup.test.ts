import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthAnswer, HealthComponent, HealthResult, SetupAnswer } from '@xinu/proto';
import type { Tx } from '../../src/store/index.ts';
import { signed } from '../support/engine-start.ts';
import { ACK, cardOf, letIn } from '../support/newcomers.ts';
import { pushLab } from '../support/push-lab.ts';

test('SetupRows: each row says what is stored now, and one that nobody fills comes later', async (t) => {
  const posture: HealthResult['posture'] = [{ check: 'filevault', state: 'fault', critical: true }];
  let talks: string[] = [];
  const x = await pushLab(t, {
    wire(h) {
      h.provide('hostStatus', {
        serving: () => undefined,
        health: () => ({ posture }) as unknown as HealthResult,
      });
      h.provide('allowedChain', (chain, p) => (p.spaces.every((s) => talks.includes(s)) ? chain : []));
      h.extend('setupRows', (s) => {
        s.fill('backup', () => ({ state: 'next', reason: 'Choose a place.' }));
        assert.throws(() => s.fill('backup', () => ({ state: 'done' })), { code: 'conflict' });
        assert.throws(() => s.fill('ask', () => ({ state: 'done' })), { code: 'conflict' });
      });
    },
  });
  const states = async (): Promise<string> => {
    const { rows } = (await x.phone.call('GET', '/setup')) as unknown as SetupAnswer;
    return rows.map((r) => `${r.name} ${r.state}`).join(', ');
  };
  const later =
    'access later, permissions later, host_ready later, backup next, accounts later, voices later';
  assert.equal(
    await states(),
    `host next, pair done, limits next, model_key next, ask later, second_device next, ${later}`,
  );
  posture.pop();
  const put = (kind: 'limit' | 'provider_entry', key: string, value: object): void =>
    x.g.host.store.tx((tx: Tx) => signed(tx, { kind, key, value, at: x.g.clock.now() } as never));
  put('limit', 'day', { ceilingMicro: 5_000_000 });
  put('limit', 'month', { ceilingMicro: 100_000_000 });
  const entry = { slug: 'fake', kind: 'model', trains: 'no', models: [{ model: 'm', role: 'primary' }] };
  put('provider_entry', 'personal/fake', entry);
  put('provider_entry', 'work/fake', entry);
  // The one that signed these can approve as well.
  const rest = `second_device done, ${later}`;
  talks = ['personal'];
  assert.equal(await states(), `host done, pair done, limits done, model_key next, ask later, ${rest}`);
  talks = ['personal', 'work'];
  assert.equal(await states(), `host done, pair done, limits done, model_key done, ask next, ${rest}`);
  x.ends(x.run(x.g.thread()), 'Hello.');
  assert.equal(await states(), `host done, pair done, limits done, model_key done, ask done, ${rest}`);
  const told = x.g.rows(
    "SELECT json_extract(payload, '$.state') AS s FROM events WHERE json_extract(payload, '$.component') = 'setup'",
  );
  // Once when the phone was paired, once with the first answer.
  assert.deepEqual(told, [{ s: 'ok' }, { s: 'ok' }]);
});

test('second_device: done when two devices of the owner can approve, and Health says so until then', async (t) => {
  const rows: (() => HealthComponent[])[] = [];
  const x = await pushLab(t, {
    wire(h) {
      h.provide('healthParts', {
        also: (r) => void rows.push(r),
        components: () => rows.flatMap((r) => r()),
        dates: () => [],
      });
    },
  });
  x.g.thread();
  const look = async (): Promise<(string | undefined)[]> => {
    const { rows: all } = (await x.phone.call('GET', '/setup')) as unknown as SetupAnswer;
    const health = (await x.phone.call('GET', '/health')) as unknown as HealthAnswer;
    return [
      all.find((r) => r.name === 'second_device')?.state,
      health.components.find((c) => c.component === 'second_device')?.title,
    ];
  };
  const alone = ['next', 'Only one device can approve'];
  assert.deepEqual(await look(), alone);
  // One that the owner is still asked about signs nothing that counts (R-541).
  const mac = await letIn(x, x.phone, 'mac');
  assert.deepEqual(await look(), alone);
  await x.phone.answer(cardOf(x, mac), ACK);
  assert.deepEqual(await look(), ['done', undefined]);
  const [key] = x.g.rows("SELECT key_id FROM approval_keys WHERE device_id = ? AND state = 'active'", mac.id);
  await mac.change('POST', `/devices/${mac.id}/drop-approval`, { keyId: String(key?.['key_id']) });
  assert.deepEqual(await look(), alone);
});
