import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import { rest } from '../support/engine-start.ts';
import { FakePages } from '../support/fake-pages.ts';
import { HOUR, MINUTE, tells } from '../support/scheduler-lab.ts';
import { triggersLab, watches } from '../support/triggers-lab.ts';

type OfEvents = Extract<Trigger, { kind: 'event_source' }>;
const SHOP = 'https://example.com/shop';
const on = (o: Partial<OfEvents> = {}): OfEvents => ({
  ...{
    kind: 'event_source',
    source: { type: 'web', url: SHOP, everyMinutes: 60 },
    extract: { type: 'text' },
  },
  ...{ state: 'changed', cooldown: 0, ...o },
});

async function lab(t: TestContext, o: { isOffline?: () => boolean } = {}) {
  const pages = new FakePages();
  const x = await triggersLab(t, {}, { ...o, wire: (h) => h.provide('fetchPage', pages.fetch) });
  return {
    ...{ x, pages },
    make: (slug: string, trigger: Trigger, more: Partial<Automation> = {}) =>
      x.make(watches(slug, trigger, more), { given: [{ url: SHOP, from: 'owner' }] }),
    /** It says this for an hour. */
    says: async (text: Parameters<FakePages['set']>[1]) => {
      pages.set(SHOP, text);
      await x.pass(HOUR, MINUTE);
    },
    events: (slug: string) =>
      x.scripts.seen.filter((j) => j.input.automation === slug).flatMap((j) => j.input.events),
  };
}

test('event_source.S7: a watch that looks each hour asks a model twice and tells once', async (t) => {
  const { x, pages, make, says } = await lab(t);
  pages.set(SHOP, 'v1');
  await make('version', on(), { prompt: 'Say what is new for the owner.', stopAfterResults: 1 });
  await x.pass(24 * HOUR, HOUR);
  assert.equal(pages.asked.length, 25, 'at once, and then each hour');
  assert.deepEqual([x.all('version').length, x.runs().length], [0, 0], 'nothing has changed');
  await says('v1 with another footer');
  assert.equal(x.runs().length, 1);
  x.b.worker.next.push(tells('Version 2 is out.'));
  await says('v2');
  assert.deepEqual([x.all('version').length, x.runs().length, x.pushes.sent.length], [2, 2, 1]);
  assert.deepEqual(x.told('text'), ['Version 2 is out.']);
  assert.equal(x.stored('version').enabled, false, 'it was for one result');
  const { length } = pages.asked;
  await x.pass(5 * HOUR, HOUR);
  assert.equal(pages.asked.length, length);
});

test('event_source.S7: a page that is not read is no change; three times is one notice, and five hours down are one look', async (t) => {
  const { x, pages, make } = await lab(t);
  pages.set(SHOP, 'v1');
  await make('version', on());
  pages.set(SHOP, { reason: 'refused' });
  await x.pass(2 * HOUR, MINUTE);
  assert.deepEqual([x.notices('automation_failed').length, x.all('version').length], [1, 0]);
  pages.set(SHOP, 'v1');
  await x.pass(6 * HOUR, 5 * MINUTE);
  const { length } = pages.asked;
  x.b.clock.set(5 * HOUR);
  await x.b.crash();
  await rest();
  assert.deepEqual([pages.asked.length - length, x.all('version').length], [1, 0]);
});

test('event_source.cases: changed says which lines are new and which are gone', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  pages.set(SHOP, 'Lamp\nBlue: 3 left\n');
  await make('shop-text', on());
  await says('Lamp\n\n  Blue: 3 left ');
  assert.deepEqual(events('shop-text'), [], 'blank lines are no change');
  await says('Lamp\nBlue: sold out');
  assert.deepEqual(events('shop-text'), [
    {
      ...{ address: SHOP, title: 'Shop', url: SHOP, state: 'changed' },
      ...{ now: 'Blue: sold out', before: 'Blue: 3 left' },
    },
  ]);
  await says('Lamp\nBlue: 3 left');
  await says('Lamp\nBlue: sold out');
  assert.equal(events('shop-text').length, 3, 'the same once more is another change');
  assert.equal(new Set(x.all('shop-text').map((o) => o.key)).size, 3);
  assert.deepEqual(pages.asked[0], { space: 'personal', url: SHOP, maxAgeMs: MINUTE, whole: true });
});

