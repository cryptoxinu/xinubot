import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Block, JsonObject, KeptView, SystemPage, SystemPagePlace, View, ViewAnswer } from '@xinu/proto';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { beginNow } from '../support/triggers-now.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { logOf, privateThread, reads, refused, system, systemDay, tries } from './day.ts';
import {
  FIVE,
  MARKET,
  type Sample,
  byHand,
  fiveShares,
  marketOf,
  pickerPage,
  pricesOf,
  runLog,
} from './samples.ts';

type Day = Awaited<ReturnType<typeof systemDay>>;
const blockOf = <T extends Block['type']>(view: View, id: string, type: T): Extract<Block, { type: T }> => {
  const found = view.blocks.find((b) => b.id === id);
  assert.equal(found?.type, type, `${id}: ${JSON.stringify(view.blocks.map((b) => b.id))}`);
  return found as Extract<Block, { type: T }>;
};
const hasBlock = (view: View, id: string): boolean => view.blocks.some((b) => b.id === id);
const textOf = (view: View, id: string): string => {
  const b = view.blocks.find((x) => x.id === id);
  return b?.type === 'text' ? b.text : '';
};
const runsOf = (view: View): [string, unknown][] =>
  blockOf(view, 'runs', 'list').rows.map((r) => [r.id ?? '', r.end]);

const kmOf = (view: View): unknown[] => runsOf(view).map(([, km]) => km);

/** What an app does with the pages of a system. */
function appOf({ d, one, runs }: Day, slug: string) {
  const app = {
    places: async (): Promise<SystemPagePlace[]> => (await one(slug)).system.pages ?? [],
    place: async (name: string): Promise<SystemPagePlace> =>
      (await app.places()).find((p) => p.name === name) ?? assert.fail(`no page ${name}`),
    async view(name: string): Promise<View> {
      const { viewId } = await app.place(name);
      return ((await d.phone.call('GET', `/views/${viewId ?? ''}`)) as unknown as ViewAnswer).view;
    },
    page: async (name: string): Promise<SystemPage> =>
      (await d.phone.call('GET', `/systems/primary/${slug}/pages/${name}`)) as unknown as SystemPage,
    kept: async (): Promise<KeptView[]> =>
      (await d.phone.call('GET', '/views'))['views'] as unknown as KeptView[],
    /** A tap in the view, as the app sends it: with the version whose form it is. */
    async tap(name: string, values: JsonObject, more: JsonObject = {}): Promise<JsonObject> {
      const view = await app.view(name);
      const action = view.actions?.[0]?.id ?? 'add';
      return await d.phone.change('POST', `/views/${view.id}/act`, {
        ...{ rev: view.rev, action, values, digest: (await one(slug)).system.digest, ...more },
      });
    },
    /** Until the page is the one of the version in force and no step is at work. */
    async drawn(name: string): Promise<void> {
      const newest = `SELECT 1 FROM system_pages p JOIN systems s USING (bot, slug)
        WHERE s.slug = ? AND p.digest = s.digest AND p.page = ? AND p.occurrence_id IS NOT NULL`;
      await until('the page is drawn', () => d.rows(newest, slug, name).length > 0, 60_000).catch(
        (e: unknown) => {
          throw new Error(`${JSON.stringify(runs().slice(-3))}${logOf(d)}`, { cause: e });
        },
      );
    },
  };
  return app;
}

/** A daemon where the owner has tapped Keep under what this sample showed. */
async function keptDay(
  t: TestContext,
  s: Sample,
  turns: Turn[] = [],
  o: Parameters<typeof systemDay>[2] = {},
) {
  const y = await systemDay(t, [tries(s), says('Tap Keep.'), ...turns], o);
  const thread = await y.d.thread();
  assert.equal(await y.d.ask(thread, 'Build it for me.'), 'succeeded', logOf(y.d));
  const [keep] = y.notices('system_keep');
  assert.ok(keep, y.back());
  await y.d.phone.answer(keep.id, { action: 'other' });
  const { slug } = s.manifest;
  assert.ok(typeof slug === 'string');
  return { ...y, thread, app: appOf(y, slug) };
}

