import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Automation } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

test('daemon.web_check: a bot finds the check, and reads what is proved and what is not before it answers', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('/dal', { body: page('The Dal', LONG, 'The Dal weighs 900 g.') });
  const claims = [
    { claim: 'The Dal weighs 900 g.', source: 's1', quote: 'The Dal weighs 900 g' },
    { claim: 'The Dal weighs 800 g.', source: 's1', number: '800 g' },
  ];
  const d = await wholeDaemon(
    t,
    [
      call('tool_search', { op: 'search', query: 'check the quotes and numbers' }),
      call('web_fetch', { op: 'fetch', urls: ['https://example.org/dal'] }),
      call('tool_call', { op: 'call', name: 'web_check', operation: 'check', args: { claims } }),
      {
        events: [
          { text: 'It weighs 900 g [s1].\n\n## Not proved\n\nThat it weighs 800 g.' },
          { stop: 'end' },
        ],
      },
    ],
    { web },
  );
  const thread = await d.thread();
  const state = await d.ask(thread, 'How heavy is the tent on https://example.org/dal ?');
  assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.deepEqual(
    d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' ORDER BY n").map((s) => Object.values(s)),
    [
      ['tool_search', 'done'],
      ['web_fetch', 'done'],
      ['web_check', 'done'],
    ],
  );
  const [, found = '', , checked = ''] = d.script.seen.map(textOf);
  assert.match(found, /web_check/);
  assert.match(checked, /found\W+n\W+1\W+source\W+s1/);
  assert.match(checked, /notProved\W+n\W+2\W+claim\W+The Dal weighs 800 g/);
  assert.match(checked, /under a heading of its own/);
  assert.equal(web.hits('example.org/dal'), 1, 'the check opens nothing');
});

const RESEARCH = join(import.meta.dirname, '../../../recipes/bots/research.xinu-recipe.json');
test('daemon.web_check: the automations of Research may use the check, as policy reads their own lists of tools', async (t) => {
  const { automations } = JSON.parse(readFileSync(RESEARCH, 'utf8')) as {
    automations: { automation: Automation }[];
  };
  assert.equal(automations.length, 2);
  const web = await startFixtureWeb(t);
  web.set('/dal', { body: page('The Dal', LONG, 'The Dal weighs 900 g.') });
  const url = 'https://example.org/dal';
  const claims = [{ claim: 'The Dal weighs 900 g.', source: 's1', quote: 'The Dal weighs 900 g' }];
  const d = await wholeDaemon(t, [], { web });
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  const firings = () => d.rows('SELECT automation, state, ended_at FROM occurrences ORDER BY id');
  for (const [i, { automation: its }] of automations.entries()) {
    const { slug, prompt = '' } = its;
    d.script.add(
      call('web_fetch', { op: 'fetch', urls: [url] }),
      call('tool_call', { op: 'call', name: 'web_check', operation: 'check', args: { claims } }),
      says('Nothing new.'),
    );
    const made = await app.put(
      automation({
        ...{ ...its, prompt: `${prompt}\n\nThe page: ${url}`, trigger: every('0 8 1 1 *') },
        delivery: { space: 'personal', notify: 'inbox' },
      }),
    );
    await app.enable(made.ref);
    await app.run(slug);
    await until(`${slug} has ended`, () => firings().filter((f) => f['ended_at'] !== null).length > i);
    const checked = textOf(d.script.seen.at(-1) ?? assert.fail('the model was not asked'));
    assert.match(checked, /found\W+n\W+1\W+source\W+s1/, `${slug}\n${d.lines.slice(-8).join('')}`);
  }
  d.script.check();
  assert.deepEqual(
    d.rows("SELECT tool, status FROM steps WHERE tool = 'web_check'").map((s) => Object.values(s)),
    [
      ['web_check', 'done'],
      ['web_check', 'done'],
    ],
  );
});
