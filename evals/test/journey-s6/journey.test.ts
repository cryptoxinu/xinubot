import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch, hit, post } from '../../../daemon/test/support/fake-search.ts';
import { page, startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { type Turn, judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const TEXT = 'The harbour of the town was made deeper in this year, and larger ships come now. '.repeat(6);

/** The part of S6 without a browser: what a page behind a challenge needs comes with L17. */
test('journey.S6_phase3: cache, a service that is full, a second one, X, four pages of five, and an answer that says what is missing', async (t) => {
  const web = await startFixtureWeb(t);
  const search = new FakeSearch(web);
  const found = [1, 2, 3, 4, 5].map((n) => hit(n));
  search.answers('exa', found);
  search.answers('tavily', found);
  search.answers('xai', [post(1)]);
  for (const n of [1, 2, 3, 4]) web.set(`/story/${n}`, { body: page(`Story ${n}`, TEXT) });
  web.set('/story/5', {
    status: 403,
    body: '<title>Just a moment...</title><script src="https://challenges.cloudflare.com/x"></script>',
  });
  const first = { op: 'search', query: 'harbour of the town' };
  const turns = [
    ...[call('web_search', first), says('Five stories.')],
    // The next day of the work: the same question comes from the cache, and another finds the first service full.
    call('web_search', first),
    call('web_search', { op: 'search', query: 'deeper harbour ships' }),
    call('web_search', { op: 'x_search', query: 'harbour' }),
    call('web_fetch', { op: 'fetch', urls: found.map((f) => f.url) }),
    says(
      'The harbour was made deeper [s1] [s2], and larger ships come [s3] [s4]. People on X say so too [s6].\n' +
        'I could not read the fifth story: its site wants to see a person first.',
    ),
    // "I could not" may be a refusal, so a model looks at it. It is none.
    judgedAs('done'),
  ];
  const secrets = Object.fromEntries(['tavily', 'exa', 'xai-search'].map((n) => [`provider.${n}`, 'a-key']));
  const d = await wholeDaemon(t, turns, { web, secrets });
  d.store.tx((tx) => {
    const entries = { tavily: {}, exa: {}, 'xai-search': { billing: { acceptedMicro: 280_000 } } };
    for (const [name, more] of Object.entries(entries))
      signed(tx, {
        ...{ kind: 'provider_entry', key: `personal/${name}`, at: Date.now() },
        value: { kind: 'search', ...more },
      });
  });
  const ask = async (words: string): Promise<void> => {
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
  };
  await ask('Find stories about the harbour.');
  search.fails('tavily', { status: 429, headers: { 'retry-after': '600' } });
  await ask('What is new at the harbour? Read all five.');
  d.script.check();

  assert.deepEqual(
    (['tavily', 'exa', 'xai'] as const).map((s) => search.hits(s)),
    [2, 1, 1],
    'the question that was asked before went nowhere',
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((n) => web.hits(`/story/${n}`)),
    [1, 1, 1, 1, 1],
  );
  const [last] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1");
  const said = String(last?.['blocks']);
  for (const n of [1, 2, 3, 4]) assert.ok(said.includes(`(${found[n - 1]?.url ?? ''})`), `story ${n}`);
  assert.doesNotMatch(said, /source not found|story\/5/);
  assert.match(d.script.seen.map((s) => JSON.stringify(s)).join(''), /not_read[^]*challenge/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
});