test('event_source.cases: an event keeps only whole characters at the text limit', async (t) => {
  const { make, says, pages, events } = await lab(t);
  pages.set(SHOP, 'first');
  await make('lines', on({ state: 'new_items' }));
  const prefix = 'a'.repeat(3999);
  await says(`${prefix}🌿\n${prefix.slice(1)}🌿!`);
  assert.deepEqual(events('lines')[0]?.['items'], [prefix, `${prefix.slice(1)}🌿`]);
});

test('event_source.cases: crossed fires when it begins to hold, and new entries come once', async (t) => {
  const { make, says, pages, events } = await lab(t);
  const below = [{ field: 'value', op: 'below', value: 100 }] as const;
  pages.set(SHOP, ['€ 120,00']);
  const css = { type: 'css', selector: '.price' } as const;
  await make('price', on({ extract: css, state: 'crossed', filter: [...below] }));
  await make('cheap', on({ extract: css, filter: [...below] }));
  await says(['€ 110,00']);
  assert.deepEqual([events('price'), events('cheap')], [[], []]);
  await says(['€ 95,00']);
  await says(['€ 90,00']);
  assert.deepEqual([events('price').length, events('cheap').length], [1, 2]);
  await says(['€ 105,00']);
  await says(['€ 99,00']);
  assert.deepEqual([events('price').length, events('cheap').length], [2, 3]);
  assert.deepEqual(events('price')[1]?.['items'], ['€ 99,00']);
  assert.equal(pages.asked[0]?.select, '.price');

  const jobs = (...ids: number[]): string =>
    JSON.stringify({ jobs: ids.map((id) => ({ id, title: `Job ${id}` })) });
  pages.set(SHOP, jobs(1, 2));
  await make(
    'jobs',
    on({
      ...{ extract: { type: 'json_pointer', pointer: '/jobs' }, state: 'new_items' },
      filter: [{ field: 'title', op: 'contains', value: 'job' }],
    }),
  );
  await says(jobs(3, 2, 4));
  assert.deepEqual(events('jobs')[0]?.['items'], [
    { id: 3, title: 'Job 3' },
    { id: 4, title: 'Job 4' },
  ]);
  await says(jobs(2, 4));
  await says(jobs(3, 1, 2, 4));
  assert.equal(events('jobs').length, 1, 'what comes back is not new');
});

const feed = on({ extract: { type: 'feed' }, state: 'new_items' });
const rss = (...items: string[]) => `<rss version="2.0"><channel>${items.join('')}</channel></rss>`;

test('event_source.feed: a replay, an edit and a returning entry are quiet across a restart', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  const first = '<item><guid>a</guid><title>First</title></item>';
  const second = '<item><guid>b</guid><title>Tea &amp; coffee</title><link>/b</link></item>';
  pages.set(SHOP, rss(first));
  await make('news', feed);
  await says(rss(first));
  assert.deepEqual(events('news'), []);
  await says(rss(second, first.replace('First', 'Edited'), second));
  assert.deepEqual(events('news'), [
    {
      ...{ address: SHOP, title: 'Shop', url: SHOP, state: 'new_items', count: 1 },
      items: [{ id: 'b', title: 'Tea & coffee', url: 'https://example.com/b' }],
    },
  ]);
  assert.equal(x.all('news')[0]?.labels?.untrusted, true);
  await says(rss());
  await x.b.crash();
  await rest();
  await says(rss(first, second));
  assert.equal(x.all('news').length, 1);
  assert.ok(pages.asked.every((p) => p.url === SHOP && p.whole === true));
});