test('journey.OJ24: a running log with its form and its chart, a new field, thrown away and brought back', async (t) => {
  const propose = system('propose', { slug: 'running-log' });
  const y = await systemDay(t, [
    ...[tries(runLog()), propose, says('Your running log stands beside me.')],
    ...[tries(runLog({ withNote: true })), propose, says('It asks how it felt from now on.')],
  ]);
  const { d } = y;
  const app = appOf(y, 'running-log');
  const thread = await d.thread();
  assert.equal(
    await d.ask(thread, 'Make me a log of my runs, with a chart of the weeks.'),
    'succeeded',
    logOf(d),
  );
  assert.match(y.back(), /status\W+on\W/, y.back());
  assert.deepEqual(y.notices('system_keep')[0]?.state, 'superseded');

  // Both pages stand beside the bot without a tap, and the first one is empty and has its form.
  assert.deepEqual((await app.kept()).map((v) => v.title).toSorted(), ['Runs', 'Weeks']);
  const first = await app.view('log');
  assert.deepEqual([runsOf(first), textOf(first, 'sys_top')], [[], '']);
  assert.match(textOf(first, 'sys_foot'), /^Drawn \d+ \w+, \d+:\d\d\.$/);
  assert.equal(textOf(await app.view('weeks'), 'none'), 'No runs yet.');

  const op = { clientOpId: 'the-same-tap-in-the-log' };
  assert.equal((await app.tap('log', { km: 7 }, op))['fired'], 'created');
  await app.tap('log', { km: 7 }, op);
  await y.kept(1);
  assert.deepEqual(runsOf(await app.view('log')), [['r1', 7]], 'one entry, though it came twice');
  // Two taps one after the other are two entries, also while the first is at work.
  await app.tap('log', { km: 4 });
  await app.tap('log', { km: 6 });
  await y.kept(3);
  const three = await app.view('log');
  assert.deepEqual(kmOf(three), [6, 4, 7], 'in the order of the taps, the newest first');
  const { value } = blockOf(three, 'total', 'stat');
  assert.equal(typeof value === 'object' ? value.result : value, 17, 'code adds up what the rows hold');
  // The route of the contract is the same tap.
  const { digest } = await app.page('log');
  const sent = await d.phone.change('POST', '/systems/primary/running-log/pages/log/submit', {
    ...{ form: 'add', step: 'log', digest, values: { km: 3 } },
  });
  assert.equal(sent['fired'], 'created');
  await y.kept(4);

  const requests = d.script.seen.length;
  await y.noon();
  await y.morning(1);
  assert.match(y.cards().at(-1) ?? '', /So far 20 km in 1 weeks/);
  const chart = blockOf(await app.view('weeks'), 'weeks', 'chart');
  assert.deepEqual([chart.kind, chart.series[0]?.values], ['bars', [20]]);
  assert.equal(d.script.seen.length, requests, 'no page asks a model');

  // A later version draws its pages from what is there, and a form that waited since the old one does nothing.
  assert.equal(await d.ask(thread, 'Ask me also how it felt.'), 'succeeded', logOf(d));
  assert.match(y.back(), /version\W+2\W/, y.back());
  await app.drawn('log');
  await y.kept(5);
  const later = await app.view('log');
  assert.ok(hasBlock(later, 'note'));
  assert.equal(later.id, first.id, 'it is the same screen');
  assert.equal(runsOf(later).length, 4, 'each entry is still there');
  const old = await refused(app.tap('log', { km: 9 }, { digest, rev: three.rev }));
  assert.match(old, /changed_since/);
  assert.match(
    await refused(
      d.phone.change('POST', '/systems/primary/running-log/pages/log/submit', {
        ...{ form: 'add', digest, values: { km: 9 } },
      }),
    ),
    /changed_since/,
  );
  await app.tap('log', { km: 9, note: 'https://example.net is <b>good</b>' });
  await y.kept(6);
  const [newest] = blockOf(await app.view('log'), 'runs', 'list').rows;
  assert.deepEqual(
    [newest?.end, newest?.detail],
    [9, 'https://example.net is ‹b›good‹/b›'],
    'all of it, as a text',
  );

  // Thrown away: its screens go with it, and Undo brings every entry back.
  await y.state('running-log', 'remove');
  assert.deepEqual(await app.kept(), []);
  assert.equal((await y.state('running-log', 'restore')).state, 'on');
  assert.equal((await app.kept()).length, 2);
  assert.deepEqual(kmOf(await app.view('log')), [9, 3, 6, 4, 7]);
  assert.equal(y.asked(), 0, 'nobody signs for any of it');
  d.script.check();
});

