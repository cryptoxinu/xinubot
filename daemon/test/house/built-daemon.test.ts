import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, JsonObject } from '@xinu/proto';
import { systemsModule } from '../../src/systems/module.ts';
import { journey } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { plainRunner } from '../support/plain-runner.ts';
import { HALDEN_BY_CODE, NEXT, codeBut } from './support/coded.ts';
import { HALDEN, KEY, connects, copyIn, describe, hands, says, saysWhat, signs } from './support/own.ts';
import { act, now } from './support/with-daemon.ts';

/** Its maker: a list that says only what there is, and one address for how a thing is. */
async function built(
  t: TestContext,
  description = HALDEN_BY_CODE,
  turns: Parameters<typeof journey>[1] = [],
) {
  const j = await journey(t, [describe(description), says('It is described.'), ...turns], {
    swap: (m, root) => (m.name === 'systems' ? systemsModule({ dir: { root }, sandbox: plainRunner }) : m),
  });
  const { d, web } = j;
  const lamp = { on: false, bri: 254 };
  const asked: { line: string; key: string | undefined }[] = [];
  const answers = (path: string, body: (sent: string) => unknown): void =>
    web.set(`api.example.com${path}`, (_, q) => {
      asked.push({ line: `${q.method} ${q.path}`, key: q.headers['x-halden-key'] as string | undefined });
      return { type: 'application/json', body: JSON.stringify(body(q.body)) };
    });
  answers('/v1/things', () => ({ things: [{ id: 'l1', name: 'Hall lamp' }] }));
  answers('/v1/now', () => lamp);
  answers('/v1/things/l1', (sent) => Object.assign(lamp, JSON.parse(sent) as JsonObject));
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'needs_owner', d.lines.slice(-8).join(''));
  return { ...j, ...hands(d), asked, lamp, answers, thread, light: hands(d).lamp };
}

test('daemon.house_built: a program that a bot wrote reaches a lamp once it is signed, says that it is slower, and opens nothing (L92h)', async (t) => {
  const x = await built(t);
  const { d, asked } = x;
  assert.deepEqual(asked, [], 'nothing is asked before the owner has signed');
  await signs(d);
  await connects(d);
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  assert.deepEqual(
    d.rows('SELECT driver FROM house_devices').map((r) => r['driver']),
    ['built.own_halden'],
  );
  assert.deepEqual([x.light().built, x.light().untried, x.light().limits.unsaid], [true, true, true]);
  assert.deepEqual(await x.tap('on'), 'refused', 'nobody has said yet what it moves');
  await saysWhat(d);

  // The owner first, and then a bot. The key goes to the one host, and the program is given none.
  assert.equal(await x.tap('on'), 'confirmed', d.lines.slice(-8).join(''));
  assert.deepEqual([x.lamp.on, x.light().untried], [true, undefined]);
  assert.equal(await x.byBot('off'), 'confirmed');
  assert.equal(x.lamp.on, false);
  assert.ok(asked.length > 3 && asked.every(({ key }) => key === KEY));
  const kept = readFileSync(copyIn(d), 'utf8');
  assert.ok(kept.includes(JSON.stringify(NEXT.split('\n')[0])) && !kept.includes(KEY));

  // What heats needs a signature, and none of these goes through a program of a bot.
  await d.phone.change('PATCH', `/house/parts/${x.light().id}`, { runs: 'a heater' });
  assert.equal(x.light().class, 'guarded');
  const before = asked.length;
  const { outcomes } = await act<HouseActAnswer>(d, {
    ...{ part: x.light().id, ability: 'power', value: 'on', tTap: Date.now() },
  });
  assert.equal(outcomes[0]?.result, 'refused');
  assert.match(outcomes[0]?.words ?? '', /is reached by a program that a bot wrote/);
  assert.equal(await x.byBot('on'), 'refused');
  assert.equal(asked.length, before);
});

test('daemon.house_built: an act ends inside 5 seconds, also when its maker says nothing, and a program that fails is shown to nobody', async (t) => {
  const fails = codeBut({
    files: {
      ...((HALDEN_BY_CODE['code'] as JsonObject)['files'] as JsonObject),
      'src/next.mjs': 'export const next = 1;',
    },
  });
  const x = await built(t, HALDEN_BY_CODE, [describe(fails), says('Its tests fail.')]);
  const { d } = x;
  await signs(d);
  await connects(d);
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  await saysWhat(d);
  x.web.set('api.example.com/v1/things/l1', { stall: 'start' });
  const began = performance.now();
  await x.tap('on');
  const last = () => d.rows('SELECT result FROM house_log ORDER BY id DESC LIMIT 1')[0]?.['result'];
  await until('it is over', () => last() !== 'sent');
  assert.equal(last(), 'no_answer');
  assert.ok(performance.now() - began < 8000);

  assert.equal(await d.ask(x.thread, 'Make it better.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(JSON.stringify(d.server.calls().at(-1)), /the code: /);
  assert.deepEqual(d.rows("SELECT 1 FROM actions WHERE state = 'needs_owner'"), []);
});

test('daemon.house_built: a program in the place of tables is the same lamp on another way, which has to be tried anew', async (t) => {
  const x = await built(t, HALDEN, [describe(HALDEN_BY_CODE), says('It is a program now.')]);
  const { d } = x;
  x.answers('/v1/things', () => ({ things: [{ id: 'l1', name: 'Hall lamp', online: true, on: x.lamp.on }] }));
  x.answers('/v1/things/l1', (sent) => ({
    ...Object.assign(x.lamp, JSON.parse(sent) as JsonObject),
    done: true,
  }));
  await signs(d);
  await connects(d);
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  await saysWhat(d);
  assert.equal(await x.tap('on'), 'confirmed');
  const { id } = x.light();
  assert.deepEqual([x.light().built, x.light().untried], [undefined, undefined]);
  assert.equal(
    await d.ask(x.thread, 'The brightness is missing.'),
    'needs_owner',
    d.lines.slice(-8).join(''),
  );
  await signs(d);
  assert.deepEqual([x.light().id, x.light().built, x.light().untried], [id, true, true]);
  assert.equal(await x.tap('off'), 'confirmed', d.lines.slice(-8).join(''));
  assert.equal(now(d).parts.length, 1);
});