test('event_source.feed: gaining or losing a GUID across a restart keeps the same entry', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  const link = '<item><link>/one</link></item>';
  const gained = '<item><guid>one</guid><link>/one#updated</link></item>';
  const both = '<item><guid>two</guid><link>/two</link></item>';
  const lost = '<item><link>https://example.com/two</link></item>';
  pages.set(SHOP, rss(link, both));
  await make('news', feed);
  await x.b.crash();
  await rest();
  await says(rss(gained, lost));
  await says(rss('<item><guid>one</guid></item>', both));
  assert.deepEqual(x.all('news'), [], 'a newly learned GUID also counts when the link later disappears');

  const third = '<item><link>/three</link></item>';
  await says(rss(third, '<item><guid>three</guid><link>/three</link></item>'));
  assert.deepEqual(events('news')[0]?.['items'], [{ url: 'https://example.com/three' }]);
  assert.equal(events('news')[0]?.['count'], 1);
  await says(
    rss('<item><guid>a</guid><link>/shared</link></item>', '<item><guid>b</guid><link>/shared</link></item>'),
  );
  assert.equal(events('news')[1]?.['count'], 2, 'two explicit IDs can share a link');
});

test('event_source.feed: a quiet poll during cooldown can teach the watch a GUID', async (t) => {
  const { make, says, pages, events } = await lab(t);
  pages.set(SHOP, rss());
  await make('news', { ...feed, cooldown: 120 });
  await says(rss('<item><link>/one</link></item>'));
  await says(rss('<item><guid>one</guid><link>/one</link></item>'));
  await says(rss('<item><guid>one</guid></item>', '<item><guid>two</guid></item>'));
  assert.deepEqual(events('news')[1]?.['items'], [{ id: 'two' }]);
});

test('event_source.feed: a link delivered at expiry keeps its pending GUID across a restart', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  const link = '<item><link>/shared</link></item>';
  const a = '<item><guid>a</guid><link>/shared</link></item>';
  const b = '<item><guid>b</guid><link>/shared</link></item>';
  pages.set(SHOP, rss());
  await make('news', { ...feed, cooldown: 120 });
  await says(rss('<item><guid>first</guid></item>'));
  await says(rss(a));
  await x.b.crash();
  await rest();
  await says(rss(link));
  assert.deepEqual(events('news')[1]?.['items'], [{ url: 'https://example.com/shared' }]);
  const digest = (name: string) => sha256Hex(name).slice(0, 16);
  assert.equal(
    x.all('news')[1]?.key,
    `e:feed:${digest(SHOP)}:${JSON.stringify([digest('url:https://example.com/shared')])}`,
  );
  await says(rss());
  await says(rss(b));
  assert.deepEqual(events('news')[2]?.['items'], [{ id: 'b', url: 'https://example.com/shared' }]);
  await says(rss());
  await says(rss('<item><guid>a</guid></item>', link, b));
  assert.equal(x.all('news').length, 3);
});

test('event_source.feed: a GUID delivered at expiry remembers its link but not an absent pending post', async (t) => {
  const { make, says, pages, events } = await lab(t);
  pages.set(SHOP, rss());
  await make('news', { ...feed, cooldown: 180 });
  await says(rss('<item><guid>first</guid></item>'));
  await says(rss('<item><guid>a</guid><link>/a</link></item>', '<item><guid>b</guid><link>/b</link></item>'));
  await says(rss());
  await says(rss('<item><guid>a</guid></item>'));
  assert.deepEqual(events('news')[1]?.['items'], [{ id: 'a' }]);
  await says(rss());
  await says(rss());
  await says(rss('<item><link>/a</link></item>', '<item><link>/b</link></item>'));
  assert.deepEqual(events('news')[2]?.['items'], [{ url: 'https://example.com/b' }]);
});

test('event_source.feed: pending pairs are bounded and cleared at expiry', async (t) => {
  const { make, says, pages, x } = await lab(t);
  const pending = () =>
    x.b.read(
      (r) =>
        r
          .prepare(`SELECT json_array_length(state, '$.pending') AS n FROM watches WHERE automation = ?`)
          .get(['news'])?.['n'],
    );
  pages.set(SHOP, rss());
  await make('news', { ...feed, cooldown: 240 });
  await says(rss('<item><guid>first</guid></item>'));
  for (let start = 0; start < 1500; start += 500) {
    await says(
      rss(
        ...Array.from(
          { length: 500 },
          (_, i) => `<item><guid>${start + i}</guid><link>/${start + i}</link></item>`,
        ),
      ),
    );
  }
  assert.equal(pending(), 1000);
  await says(rss());
  assert.equal(pending(), null);
  assert.equal(x.all('news').length, 1);
});

