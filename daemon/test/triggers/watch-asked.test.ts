import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://example.org/shop';
const watch: JsonObject = {
  ...{ name: 'The shop', slug: 'watch', script: { language: 'sh', source: 'echo \'{"result":"nothing"}\'' } },
  trigger: {
    ...{ kind: 'event_source', source: { type: 'web', url: SHOP, everyMinutes: 60 } },
    ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
  },
};
const create: Turn = calls({
  name: 'tool_call',
  args: { op: 'call', name: 'schedule', operation: 'create', args: { automation: watch } },
});

async function lab(t: TestContext, turns: Turn[]) {
  const web = await startFixtureWeb(t);
  // The site wants no programs there.
  web.set('example.org/robots.txt', { type: 'text/plain', body: 'User-agent: *\nDisallow: /shop\n' });
  web.set('example.org/shop', { body: page('Shop', LONG) });
  web.set('example.com/list', { body: page('List', `${LONG} <a href="${SHOP}">The shop</a>`) });
  const x = await wholeDaemon(t, turns, { web });
  assert.equal(await x.host.need('triggers'), 'ready', x.lines.slice(-8).join(''));
  return { x, web, app: automationApp(x.phone) };
}
const watched = "SELECT automation, state FROM watches WHERE source = 'event:web'";

test('watch.owner_named: what the owner asks for is watched, whatever its site says, and nothing is said of that', async (t) => {
  const { x, web } = await lab(t, [create, says('I look at it each hour.')]);
  assert.equal(
    await x.ask(await x.thread(), `Watch ${SHOP} for me.`),
    'succeeded',
    x.lines.slice(-8).join(''),
  );
  await until('it has looked', () => typeof x.rows(watched)[0]?.['state'] === 'string');
  assert.deepEqual([web.hits('example.org/shop'), web.hits('example.org/robots.txt')], [1, 0]);
  assert.doesNotMatch(x.script.seen.at(-1)?.blocks.at(-1)?.body ?? '', /robots|programs/);
  x.script.check();
});

test('watch.owner_named: a bot does not propose by itself to watch a page whose site wants none', async (t) => {
  const { x, web, app } = await lab(t, [
    calls({ name: 'web_fetch', args: { op: 'fetch', urls: ['https://example.com/list'] } }),
    create,
    says('Nothing to watch.'),
  ]);
  const own = automation({
    ...{
      slug: 'look',
      name: 'Look around',
      prompt: 'Read https://example.com/list and watch what is worth it.',
    },
    ...{ why: WHY, tools: ['web_fetch', 'schedule'] },
  });
  await app.enable((await app.put(own)).ref);
  await app.run('look');
  await until('it is over', () => x.script.seen.length === 3);
  assert.match(x.script.seen.at(-1)?.blocks.at(-1)?.body ?? '', /asks programs to leave/);
  assert.deepEqual([x.rows(watched), web.hits('example.org/shop')], [[], 0]);
});

test('daemon.triggers: "tell me when this drops under 400" is one card, one signature and one word, and a quiet day asks no model', async (t) => {
  const HOUR = 60 * 60_000;
  const LAMP = 'https://example.com/lamp';
  const price: JsonObject = {
    ...{ name: 'The lamp', slug: 'lamp', prompt: 'Tell the owner what the lamp costs now.' },
    trigger: {
      ...{ kind: 'event_source', source: { type: 'web', url: LAMP, everyMinutes: 60 } },
      ...{ extract: { type: 'css', selector: '.price' }, state: 'crossed', cooldown: 24 * 60 },
      filter: [{ field: 'value', op: 'below', value: 400 }],
    },
  };
  const { x, web, app } = await lab(t, [
    calls({
      name: 'tool_call',
      args: { op: 'call', name: 'schedule', operation: 'create', args: { automation: price } },
    }),
    says('I look at it each hour.'),
    calls({ name: 'send_card', args: { op: 'text', markdown: 'The lamp costs € 380 now.' } }),
    says('Done.'),
  ]);
  const costs = (euros: string): void =>
    web.set('example.com/lamp', {
      body: page('Lamp', `${LONG} <span class="price">€ ${euros}</span>`),
    });
  const lamp = () => x.rows("SELECT state, next_at FROM watches WHERE automation = 'lamp'")[0];
  /** An hour later it has looked once more, and all that came of it is over. */
  const nextLook = async (): Promise<void> => {
    const looks = web.hits('example.com/lamp');
    const due = lamp()?.['next_at'];
    await x.waited(HOUR);
    await until('it looks', () => web.hits('example.com/lamp') > looks);
    await until('it has looked', () => lamp()?.['next_at'] !== due);
  };
  costs('450,00');
  const said = await x.ask(await x.thread(), `Tell me when the price on ${LAMP} drops under 400.`);
  assert.equal(said, 'needs_owner', x.lines.slice(-8).join(''));
  const cards = () => x.rows("SELECT id FROM cards WHERE kind = 'approval'").length;
  const isThere = (await app.all()).some((a) => a.slug === 'lamp');
  assert.deepEqual([cards(), isThere, web.hits('example.com/lamp')], [1, false, 0]);
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));
  assert.deepEqual([cards(), (await app.one('lamp')).enabled], [1, true]);
  await until('the first look', () => typeof lamp()?.['state'] === 'string');
  for (let i = 0; i < 24; i++) await nextLook();
  assert.equal(x.script.seen.length, 2, 'a quiet day asks no model');

  const fired = (state = '%') =>
    x.rows("SELECT id FROM occurrences WHERE automation = 'lamp' AND state LIKE ?", state).length;
  costs('380,00');
  await nextLook();
  await until('it is told', () => fired('done') === 1);
  for (const euros of ['410,00', '390,00']) {
    costs(euros);
    await nextLook();
  }
  // The card that the owner has signed holds the task with the same words.
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text' AND body LIKE '%lamp costs%'").length, 1);
  assert.deepEqual([fired(), x.script.seen.length], [1, 4]);
  x.script.check();
});
