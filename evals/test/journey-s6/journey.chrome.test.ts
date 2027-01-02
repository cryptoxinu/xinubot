import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Browser } from '../../../daemon/src/browser/service.ts';
import { testChrome } from '../../../daemon/test/support/browser-lab.ts';
import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeSearch, hit } from '../../../daemon/test/support/fake-search.ts';
import { page, startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { call, says } from '../../src/tasks/task.ts';

const TEXT = 'The harbour of the town was made deeper in this year, and larger ships come now. '.repeat(6);
const MINUTE = 60_000;

/** All of S6: the page that wants to see a person is opened by the browser, and the owner passes its check. */
test(
  'journey.S6: four pages of five, the fifth after the owner has shown that a person is there, and all are cited',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    const found = [1, 2, 3, 4, 5].map((n) => hit(n));
    new FakeSearch(web).answers('tavily', found);
    for (const n of [1, 2, 3, 4]) web.set(`/story/${n}`, { body: page(`Story ${n}`, TEXT) });
    let isPassed = false;
    let touched = 0;
    web.set('/touched', () => {
      touched += 1;
      return { body: '' };
    });
    web.set('/story/5', () =>
      isPassed
        ? { body: page('Story 5', 'The new quay of the harbour is 612 metres long. '.repeat(6)) }
        : {
            ...{ status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } },
            body: `<title>Just a moment...</title><h1>Are you a person?</h1><script>
            for (const e of ['pointermove', 'pointerdown', 'keydown', 'wheel'])
              addEventListener(e, () => fetch('/touched', { method: 'POST' }), true);</script>`,
          },
    );
    const fetches: JsonObject = { op: 'fetch', urls: found.map((f) => f.url) };
    const turns = [
      call('web_search', { op: 'search', query: 'harbour of the town' }),
      call('web_fetch', fetches),
      call('browser', { op: 'open', url: found[4]?.url ?? '' }),
      says('The harbour was made deeper [s1] [s2] [s3] [s4], and its new quay is 612 metres long [s5].'),
    ];
    const d = await wholeDaemon(t, turns, {
      ...{ web, browser: testChrome(web), secrets: { 'provider.tavily': 'a-key' } },
    });
    const entry = {
      kind: 'provider_entry',
      key: 'personal/tavily',
      value: { kind: 'search' },
      at: Date.now(),
    };
    d.store.tx((tx) => signed(tx, entry));
    assert.equal(await d.ask(await d.thread(), 'What is new at the harbour? Read all five.'), 'needs_owner');
    const cards = (kind: string) =>
      d.rows('SELECT state FROM cards WHERE kind = ?', kind).map((c) => c['state']);
    assert.deepEqual(cards('challenge'), ['open']);

    // The owner is busy. The page waits for longer than a tab that nobody uses.
    const { tabs } = d.host.port('browser') as Browser;
    const [tab] = tabs.all;
    d.later(12 * MINUTE);
    assert.equal(tab?.page?.page.isClosed(), false);
    isPassed = true;
    await tab.page.page.reload();
    const run = String(d.rows('SELECT id FROM runs')[0]?.['id']);
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    d.script.check();

    assert.deepEqual([cards('challenge'), cards('approval')], [['resolved'], []]);
    assert.equal(touched, 0, 'the bot sent nothing to the check');
    const [last] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1");
    for (const f of found) assert.ok(String(last?.['blocks']).includes(`(${f.url})`), f.url);
    assert.doesNotMatch(String(last?.['blocks']), /source not found/);
  },
);