test('event_source.feed: a later copy on the page can identify an earlier link or GUID', async (t) => {
  const { make, says, pages, events } = await lab(t);
  const link = '<item><link>/a</link></item>';
  const both = '<item><guid>a</guid><link>/a</link></item>';
  const other = '<item><guid>other</guid><link>/a</link></item>';
  pages.set(SHOP, rss());
  await make('news', feed);
  await says(rss('<item><guid>a</guid></item>', '<item><link>/b</link></item>'));
  await says(rss(link, '<item><guid>b</guid></item>', both, '<item><guid>b</guid><link>/b</link></item>'));
  assert.equal(events('news').length, 1);
  await says(rss(other, both, link));
  assert.deepEqual(events('news')[1]?.['items'], [{ id: 'other', url: 'https://example.com/a' }]);
});

test('event_source.feed: the first matching copy wins even when an incomplete copy comes first', async (t) => {
  const { make, says, pages, events } = await lab(t);
  pages.set(SHOP, rss());
  await make('news', { ...feed, filter: [{ field: 'title', op: 'contains', value: 'Shop' }] });
  const match = '<item><guid>b</guid><title>Shop opens</title></item>';
  await says(
    rss(
      '<item><guid>b</guid></item>',
      '<item><guid>b</guid><link>/b</link></item>',
      '<item><guid>c</guid></item>',
      match,
      '<item><guid>b</guid><title>Shop closes</title></item>',
    ),
  );
  assert.deepEqual(events('news')[0]?.['items'], [{ id: 'b', title: 'Shop opens' }]);
  await says(
    rss(
      match,
      '<item><link>/b</link><title>Shop</title></item>',
      '<item><guid>c</guid><title>Shop</title></item>',
    ),
  );
  assert.equal(events('news').length, 1, 'a later edit to a filtered-out entry stays quiet');
});

test('event_source.feed: cooldown learns a GUID beside a pending entry without counting its duplicates', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  const pending = '<item><guid>b</guid></item>';
  pages.set(SHOP, rss());
  await make('news', { ...feed, cooldown: 120 });
  await says(rss('<item><link>/a</link></item>'));
  const original = x.all('news')[0]?.key;
  await says(
    rss(
      pending,
      '<item><guid>a</guid><link>/a</link></item>',
      '<item><guid>b</guid><link>/b</link></item>',
      pending,
    ),
  );
  assert.equal(x.all('news').length, 1);
  await x.b.crash();
  await rest();
  await says(rss('<item><guid>a</guid></item>', pending));
  assert.deepEqual(events('news')[1]?.['items'], [{ id: 'b' }]);
  const digest = (name: string) => sha256Hex(name).slice(0, 16);
  assert.deepEqual(
    x.all('news').map((o) => o.key),
    [original, `e:feed:${digest(SHOP)}:${JSON.stringify([digest('id:b')])}`],
  );
});

test('event_source.feed: learned GUIDs and links survive turnover without changing the original key', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  pages.set(SHOP, rss());
  await make('news', feed);
  await says(rss('<item><link>/a</link></item>', '<item><guid>b</guid></item>'));
  const original = x.all('news')[0]?.key;
  await says(rss('<item><guid>a</guid><link>/a</link></item>', '<item><guid>b</guid><link>/b</link></item>'));
  for (let start = 0; start < 2000; start += 500) {
    await says(rss(...Array.from({ length: 500 }, (_, i) => `<item><guid>${start + i}</guid></item>`)));
  }
  await x.b.crash();
  await rest();
  await says(
    rss('<item><guid>a</guid></item>', '<item><link>/b</link></item>', '<item><guid>c</guid></item>'),
  );
  assert.equal(x.all('news')[0]?.key, original);
  assert.equal(events('news').length, 6);
  assert.deepEqual(events('news')[5]?.['items'], [{ id: 'c' }]);
  await says(rss('<item><guid>other</guid><link>/a</link></item>'));
  assert.deepEqual(events('news')[6]?.['items'], [{ id: 'other', url: 'https://example.com/a' }]);
});