test('page.health: a page says above its first block what is wrong, and offers no form that nothing reads', async (t) => {
  const y = await keptDay(t, runLog());
  const { app, d } = y;
  await app.tap('log', { km: 5 });
  await y.kept(1);
  await y.state('running-log', 'pause');
  const paused = await app.view('log');
  assert.equal(paused.blocks[0]?.id, 'sys_top');
  assert.equal(textOf(paused, 'sys_top'), 'It is paused.');
  assert.deepEqual(
    [hasBlock(paused, 'send'), hasBlock(paused, 'km'), paused.actions ?? []],
    [false, false, []],
  );
  assert.equal(runsOf(paused).length, 1);
  const { digest } = await app.page('log');
  const submit = '/systems/primary/running-log/pages/log/submit';
  assert.match(
    await refused(d.phone.change('POST', submit, { form: 'add', digest, values: { km: 5 } })),
    /it is paused|not_now/,
  );
  await y.state('running-log', 'resume');
  assert.ok(hasBlock(await app.view('log'), 'send'));
  assert.match(await refused(d.phone.change('POST', submit, { form: 'none', digest })), /not_found/);
  assert.match(
    await refused(d.phone.change('POST', submit, { form: 'add', step: 'week', digest })),
    /another step/,
  );
  assert.match(await refused(d.phone.call('GET', '/systems/primary/running-log/pages/none')), /not_found/);
  assert.equal(y.runs().length, 1, 'none of these has started anything');
});

/** It counts, and its page is of another kind for each entry: the good ones and those that no page can be. */
const PAGES: JsonObject = { pages: [{ name: 'log', title: 'Log', step: 'count' }] };
const FORM: JsonObject = { trigger: { kind: 'form', page: 'log', form: 'add' } };
const PICTURE = `import { crc32, deflateSync } from 'node:zlib';
const kind = input.form?.values.kind ?? '';
const n = (input.state?.n ?? 0) + 1;
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};
const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
const words = kind === 'address' ? [chunk('tEXt', Buffer.from('Comment\\0see https://example.net/x'))] : [];
writeFileSync('out/map.png', Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), ...words,
  chunk('IDAT', deflateSync(Buffer.from([0, 9, 9, 9, n, n, n]))), chunk('IEND', Buffer.alloc(0)),
]));
`;
const DRAWS = `${PICTURE}const view = {
  title: 'Log',
  blocks: [
    { type: 'text', id: 'said', text: kind === 'html' ? '<img src="https://example.net/a.png">' : 'Entry ' + n },
    { type: 'media', id: 'map', kind: 'one', pictures: [{ blob: 'map.png', alt: 'A map' }] },
    { type: 'section', id: 'new', blocks: ['kind', 'send'] },
    { type: 'field', id: 'kind', label: 'Kind', lines: 'one' },
    { type: 'button', id: 'send', action: 'add' },
  ],
  actions: [{ id: 'add', label: 'Add', does: kind === 'ask' ? { ask: 'What now?' } : { step: 'count' } }],
};
if (kind === 'broken') view.blocks[0] = { type: 'web', id: 'said', url: 'https://example.net' };
writeFileSync('out/pages/log.json', JSON.stringify(view));
gives({ result: 'nothing', state: { n } });`;

