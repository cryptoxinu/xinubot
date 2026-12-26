import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type BrowserLab, browserLab } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { words } from '../support/core-tools.ts';

interface Answer {
  results?: { url: string; title: string }[];
  posts?: { url: string; author: string; text: string }[];
  provider?: string;
}
const results = (all: readonly [string, string][]): string =>
  `<title>Search</title><ol>${all
    .map(([url, title]) => `<li><h2><a href="${url}">${title}</a></h2><p>About ${title}.</p></li>`)
    .join('')}</ol><a href="/settings">Settings</a>`;

/** The search pages that stand in for the real ones: their names lead to this Mac. */
describe('searches in the browser', { skip: noChrome }, () => {
  let x: BrowserLab;
  const ends = new Ends();
  after(() => ends.run());
  afterEach(() => x.clear());
  before(async () => {
    x = await browserLab(ends);
    for (const h of ['duckduckgo.com', 'x.com']) x.web.net.names.set(h, ['45.20.0.1']);
  });

  test('site.refused_stays_private: a question for a signed-in site that is refused goes to nobody else', async () => {
    const host = 'shop.example.org';
    let isIn = true;
    x.web.set(`${host}/me`, () => ({
      body: isIn ? '<p id=who>alex@example.com</p>' : '<form><input type=password></form>',
    }));
    x.web.set(`${host}/find`, { body: results([['https://example.org/members', 'For members']]) });
    const account = x.site('members', host, { searches: 'web', searchUrl: `https://${host}/find?words={q}` });
    const w = await x.p.atWork();
    const c = await x.call(w, 'web_search', { op: 'search', query: 'the secret tent' });
    assert.match(words(c), /example\.org\/members/);
    assert.deepEqual([c.labels?.private, c.labels?.privateSources], [true, [`account:${account}`]]);
    await w.end();

    isIn = false;
    x.browser.sites.forget(account);
    const before = x.web.asked.length;
    const v = await x.p.atWork();
    const refused = await x.ask(v, 'the secret tent');
    assert.doesNotMatch(JSON.stringify(refused), /example\.org\/members/);
    const later = x.web.asked.slice(before);
    assert.deepEqual([...new Set(later.map((q) => q.host))], [host], 'no public page hears the question');
    assert.equal(
      later.some((q) => q.path.includes('secret')),
      false,
    );
    // Also not when the owner lists a public one later: this question was asked of the site alone.
    x.list('browser-duckduckgo');
    await x.ask(v, 'the secret tent');
    assert.equal(x.web.hits('duckduckgo.com/'), 0);
    await v.end();
    x.p.item('provider_entry', 'work/browser-duckduckgo', null);
  });

  test('ladder.browser_rungs: a page that is not listed is not asked, and a listed one is, by code', async () => {
    const cookies: string[] = [];
    x.web.set('duckduckgo.com/', (_, q) => {
      cookies.push(String(q.headers['cookie'] ?? ''));
      return {
        headers: { 'content-type': 'text/html', 'set-cookie': 'seen=1; Path=/' },
        body: results([
          ['https://example.org/tents', 'Light tents'],
          ['https://example.net/rain', 'Tents in the rain'],
        ]),
      };
    });
    const w = await x.p.atWork();
    const none = (await x.ask(w, 'light tents')) as JsonObject & Answer;
    assert.equal(none.results?.length ?? 0, 0, JSON.stringify(none));
    assert.equal(x.web.hits('duckduckgo.com/'), 0);

    x.list('browser-duckduckgo');
    const found = (await x.ask(w, 'light tents & rain')) as JsonObject & Answer;
    assert.deepEqual(
      found.results?.map((r) => r.url),
      ['https://example.org/tents', 'https://example.net/rain'],
      JSON.stringify(found),
    );
    assert.ok(x.web.asked.some((q) => q.path === '/?q=light%20tents%20%26%20rain'));
    assert.equal(x.browser.tabs.ofRun(w.run.id).length, 0, 'it keeps no tab');
    assert.equal(x.p.cards('approval').length, 0);

    // A second search is a stranger there again.
    await x.ask(w, 'another tent');
    assert.deepEqual(cookies, ['', '']);
    await w.end();
  });

  test('ladder.browser_rungs: posts of X, with who wrote them and when', async () => {
    x.web.set('x.com/search', {
      body: `<article><a href="/sam/status/123"><time datetime="2026-12-20T10:00:00Z">4d</time></a>
        <div data-testid=tweetText lang=en>The blue tent is dry</div></article><article>An advertisement</article>`,
    });
    x.list('browser-x');
    const w = await x.p.atWork();
    const found = await x.call(w, 'web_search', { op: 'x_search', query: 'blue tent' });
    assert.match(JSON.stringify(found), /x\.com\/sam\/status\/123/);
    assert.match(JSON.stringify(found), /The blue tent is dry/);
    assert.doesNotMatch(JSON.stringify(found), /advertisement/);
    await w.end();
  });
});