test('event_source.feed: a changing permalink cannot grow the alias list without bound', async (t) => {
  const { make, says, pages, x } = await lab(t);
  pages.set(SHOP, rss());
  await make('news', feed);
  await says(rss('<item><guid>a</guid></item>'));
  for (let start = 0; start < 2500; start += 500) {
    await says(
      rss(...Array.from({ length: 500 }, (_, i) => `<item><guid>a</guid><link>/${start + i}</link></item>`)),
    );
  }
  const sizes = x.b.read((r) =>
    r
      .prepare(
        `SELECT json_array_length(state, '$.known') AS known, json_array_length(state, '$.aliases') AS aliases
       FROM watches WHERE automation = ?`,
      )
      .get(['news']),
  );
  assert.equal(sizes?.['known'], 2000);
  assert.equal(sizes?.['aliases'], 2000);
  assert.equal(x.all('news').length, 1);
});

test('event_source.feed: delivered entries stay quiet beyond the watch window and a restart', async (t) => {
  const { make, says, pages, events, x } = await lab(t);
  const first = '<item><guid>a</guid><link>/a</link></item>';
  pages.set(SHOP, rss());
  await make('news', feed);
  await says(rss(first, '<item><link>/b</link></item>'));
  for (let start = 0; start < 2000; start += 500) {
    await says(rss(...Array.from({ length: 500 }, (_, i) => `<item><guid>${start + i}</guid></item>`)));
  }
  assert.deepEqual(
    events('news').map((e) => e['count']),
    [2, 500, 500, 500, 500],
  );
  await x.b.crash();
  await rest();
  await says(rss('<item><link>/a</link></item>', '<item><guid>b</guid><link>/b</link></item>'));
  assert.equal(x.all('news').length, 5);
  await says(rss(first, '<item><guid>0</guid></item>', '<item><guid>new</guid></item>'));
  assert.deepEqual(events('news')[5]?.['items'], [{ id: 'new' }]);
  assert.equal(events('news')[5]?.['count'], 1);
  await says(rss(...Array.from({ length: 30 }, (_, i) => `<item><guid>later-${i}</guid></item>`)));
  await says(rss('<item><guid>25</guid></item>'));
  assert.equal(x.all('news').length, 7, 'the count also covered entries beyond the twenty shown');
});

test('event_source.feed: a broken response neither fires nor moves past a new entry', async (t) => {
  const { make, says, pages, events } = await lab(t);
  const old = '<entry><id>old</id></entry>';
  const next = '<entry><id>new</id><title><![CDATA[Next]]></title></entry>';
  pages.set(SHOP, `<feed>${old}</feed>`);
  await make('news', feed);
  await says(`<feed>${next}`);
  assert.deepEqual(events('news'), []);
  await says(`<feed>${old}${next}</feed>`);
  assert.deepEqual(events('news')[0]?.['items'], [{ id: 'new', title: 'Next' }]);
});

test('event_source.feed: JSON Feed filters entries and remembers those known by link alone', async (t) => {
  const { make, says, pages, events } = await lab(t);
  const json = (...items: Record<string, string>[]) =>
    JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', items });
  pages.set(SHOP, json());
  await make('offers', {
    ...feed,
    filter: [{ field: 'title', op: 'contains', value: 'Shop' }],
  });
  await says(json({ id: 'no-title' }, { url: '/one#here', title: 'Shop opens', content_html: 'ignored' }));
  await says(json({ url: 'https://example.com/one', title: 'Shop closes' }));
  assert.equal(events('offers').length, 1);
  assert.deepEqual(events('offers')[0]?.['items'], [{ url: 'https://example.com/one', title: 'Shop opens' }]);
});