test('page.schema, page.no_outside: what is no page of the kit is refused as a whole, and the good one stays', async (t) => {
  const y = await keptDay(t, byHand(DRAWS, PAGES, FORM));
  const { app, d } = y;
  await app.tap('log', { kind: '' });
  await y.kept(1);
  const good = await app.view('log');
  assert.equal(textOf(good, 'said'), 'Entry 1', 'the trial has kept nothing');
  const blob = blockOf(good, 'map', 'media').pictures[0]?.blob ?? '';
  assert.match(blob, /^[0-9a-f]{64}$/, 'the picture of the step is one of the store');
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob).length, 1);

  const wrong = { address: 'bad_picture', ask: 'bad_page', broken: 'bad_page' };
  for (const [kind, reason] of Object.entries(wrong)) {
    const n = y.runs().length;
    await app.tap('log', { kind });
    await y.kept(n + 1);
    assert.deepEqual([y.runs().at(-1)?.['result'], y.runs().at(-1)?.['reason']], ['failed', reason], kind);
    const now = await app.view('log');
    assert.equal(textOf(now, 'said'), 'Entry 1', kind);
    assert.match(textOf(now, 'sys_top'), /Your last entry was not taken/, kind);
  }
  assert.match(textOf(await app.view('log'), 'sys_top'), /^Failed 3 times or more in a row: count\./);

  await app.tap('log', { kind: 'html' });
  await y.kept(5);
  const html = await app.view('log');
  assert.equal(
    textOf(html, 'said'),
    '‹img src="https://example.net/a.png"›',
    'a tag is a text like any, and none that loads',
  );
  assert.equal(textOf(html, 'sys_top'), '');
});

test('page.trial: a draft shows its page before anybody keeps it, and none without the page that it names', async (t) => {
  const without = byHand("gives({ result: 'nothing' });", PAGES, FORM);
  const s = runLog();
  const withForm = tries(s, { step: 'log', form: { values: { km: 12 } } });
  const y = await systemDay(t, [tries(without), ...[tries(s), withForm, says('Here it is.')]]);
  const { d } = y;
  assert.equal(await d.ask(await d.thread(), 'Show me how a log would look.'), 'succeeded', logOf(d));
  const back = d.script.seen.map((x) => x.blocks.at(-1)?.body ?? '');
  assert.match(back[1] ?? '', /wrote no out\/pages\/log\.json/);
  assert.match(back[2] ?? '', /pages/);
  assert.match(back[3] ?? '', /tried, and not kept/);
  const views = d.rows('SELECT id FROM views ORDER BY id');
  assert.equal(views.length, 2, 'the two pages, in the talk');
  const all = await Promise.all(
    views.map(async (v) => {
      const answer = (await d.phone.call('GET', `/views/${String(v['id'])}`)) as unknown as ViewAnswer;
      return answer.view;
    }),
  );
  const log = all.find((v) => v.title === 'Runs') ?? assert.fail();
  assert.match(textOf(log, 'sys_top'), /^A draft\./);
  assert.ok(!hasBlock(log, 'send'), 'nothing would read what is typed there');
  assert.deepEqual(d.rows('SELECT 1 FROM systems'), []);

  await d.phone.answer(y.notices('system_keep')[0]?.id ?? '', { action: 'other' });
  const kept = await appOf(y, 'running-log').view('log');
  assert.equal(kept.id, log.id, 'the card in the talk is the page from then on');
  assert.ok(hasBlock(kept, 'send'));
  d.script.check();
});

test('page.private: a log that a private talk has changed is drawn in that talk alone', async (t) => {
  const propose = system('propose', { slug: 'running-log' });
  const { d, app, ...y } = await keptDay(t, runLog(), [
    ...[tries(runLog({ withNote: true })), propose, says('It asks how it felt from now on.')],
  ]);
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  await app.tap('log', { km: 7 });
  await y.kept(1);
  const was = await app.view('log');
  const asOther = async (): Promise<View> =>
    ((await other.call('GET', `/views/${was.id}`)) as unknown as ViewAnswer).view;
  assert.deepEqual(runsOf(await asOther()), [['r1', 7]]);

  const mine = await privateThread(d);
  assert.equal(await d.ask(mine, 'Ask me how it felt, too.'), 'succeeded', logOf(d));
  await app.drawn('log');
  const now = await app.view('log');
  assert.notEqual(now.id, was.id, 'it stands in the private talk');
  assert.ok(hasBlock(now, 'send'));
  await app.tap('log', { km: 9 });
  await y.kept(2);
  assert.ok(runsOf(await app.view('log')).some(([, km]) => km === 9));

  // What was shown to both stays as it was, and nothing new comes into it.
  const theirs = await asOther();
  assert.match(textOf(theirs, 'sys_top'), /not there any more/);
  assert.ok(!hasBlock(theirs, 'send'));
  assert.deepEqual(runsOf(theirs), [['r1', 7]]);
  const places = (await other.call('GET', '/views'))['views'] as unknown as KeptView[];
  assert.deepEqual(places, [], 'and it has its place beside the bot no more');
  const at = '/systems/primary/running-log/pages/log';
  assert.match(await refused(other.call('GET', at)), /not_found/);
  const act = { rev: theirs.rev, action: 'add', values: { km: 1 } };
  assert.match(
    await refused(other.change('POST', `/views/${was.id}/act`, act)),
    /not_found|invalid_argument/,
  );
  assert.equal(y.runs().length, 2);
  d.script.check();
});

