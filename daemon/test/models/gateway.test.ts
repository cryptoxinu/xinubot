import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Refused } from '../support/scripted-client.ts';
import { says, sign, threadOf } from '../support/two-models.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const refused = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

test('gateway.models: the phone reads what a sign-in offers, with an entry for each space it names', async (t) => {
  const { phone } = await wholeDaemon(t, []);
  const { models, suggested } = await phone.call('GET', '/models?provider=fake&spaces=personal,work');
  assert.deepEqual(
    (models as { provider: string; model: string }[]).map((m) => [m.provider, m.model]),
    [['fake', 'main']],
  );
  assert.deepEqual(
    (suggested as { space: string }[]).map((s) => s.space),
    ['personal', 'work'],
  );
  await assert.rejects(phone.call('GET', '/models?provider=nobody&spaces=work'), refused('not_found'));
});

test('gateway.prices: the phone enters a price and a credit, and reads both back', async (t) => {
  const { phone } = await wholeDaemon(t, []);
  const entry = { kind: 'price', provider: 'fake', model: 'other', input: 2_000_000, output: 9_000_000 };
  await phone.change('POST', '/prices', { entry });
  await phone.change('POST', '/prices', { entry: { kind: 'credit', provider: 'fake', loadedMicro: 7 } });
  const { prices, credits } = await phone.call('GET', '/prices');
  const own = (prices as { model: string; input: number; source: string }[]).find((p) => p.model === 'other');
  assert.deepEqual([own?.input, own?.source], [2_000_000, 'owner']);
  assert.deepEqual(
    (credits as { provider: string; loadedMicro?: number; leftMicro: number }[]).map((c) => [
      c.provider,
      c.leftMicro,
    ]),
    [['fake', 7]],
  );
});

test('gateway.models: an entry that was suggested and that the owner signs lets its space use the model', async (t) => {
  const d = await wholeDaemon(t, [says('fake')]);
  await d.host.need('bots');
  const { suggested } = await d.phone.call('GET', '/models?provider=fake&spaces=work');
  const [first] = suggested as { space: string; entry: JsonObject }[];
  const value = { ...first?.entry, trains: 'no' };
  await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'provider_entry', key: 'work/fake', value }],
  });
  const id = await threadOf(d, 'primary', 'work');
  assert.equal(await d.ask(id, 'Hello'), 'failed', 'nothing goes out before the signature');
  await sign(d);
  assert.equal(await d.ask(id, 'Hello'), 'succeeded', d.lines.slice(-4).join(''));
  d.script.check();
});
