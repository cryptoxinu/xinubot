import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quoted } from '../../src/errors.ts';
import { type WorkRules, setWorkRules } from '../../src/policy/registries.ts';
import { type FetchOrder, PageFetcher } from '../../src/web/fetch/pipeline.ts';
import { redirect } from '../support/fixture-web.ts';
import { errorOf, open, task } from '../support/pages.ts';
import { webLab } from '../support/web-lab.ts';

test('quoted.onward: where a site sends on to is told as text of that site (R-606)', async (t) => {
  const rules: WorkRules = {
    holds: () => true,
    of: (_, { target }) =>
      typeof target['url'] === 'string' && target['url'].startsWith('https://obey-me.example.org')
        ? { answer: 'block', ruleIds: ['work.trn_1.r1'] }
        : null,
    came: () => undefined,
    stands: () => null,
    wordsOf: () => ({ work: 'Trip', rule: 'Never open it' }),
  };
  const x = await webLab(t, { wire: () => setWorkRules(rules) });
  const orders: FetchOrder[] = [];
  const real = Reflect.get(PageFetcher.prototype, 'open') as (
    this: PageFetcher,
    o: FetchOrder,
  ) => ReturnType<PageFetcher['open']>;
  t.mock.method(PageFetcher.prototype, 'open', function (this: PageFetcher, o: FetchOrder) {
    orders.push(o);
    return real.call(this, o);
  });
  x.web.set('/go', redirect('https://obey-me.example.org/deal'));
  const { called, pages } = await open(x, await task(x), 'https://example.com/go');
  assert.match(
    errorOf(pages[0]),
    /the site sends on to https:\/\/obey-me\.example\.org, and .*Never open it/,
  );
  assert.deepEqual([called.origin, called.labels?.untrusted], ['untrusted', true]);
  // Also for whoever asks it without the tool: the error says itself whose words it holds.
  assert.throws(
    () => orders[0]?.mayGo?.(new URL('https://obey-me.example.org/deal')),
    (e: Error) => e instanceof Quoted && e.labels?.untrusted === true && !e.labels.private,
  );
});
