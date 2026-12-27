import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const BLOG = 'https://example.org/blog';
const FEEDS = [
  'https://example.org/blog/feed',
  'https://news.example.com/rss.xml',
  'https://a.example.net/atom.xml',
];
const calls = (name: string, operation: string, args: JsonObject = {}): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation, args } } },
    { stop: 'tool_calls' },
  ],
});
const news = (params: JsonObject = {}): JsonObject => ({
  ...{ name: 'News on heat pumps', slug: 'news-heat-pumps' },
  trigger: { kind: 'cron', expr: '*/30 * * * *', tz: 'owner' },
  job: { runner: 'news', params: { subject: 'heat pumps', reads: FEEDS, ...params } },
});
type Item = readonly [title: string, path: string];
const rss = (items: readonly Item[]): string =>
  `<rss version="2.0"><channel><title>Site</title>${items
    .map(([title, path]) => `<item><title>${title}</title><link>${path}</link></item>`)
    .join('')}</channel></rss>`;

async function lab(t: TestContext, turns: Turn[]) {
  const web = await startFixtureWeb(t);
  const head = '<link rel="alternate" type="application/rss+xml" href="/blog/feed">';
  web.set('example.org/blog', { body: page('Blog', LONG).replace('</head>', `${head}</head>`) });
  const shows = (n: number, items: readonly Item[]): void => {
    const u = new URL(FEEDS[n] ?? '');
    web.set(u.host + u.pathname, { type: 'application/rss+xml', body: rss(items) });
  };
  for (const n of FEEDS.keys()) shows(n, [['An old pump', '/old']]);
  const d = await wholeDaemon(t, turns, { web });
  assert.equal(await d.host.need('triggers'), 'ready', d.lines.slice(-8).join(''));
  const looks = () =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'news-heat-pumps' AND ended_at IS NOT NULL")
      .length;
  const cards = () =>
    d.rows("SELECT body FROM cards WHERE kind = 'text' AND created_by = 'engine' ORDER BY id").map((c) => {
      const { markdown, text } = JSON.parse(String(c['body'])) as { markdown?: string; text?: string };
      return markdown ?? text ?? '';
    });
  const atWork = () =>
    d.rows("SELECT id FROM occurrences WHERE state = 'running' OR (state = 'due' AND started_at IS NOT NULL)")
      .length > 0;
  /** The time goes on minute by minute: after a longer gap the scheduler takes it that the Mac has slept. */
  const nextLook = async (): Promise<void> => {
    const before = looks();
    for (let minutes = 0; looks() === before; minutes++) {
      assert.ok(minutes < 90, `it has not looked: ${JSON.stringify(d.rows('SELECT * FROM occurrences'))}`);
      await d.waited(MINUTE);
      await until('the look ends', () => !atWork());
      // What the minute has woken has its turn.
      for (let n = 0; n < 20; n++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { d, web, shows, looks, cards, nextLook };
}

test('daemon.news: "follow this blog and the news on it" needs no yes, tells one story of three sites once, and is silent otherwise', async (t) => {
  const { d, shows, looks, cards, nextLook } = await lab(t, [
    calls('feeds', 'find', { url: BLOG }),
    calls('feeds', 'find', { url: FEEDS[1] ?? '' }),
    calls('feeds', 'find', { url: FEEDS[2] ?? '' }),
    calls('schedule', 'create', { automation: news() }),
    calls('schedule', 'run_now', { slug: 'news-heat-pumps' }),
    says('I follow three sites and tell you at once. When nothing is new I say nothing.'),
  ]);
  const asked = `Follow the news on heat pumps for me: ${BLOG}, ${FEEDS[1]} and ${FEEDS[2]}.`;
  assert.equal(await d.ask(await d.thread(), asked), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.match(d.script.seen.map(textOf)[1] ?? '', /https:\/\/example\.org\/blog\/feed/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), [], 'no yes is asked for');
  const { enabled } = await automationApp(d.phone).one('news-heat-pumps');
  assert.equal(enabled, true);
  await until('the first look', () => looks() === 1);
  await nextLook();
  assert.deepEqual(cards(), [], 'what was there is not told');

  const old: Item = ['An old pump', '/old'];
  shows(0, [['Norvik recalls 40,000 heaters', '/recall'], old]);
  shows(1, [
    ['Norvik recalls 40000 heaters over fires', '/n/77'],
    ['A [quiet](https://evil.example) pump', '/quiet'],
    old,
  ]);
  shows(2, [old]);
  await nextLook();
  await until('it is told', () => cards().length === 1);
  const [told = ''] = cards();
  assert.equal(
    told,
    [
      '**New on heat pumps**\n',
      '- [Norvik recalls 40,000 heaters](https://example.org/recall) · example.org, also [news.example.com](https://news.example.com/n/77)',
      '- [A \\[quiet\\]\\(https://evil.example\\) pump](https://news.example.com/quiet) · news.example.com',
    ].join('\n'),
  );
  // The third site has it later, and nobody has anything else.
  shows(2, [['Norvik recalls 40,000 heaters now', '/late'], old]);
  await nextLook();
  await nextLook();
  assert.equal(cards().length, 1);
  assert.equal(d.script.seen.length, 6, 'no look asks a model');
});

test('daemon.news: an address that nobody gave is not followed', async (t) => {
  const { d } = await lab(t, [
    calls('schedule', 'create', { automation: news({ reads: ['https://b.example.net/feed'] }) }),
    says('I could not set that up.'),
  ]);
  assert.equal(
    await d.ask(await d.thread(), 'Follow the news on heat pumps.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.match(
    d.script.seen.map(textOf).at(-1) ?? '',
    /nobody gave the address https:\/\/b\.example\.net\/feed/,
  );
  const all = await automationApp(d.phone).all();
  assert.ok(!all.some((a) => a.slug === 'news-heat-pumps'));
});
