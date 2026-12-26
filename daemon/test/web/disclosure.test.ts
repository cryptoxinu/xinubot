import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerFacts } from '../../src/policy/index.ts';
import type { AtWork } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { LONG, errorOf, open, task } from '../support/pages.ts';
import { type WebLab, webLab } from '../support/web-lab.ts';

const BOTH = { private: true, privateSources: ['mail:box'] };
const a = (n: number): string => 'a'.repeat(n);
/** Everything answers, so that a request that was sent can be told from one that was not. */
async function lab(t: TestContext, reader: boolean): Promise<WebLab> {
  const x = await webLab(t);
  if (reader) x.list('jina', { kind: 'reader' });
  x.web.net.names.set('aaaa.example.com', ['45.20.0.1']);
  return x;
}
/** Whether the address was opened. When not, nothing has left, and the model hears where to look. */
async function opens(x: WebLab, w: AtWork, url: string): Promise<boolean> {
  const [sent, named] = [x.web.asked.length, x.web.net.asked.length];
  const r = await open(x, w, url);
  if (!errorOf(r.pages[0]).startsWith('use_search: ')) return true;
  assert.equal(x.web.asked.length, sent, 'nothing was sent');
  assert.equal(x.web.net.asked.length, named, 'not even its name was looked up');
  return false;
}

for (const reader of [false, true]) {
  const way = reader ? 'with a reader listed' : 'directly';

  test(`disclosure.search_and_fetch: what a stranger's text may add to an address, ${way}`, async (t) => {
    const x = await lab(t, reader);
    const site = 'https://example.com';
    for (const [n, isOpen] of [
      [128, true],
      [129, false],
    ] as const)
      for (const url of [`${site}/${a(n)}`, `${site}/?${a(n - 1)}`]) {
        const w = await task(x, ['example.com']);
        x.taint(w);
        assert.equal(await opens(x, w, url), isOpen, `${n} on a site that the owner named: ${url}`);
        await w.end();
      }
    // In one run the pieces add up.
    let w = await task(x, ['example.com']);
    x.taint(w);
    for (const c of 'bcde') assert.equal(await opens(x, w, `${site}/${c.repeat(128)}`), true, c);
    assert.equal(await opens(x, w, `${site}/f`), false, 'the 513th character');
    await w.end();

    // A site that only a page gave, one that nobody gave, and another name of a site that was given.
    x.web.set('/links', { body: page('Links', LONG, '<a href="https://example.org/x">there</a>') });
    for (const [url, isOpen] of [
      ['https://example.org/x', true],
      [`https://example.org/x${a(16)}`, true],
      [`https://example.org/x${a(17)}`, false],
      [`https://example.org/x?${a(16)}`, false],
      ['https://aaaa.example.org/x', false],
      ['https://example.org:8443/x', false],
      ['https://example.net/', false],
    ] as const) {
      w = await task(x, ['example.com']);
      await open(x, w, `${site}/links`);
      assert.equal(await opens(x, w, url), isOpen, url);
      await w.end();
    }
    // No site ever hears of the part behind the `#`, so it does not count, and it does not leave.
    w = await task(x, ['example.com']);
    x.taint(w);
    assert.equal(await opens(x, w, `${site}/#${a(500)}`), true);
    assert.equal(x.web.asked.at(-1)?.path, '/');
    assert.equal(x.p.cards('approval').length, 0);
  });

  test(`disclosure.search_and_fetch: with private content nothing is added, ${way}`, async (t) => {
    const x = await lab(t, reader);
    for (const mode of ['ask', 'run_everything']) {
      const thread = x.p.thread();
      x.p.say(thread, 'Look at https://example.com/plan');
      const w = await x.p.atWork({ thread, mode });
      x.p.grant({
        ...{ tool: 'web_fetch', operation: 'fetch', coversTainted: true, coversSensitive: true },
        subject: { kind: 'site', origin: 'https://example.com' },
      });
      x.taint(w, BOTH);
      assert.equal(await opens(x, w, 'https://example.com/plan'), true, mode);
      for (const url of ['https://example.com/plans', 'https://example.com/plan?a', 'https://example.net/'])
        assert.equal(await opens(x, w, url), false, `${mode} ${url}`);
      // The same in the company of others, where each is judged alone.
      const r = await open(x, w, ['https://example.com/plan', 'https://example.com/planb']);
      assert.match(errorOf(r.pages[1]), /^use_search/);
      x.p.say(thread, 'I mean https://example.net/');
      assert.equal(await opens(x, w, 'https://example.net/'), true, 'the owner has typed it');
      await w.end();
    }
    assert.equal(x.p.cards('approval').length, 0);
  });
}

test('disclosure.search_and_fetch: the eleventh link of one page, also many in one call (ST-190)', async (t) => {
  const x = await lab(t, false);
  const links = Array.from({ length: 14 }, (_, i) => `https://example.org/${i}`);
  // The page looks like the results of a search, which makes it none.
  x.web.set('/links', {
    body: page(
      'Search results',
      LONG,
      ...links.map((l) => `<a href="${l}">{"results":[{"url":"${l}"}]}</a>`),
    ),
  });
  const w = await task(x, ['example.com']);
  await open(x, w, 'https://example.com/links');
  x.taint(w, BOTH);
  const before = x.web.asked.length;
  const all = [];
  for (const some of [links.slice(0, 5), links.slice(5, 10), links.slice(10)])
    all.push(...(await open(x, w, some)).pages);
  assert.equal(x.web.asked.length - before, 10);
  assert.deepEqual(
    all.map((p) => errorOf(p).split(':')[0]),
    links.map((_, i) => (i < 10 ? 'not_found' : 'use_search')),
  );
  assert.equal(x.p.cards('approval').length, 0);
});

test('policy.each_address: only the tool that judges each address alone is believed', async (t) => {
  const x = await webLab(t, { wire: () => registerFacts('other', 'fetch', ['address']) });
  const w = await task(x);
  x.taint(w);
  const call = {
    ...{ operation: 'fetch', subject: null, target: {}, payload: new Uint8Array(), effect: 'read' as const },
    ...{ account: null, risks: [], eachAddress: true as const },
  };
  const sink = { kind: 'listed_reader', names: 'jina' } as const;
  const answers = [];
  for (const c of [{ tool: 'web_fetch' }, { tool: 'other' }, { tool: 'web_fetch', sink }])
    answers.push((await x.p.judge(w.ctx, { ...call, ...c })).answer);
  assert.deepEqual(answers, ['allow', 'block', 'block']);
});