test('event_source.feed: only a web watch of a given address can ask for entries', async (t) => {
  const { x, pages } = await lab(t);
  assert.throws(() => x.propose(watches('unknown', feed)), /nobody gave the address/);
  const wrong = [
    on({ ...feed, state: 'changed' }),
    on({ ...feed, source: { type: 'registered', name: 'other', params: {} } }),
    on({ ...feed, source: { type: 'file', path: { folderId: 'own', relPath: 'feed' }, everyMinutes: 60 } }),
  ];
  for (const trigger of wrong) assert.throws(() => x.propose(watches('wrong', trigger)), /new_items/);
  assert.deepEqual(pages.asked, []);
});

test('event_source.cooldown: quiet for its time, and then what is there then is told once', async (t) => {
  const { x, make, says, pages, events } = await lab(t);
  pages.set(SHOP, 'one');
  const source = { type: 'web', url: SHOP, everyMinutes: 60 } as const;
  await make('calm', on({ source, cooldown: 150 }));
  await says('two');
  assert.equal(events('calm').length, 1);
  await says('three');
  await says('four');
  assert.equal(events('calm').length, 1);
  await x.pass(29 * MINUTE, MINUTE);
  assert.equal(events('calm').length, 1);
  await x.pass(2 * MINUTE, MINUTE);
  assert.deepEqual(
    [events('calm').length, events('calm')[1]?.['now'], events('calm')[1]?.['before']],
    [2, 'four', 'two'],
  );
  await says('five');
  await says('four');
  await x.pass(3 * HOUR, MINUTE);
  assert.equal(events('calm').length, 2, 'it is again as it was told');
});

test('event_source.refused: what cannot be watched is said when it is made, and a place that is gone is no change', async (t) => {
  const { x, make, says, pages, events } = await lab(t);
  for (const [trigger, what] of [
    [on({ state: 'crossed' }), /which line is crossed/],
    [on({ extract: { type: 'json_pointer', pointer: 'jobs' } }), /begins with \//],
    [
      on({ source: { type: 'web', url: 'https://sam:pw@example.com/', everyMinutes: 60 } }),
      /a name or a password/,
    ],
    [on({ source: { type: 'web', url: 'file:///etc/hosts', everyMinutes: 60 } }), /only pages of the web/],
    [
      on({ source: { type: 'web', url: 'https://example.org/', everyMinutes: 60 } }),
      /nobody gave the address/,
    ],
  ] as const)
    assert.throws(() => x.propose(watches('bad', trigger)), what);

  pages.set(SHOP, ['3 left']);
  await make('place', on({ extract: { type: 'css', selector: '.stock' } }));
  await make(
    'low',
    on({
      extract: { type: 'css', selector: '.stock' },
      state: 'crossed',
      filter: [{ field: 'value', op: 'below', value: 2 }],
    }),
  );
  await says([]);
  await says(['3 left']);
  assert.deepEqual([events('place'), events('low')], [[], []]);
  await says(['sold out']);
  assert.deepEqual(
    [events('place').length, events('low').length],
    [1, 0],
    'a price that is not there is not low',
  );
});

test('event_source.offline: without a network nothing has failed, and it is asked soon after', async (t) => {
  let isOffline = false;
  const { x, make, pages, events } = await lab(t, { isOffline: () => isOffline });
  pages.set(SHOP, 'one');
  await make('page', on());
  isOffline = true;
  pages.set(SHOP, { reason: 'refused' });
  await x.pass(24 * HOUR, 5 * MINUTE);
  assert.deepEqual([x.notices('automation_failed'), x.stored('page').holds], [[], []]);
  isOffline = false;
  pages.set(SHOP, 'two');
  await x.pass(5 * MINUTE);
  assert.equal(events('page').length, 1);
});

test('event_source.group: a page or a time, whichever comes first', async (t) => {
  const { x, make, pages, says } = await lab(t);
  pages.set(SHOP, 'one');
  await make('either', { kind: 'group', any: [on(), { kind: 'cron', expr: '0 18 * * *', tz: 'owner' }] });
  await says('two');
  assert.deepEqual(
    x.all('either').map((o) => o.key.slice(0, 5)),
    ['m0:e:'],
  );
  await x.pass(9 * HOUR, HOUR);
  assert.deepEqual(
    x.all('either').map((o) => o.key.slice(0, 3)),
    ['m0:', 'm1:'],
  );
});