test('page.paper: the page of a book has the two lines and the note of code, and no forecast', async (t) => {
  const wild = pickerPage();
  const promise = {
    ...wild,
    files: {
      ...wild.files,
      'src/pick.mjs': (wild.files['src/pick.mjs'] ?? '').replace('Cheaper today', 'Will rise most'),
    },
  };
  const y = await systemDay(
    t,
    [
      ...[reads(MARKET), tries(promise), tries(pickerPage()), system('propose', { slug: 'stock-picker' })],
      says('It picks on paper.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.com/market.json', () => {
          const at = now() - 60_000;
          const body = marketOf(new Date(at).toISOString().slice(0, 10), at, {
            AAA: 100,
            BBB: 150,
            SPY: 500,
          });
          return { type: 'application/json', body };
        }),
    },
  );
  const { d } = y;
  assert.equal(await d.ask(await d.thread(), `Be my stock picker, from ${MARKET}`), 'succeeded', logOf(d));
  const back = d.script.seen.map((x) => x.blocks.at(-1)?.body ?? '');
  assert.match(back[2] ?? '', /Will rise/);
  await y.noon();
  await y.morning(2);
  const view = await appOf(y, 'stock-picker').view('book');
  assert.deepEqual(
    view.fixed?.map((f) => f.kind),
    ['paper', 'untrusted'],
  );
  assert.match(
    textOf(view, 'sys_foot'),
    /^On paper: .* The same money in SPY: .*\nDrawn .*, from example\.com\.$/s,
  );
  assert.equal(blockOf(view, 'pick', 'stat').value, 'AAA');
  assert.equal(y.asked(), 0);
  d.script.check();
});

test('journey.OJ40: five shares on paper from one message, and the next morning the page is fresh with no model', async (t) => {
  let day = 0;
  const y = await systemDay(
    t,
    [reads(MARKET), tries(fiveShares()), says('Five shares in equal parts, on paper. Tap Keep.')],
    {
      sites: (web, now) =>
        web.set('example.com/market.json', () => {
          const at = now() - 60_000;
          const prices = Object.fromEntries(FIVE.map((x, i) => [x, 100 + 10 * i + day]));
          const body = marketOf(new Date(at).toISOString().slice(0, 10), at, { ...prices, SPY: 500 });
          return { type: 'application/json', body };
        }),
    },
  );
  const { d } = y;
  const wish = `Five shares for ten years, on paper. The prices are at ${MARKET}`;
  assert.equal(await d.ask(await d.thread(), wish), 'succeeded', logOf(d));
  const [keep] = y.notices('system_keep');
  assert.ok(keep, 'offered in the same run');
  await d.phone.answer(keep.id, { action: 'other' });
  const requests = d.script.seen.length;
  const app = appOf(y, 'five-shares');
  const pageNow = async () => {
    const view = await app.view('five');
    return { view, ends: blockOf(view, 'five', 'list').rows.map((r) => r.end) };
  };
  await y.noon();
  for (day = 1; day <= 2; day++) {
    await y.morning(1);
    const { view, ends } = await pageNow();
    assert.deepEqual(
      ends,
      FIVE.map((_, i) => 100 + 10 * i + day),
      'the prices of this morning',
    );
    assert.equal(view.blocks[0]?.id, 'why', 'it leads with why it is these');
    assert.ok(Math.abs((view.asOf ?? 0) - d.host.clock.now()) < 36 * 3_600_000, 'and says as of when');
    assert.deepEqual(
      view.fixed?.map((f) => f.kind),
      ['paper', 'untrusted'],
    );
  }
  const { book } = (await y.one('five-shares')).system;
  assert.deepEqual(book?.held.map((h) => h.instrument).sort(), FIVE);
  assert.equal(y.asked(), 0, 'nothing to sign');
  assert.equal(d.script.seen.length, requests, 'no morning asks a model');
  d.script.check();
});

