import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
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
