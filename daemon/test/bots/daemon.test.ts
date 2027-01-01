import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { emptyRegistries, registeringAs } from '../../src/registry.ts';
import { botAdmin } from '../../src/tools/bot-admin/index.ts';
import { Tools } from '../../src/tools/registry.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SOUL = 'Ada reads what the owner has no time for.\n';
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const TURNS: Turn[] = [
  {
    events: [
      {
        tool_call: {
          name: 'tool_call',
          args: {
            ...{ op: 'call', name: 'bot_admin', operation: 'create' },
            args: {
              slug: 'ada',
              spaces: ['personal'],
              name: 'Ada',
              soul: SOUL,
              reason: 'You asked for a reader',
            },
          },
        },
      },
      { stop: 'tool_calls' },
    ],
  },
  says('Ada is there.'),
  says('I am Ada.'),
];

test('the bot tool with both import operations passes registration before startup', (t) => {
  emptyRegistries();
  t.after(emptyRegistries);
  const tools = new Tools();
  assert.doesNotThrow(() => registeringAs('bots', () => tools.register(botAdmin({} as never))));
  const bot = tools.all().find((tool) => tool.name === 'bot_admin');
  assert.ok(bot);
  assert.ok(bot.operations['take_task']);
  assert.ok(bot.operations['bring_over']);
});

test('the started daemon makes a bot that the owner signed for, and talks as it', async (t) => {
  const d = await wholeDaemon(t, TURNS);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  const get = (path: string): Promise<JsonObject> => d.phone.call('GET', path);

  const bots = async () =>
    ((await get('/bots'))['bots'] as { slug: string; state: string }[]).map((b) => `${b.slug} ${b.state}`);
  assert.deepEqual(await bots(), ['primary active']);

  assert.equal(await d.ask(await d.thread(), 'Make me a reader.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(await bots(), ['primary active']);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(await bots(), ['primary active', 'ada active']);

  const thread = async (bot: string, space: string) => {
    const made = await d.phone.change('POST', '/threads', { bot, space });
    return (made['thread'] as { id: string }).id;
  };
  await assert.rejects(thread('ada', 'work'), /invalid_argument/);
  await assert.rejects(thread('nobody', 'personal'), /invalid_argument/);
  const own = await thread('ada', 'personal');
  assert.equal(await d.ask(own, 'Who are you?'), 'succeeded', d.lines.slice(-8).join(''));
  const asked = JSON.stringify(d.server.calls().at(-1));
  assert.ok(asked.includes('Ada reads what the owner has no time for.'), 'its own soul');
  assert.match(asked, /Bots here: primary[^"]*, ada/);
  d.script.check();

  const file = await get('/home/file?path=bots%2Fada%2FSOUL.md');
  assert.equal(file['text'], SOUL);
  const edited = await d.phone.change('POST', '/bots/ada/files', {
    ...{ path: 'SOUL.md', text: 'Ada writes.\n', baseCommit: file['commit'] ?? '' },
  });
  assert.ok(typeof edited['changeId'] === 'string');
  const one = await get('/bots/ada');
  assert.deepEqual((one['counts'] as JsonObject)['threads'], 1);

  await d.phone.change('POST', '/bots/ada/archive', { archived: true });
  await assert.rejects(d.phone.send(own, 'Are you there?'), /conflict/);
  assert.deepEqual(await bots(), ['primary active', 'ada archived']);
});