test('page.form: killed before or after its end is written, an entry stands once in its page', async (t) => {
  for (const point of ['before_occ_answer', 'after_occ_answer'])
    await t.test(point, async (t) => {
      const y = await keptDay(t, runLog());
      const { d, app } = y;
      const { digest } = await app.page('log');
      d.phone.drop();
      const child = join(import.meta.dirname, 'child.ts');
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` }, child);
      let end: unknown = null;
      void first.ended.then((e) => (end = e));
      await beginNow(d.phone);
      const sent = { form: 'add', digest, values: { km: 8 } };
      await refused(d.phone.change('POST', '/systems/primary/running-log/pages/log/submit', sent));
      await until('the first one is killed', () => end !== null, 90_000).catch((e: unknown) => {
        throw new Error(first.lines().slice(-20).join('\n'), { cause: e });
      });
      assert.deepEqual(end, { code: null, signal: 'SIGKILL' });
      const second = await d.asProcess({}, child);
      await beginNow(d.phone);
      const late = performance.now() + 90_000;
      while (runsOf((await app.page('log')).view ?? assert.fail()).length === 0) {
        if (performance.now() > late) assert.fail(second.lines().slice(-30).join('\n'));
        await d.phone.sync();
      }
      second.child.kill('SIGTERM');
      assert.equal((await second.ended).code, 0);
      const [page] = d.rows("SELECT view FROM system_pages WHERE page = 'log'");
      assert.deepEqual(kmOf(JSON.parse(String(page?.['view'])) as View), [8]);
      assert.equal(y.runs().length, 1);
    });
});

/** A page of a system that reads an address which the owner has never named. */
const OWN = 'https://example.org/prices.json';
const board = (): Sample =>
  byHand(
    `${PICTURE}const { rows } = page('${OWN}');
writeFileSync('out/pages/log.json', JSON.stringify({
  title: 'Prices', blocks: [{ type: 'media', id: 'map', kind: 'one', pictures: [{ blob: 'map.png', alt: 'Prices' }] },
    { type: 'list', id: 'rows', rows: rows.map((r) => ({ id: r.name, title: r.name, end: r.price })) }],
}));
gives({ result: 'nothing', rows: rows.map((r) => ({ key: r.name, values: { price: r.price } })) });`,
    { ...PAGES, inputs: [OWN] },
  );

test('page.signed, page.purge: signed for, its page shows where it is from, and all of it goes with the talk', async (t) => {
  const y = await systemDay(
    t,
    [reads(OWN), tries(board()), system('propose', { slug: 'counter' }), says('It stands beside me.')],
    {
      sites: (web) =>
        web.set('example.org/prices.json', {
          type: 'application/json',
          body: pricesOf('2026-12-01', { Rye: 120 }),
        }),
    },
  );
  const { d } = y;
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Find me prices and show them on a page.'), 'needs_owner', y.back());
  assert.deepEqual([y.asked(), d.rows('SELECT 1 FROM views WHERE kept_at IS NOT NULL').length], [1, 0]);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  const app = appOf(y, 'counter');
  await y.start('counter', 'count');
  await y.kept(1);
  const view = await app.view('log');
  assert.match(textOf(view, 'sys_foot'), /, from example\.org\.$/);
  assert.deepEqual(
    blockOf(view, 'rows', 'list').rows.map((r) => r.end),
    [120],
  );
  const blob = blockOf(view, 'map', 'media').pictures[0]?.blob ?? '';
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob).length, 1);

  const purger = d.host.port('purger');
  const all = await purger.gather([
    `title:${thread}`,
    ...d.rows('SELECT id FROM messages').map((m) => String(m['id'])),
  ]);
  assert.ok(all !== null);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await until('it has ended', () => y.stored('counter') === undefined, 60_000);
  for (const table of ['system_pages', 'system_runs', 'view_revs'])
    assert.deepEqual(d.rows(`SELECT 1 FROM ${table}`), [], table);
  assert.deepEqual(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob), [], 'nor does its picture stay');
  assert.deepEqual(d.rows("SELECT id FROM views WHERE instr(body, 'Rye') > 0"), []);
  d.script.check();
});
