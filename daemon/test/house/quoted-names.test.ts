import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sentence } from '../../src/house/sentence.ts';
import { app } from '../support/connections-journey.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { FakeLifx } from './support/fake-lifx.ts';
import { now, pair, view, withHouse } from './support/with-daemon.ts';

const file = new URL('../../../proto/fixtures/house-names.json', import.meta.url);
const names = JSON.parse(readFileSync(file, 'utf8')) as { name: string; called: string; away?: string }[];

test('house.names: away from home only the lamp reached through its maker answers', async (t) => {
  const example = names.find((n) => n.away !== undefined) ?? assert.fail('no away example');
  const web = await startFixtureWeb(t);
  const { d, home, leaves } = await withHouse(t, [], undefined, { web });
  const local = await home.lamp('Local');
  assert.equal((await pair(d, local.code)).state, 'added');
  const maker = new FakeLifx(web);
  const key = 'canary-lamp-key';
  maker.tokens.add(key);
  maker.has('d073d5000001', example.name);
  const phone = app(d.phone);
  const { id } = await phone.add('house_maker.lifx', 'personal');
  await phone.enter(id, 'key', key);
  assert.equal((await phone.check(id))['status'], 'connected');
  await until('both lamps are in the house', () => now(d).parts.length === 2);
  leaves();
  await until('the server is away', () => now(d).place === 'away');
  const away = await view(d);
  assert.deepEqual(away.parts.map((p) => p.reach).sort(), ['away', 'ok']);
  assert.equal(away.line, example.away);
  const lamp = away.parts.find((p) => p.reach === 'ok') ?? assert.fail('no lamp');
  await d.phone.change('PATCH', `/house/parts/${lamp.id}`, { name: 'Reading lamp' });
  assert.equal((await view(d)).line, 'The server is not at home. Reading lamp still answers.');
});

test('house.names: only a device speaks between our quotation marks, also while a request is on its way', () => {
  assert.ok(names.length > 0);
  for (const { name, called } of names)
    for (const nameBy of ['device', 'owner'] as const) {
      const what = nameBy === 'device' ? called : name;
      const part: Parameters<typeof sentence>[0][number] = {
        name,
        nameBy,
        kind: 'garage',
        abilities: ['cover'],
        reach: 'ok',
        state: [{ ability: 'cover', value: { position: 100 }, at: 0, source: 'told' }],
      };
      assert.equal(sentence([part]), `${what} is open.`);
      assert.equal(sentence([{ ...part, reach: 'no_answer' }]), `${what} does not answer.`);
      const asked = { ability: 'cover', value: 0 } as const;
      assert.equal(sentence([{ ...part, asked }]), `Closing ${what} ...`);
    }
});
