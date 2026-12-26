import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { MAX_RESULT_CHARS } from '../../src/tools/cut.ts';
import { type FakeHit, hit, post } from '../support/fake-search.ts';
import type { Answer } from '../support/fixture-web.ts';
import type { Whose } from '../../src/redact/withheld.ts';
import { until } from '../support/model-lab.ts';
import { said, words } from '../support/core-tools.ts';
import { type WebLab, webLab } from '../support/web-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const why = (a: JsonObject, provider: string): unknown =>
  (a['tries'] as JsonObject[]).find((t) => t['provider'] === provider)?.['reason'];
const sentTo = (x: WebLab): unknown[] => x.search.asked('tavily').map((a) => a.json['query']);
const spent = (x: WebLab): JsonObject[] =>
  x.p.read((r) =>
    r
      .prepare(
        "SELECT provider, cost_micro AS cost, estimated, units FROM usage WHERE provider <> '' ORDER BY rowid",
      )
      .all()
      .map((u) => ({ ...u, units: JSON.parse(String(u['units'])) as JsonObject })),
  );
const notices = (x: WebLab, code: string): number =>
  x.p.cards('notice').filter((c) => (c.body['code'] as string).startsWith(code)).length;

test('query.cut_and_contact: what is left out depends on what is private here, and the answer says so', async (t) => {
  const x = await webLab(t);
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  const contexts: [string, Partial<Labels> | null][] = [
    ['plain', null],
    ['untrusted', { untrusted: true }],
    ['private', { untrusted: false, private: true, privateSources: ['mail:box'] }],
    ['both', { untrusted: true, private: true, privateSources: ['mail:box'] }],
  ];
  const runs = [];
  for (const [name, labels] of contexts) {
    const w = await x.p.atWork();
    runs.push(w);
    if (labels !== null) x.taint(w, labels);
    const isPrivate = labels?.private === true;
    const before = sentTo(x).length;
    const a = await x.ask(
      w,
      `${name} ask sam@example.com or +1 415 555 0142 order 12345678 by 2026-12-24 room 1234567`,
    );
    const [sent] = sentTo(x).slice(before) as string[];
    for (const kept of ['2026-12-24', '1234567']) assert.ok(sent?.includes(kept), `${name}: ${kept}`);
    for (const gone of ['sam@example.com', '555 0142', '12345678'])
      assert.equal(sent?.includes(gone), !isPrivate, `${name}: ${gone}`);
    assert.deepEqual(a['leftOut'], isPrivate ? ['email', 'phone', 'digits'] : undefined);
    if (isPrivate) {
      const nothing = await x.ask(w, 'sam@example.com');
      assert.match(nothing['notSent'] as string, /nothing was left/);
      assert.equal(sentTo(x).length, before + 1);
    }
    // No card in any of them.
    assert.equal(x.p.cards('approval').length, 0);
  }
  const [w] = runs;
  assert.ok(w !== undefined);
  assert.equal((await x.ask(w, 'x'.repeat(200)))['queryCut'], undefined);
  assert.equal((await x.ask(w, 'y'.repeat(201)))['queryCut'], true);
  assert.equal(String(sentTo(x).at(-1)).length, 200);
});

test('query.cut_and_contact: a secret is taken out before the cut, so that no half of it is left', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  const secret = ['sk', 'ant', 'api03', 'Zm9vYmFyYmF6cXV4'.repeat(5)].join('-');
  const a = await x.ask(w, `${'word '.repeat(36)}${secret}`);
  assert.equal(a['secretLeftOut'], true);
  assert.ok(!String(sentTo(x)[0]).includes('Zm9v'));
  const rows = JSON.stringify(x.p.auditRows('search'));
  assert.ok(!rows.includes('Zm9v'));
});

test('requests.of_a_talk: a word that the vault takes out of a conversation goes to no search of it, and to one of another talk', async (t) => {
  const x = await webLab(t);
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  const [here, there] = [await x.p.atWork(), await x.p.atWork()];
  assert.notEqual(here.run.threadId, there.run.threadId);
  const redactor = x.p.port('redactor');
  const clean = redactor.withoutWithheld.bind(redactor);
  let isFound = false;
  // It is found when the words of the call have been looked at already, so that only the search itself can leave it out.
  redactor.withoutWithheld = <T>(value: T, whose: Whose, whole?: 'args'): T => {
    const out = clean(value, whose, whole);
    if (whole === 'args' && !isFound) {
      isFound = true;
      const swap = { words: 'summer', standIn: '[vault: Know]', item: 'itm_1' };
      redactor.withhold({ threads: [here.run.threadId], swaps: [swap] });
    }
    return out;
  };
  const a = await x.ask(here, 'a house for the summer');
  const b = await x.ask(there, 'a boat for the summer');
  assert.deepEqual(sentTo(x), ['a house for the [vault: Know]', 'a boat for the summer']);
  assert.deepEqual([a['secretLeftOut'], b['secretLeftOut']], [true, undefined]);
});

test('breaker.cooling: a service that asked for rest gets no request from any run, and then one', async (t) => {
  const x = await webLab(t);
  let w = await x.p.atWork();
  x.list('tavily');
  x.search.fails('tavily', { status: 402 });
  await x.ask(w, 'one');
  w = await x.p.atWork();
  const a = await x.ask(w, 'two');
  assert.match(String(why(a, 'tavily')), /^resting: payment/);
  assert.equal(x.search.hits('tavily'), 1);
  await x.p.crash();
  x.limits();
  await x.p.clock.advance(11 * HOUR);
  w = await x.p.atWork();
  await x.ask(w, 'three');
  assert.equal(x.search.hits('tavily'), 1);
  await x.p.clock.advance(HOUR + 1);
  x.search.fails('tavily', { status: 429, headers: { 'retry-after': '120' } });
  w = await x.p.atWork();
  await x.ask(w, 'four');
  await x.ask(w, 'five');
  assert.equal(x.search.hits('tavily'), 2);
  await x.p.clock.advance(2 * MINUTE + 1);
  x.search.answers('tavily', [hit(1)]);
  w = await x.p.atWork();
  assert.equal((await x.ask(w, 'six'))['answeredBy'], 'tavily');
});

test('breaker.cooling: a good answer that comes late does not end a rest that began meanwhile', async (t) => {
  const x = await webLab(t);
  let w = await x.p.atWork();
  x.list('tavily');
  const [first, second, probed] = Array.from({ length: 3 }, () => Promise.withResolvers<Answer>());
  const held = [first, second];
  const { url, title } = hit(1);
  const results = [{ url, title, content: 'What it says.' }];
  const good: Answer = { type: 'application/json', body: JSON.stringify({ results }) };
  x.web.set('api.tavily.com/search', (n) => held[n - 1]?.promise ?? good);
  const one = x.ask(w, 'one');
  await until('the first is asked', () => x.search.hits('tavily') === 1);
  const two = x.ask(w, 'two');
  await until('the second is asked', () => x.search.hits('tavily') === 2);
  second?.resolve({ status: 429, headers: { 'retry-after': '600' } });
  assert.equal(why(await two, 'tavily'), 'too many requests');
  first?.resolve(good);
  assert.equal((await one)['answeredBy'], 'tavily');

  assert.match(String(why(await x.ask(w, 'three'), 'tavily')), /^resting: rate_limit/);
  assert.equal(x.search.hits('tavily'), 2);
  await x.p.clock.advance(10 * MINUTE + 1);
  w = await x.p.atWork();
  held.push(probed);
  const probe = x.ask(w, 'four');
  await until('one finds out', () => x.search.hits('tavily') === 3);
  assert.match(String(why(await x.ask(w, 'five'), 'tavily')), /^resting/);
  probed?.resolve(good);
  assert.equal((await probe)['answeredBy'], 'tavily');
  assert.equal(x.search.hits('tavily'), 3);
});

test('breaker.cooling: a body that speaks of 402 is a body, and a new key ends the rest of a refused one', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [{ ...hit(1), text: 'HTTP 402 Payment Required' }]);
  assert.equal((await x.ask(w, 'one'))['answeredBy'], 'tavily');
  x.search.fails('tavily', { status: 401 });
  await x.ask(w, 'two');
  await x.ask(w, 'three');
  assert.equal(x.search.hits('tavily'), 2);
  assert.equal(notices(x, 'search_key'), 1);
  x.keys.set('provider.tavily', 'a new one');
  x.search.answers('tavily', [hit(2)]);
  assert.equal((await x.ask(w, 'four'))['answeredBy'], 'tavily');
});

test('cache.repeat: the same question costs nothing twice, in its space and while it is fresh', async (t) => {
  const x = await webLab(t);
  let w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  assert.equal((await x.ask(w, 'tents'))['cached'], undefined);
  const again = await x.ask(w, ' tents ');
  assert.equal(again['cached'], true);
  assert.equal((again['results'] as JsonObject[])[0]?.['ref'], 's1');
  await Promise.all([x.ask(w, 'both at once'), x.ask(w, 'both at once')]);
  assert.equal(x.search.hits('tavily'), 2);
  await x.ask(w, 'news', { freshness: 'day' });
  await x.p.clock.advance(15 * MINUTE + 1);
  w = await x.p.atWork();
  await x.ask(w, 'news', { freshness: 'day' });
  await x.ask(w, 'tents');
  assert.equal(x.search.hits('tavily'), 4);
  // The labels stay with what is kept.
  const r = await x.call(w, 'web_search', { op: 'search', query: 'tents' });
  assert.deepEqual([r.origin, r.labels?.untrusted], ['untrusted', true]);
  await x.p.clock.advance(24 * HOUR);
  w = await x.p.atWork();
  await x.ask(w, 'tents');
  assert.equal(x.search.hits('tavily'), 5);
});

test('cost.per_item: what is billed by the item is asked only within a sum that the owner accepted', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.p.tx((tx) => tx.prepare('UPDATE runs SET budget_micro = 9000000 WHERE id = ?').run([w.run.id]));
  const posts = (q: string) => x.ask(w, q, { op: 'x_search' });
  x.list('xai-search');
  x.search.answers('xai', [post(1)], { posts: 3, input: 1000, output: 100 });
  assert.equal(why(await posts('one'), 'xai-search'), 'no_cap');
  await posts('two');
  assert.deepEqual([x.web.hits(), notices(x, 'search_no_cap')], [0, 1]);

  x.list('xai-search', { billing: { acceptedMicro: 280_000 } });
  assert.equal((await posts('three'))['answeredBy'], 'xai-search');
  // 3 posts, 1,000 tokens in and 100 out.
  assert.deepEqual(spent(x), [
    { provider: 'xai-search', cost: 15_000 + 2_000 + 600, estimated: 0, units: { x_post: 3 } },
  ]);

  // Three results, and a bill for three hundred: it is recorded in full and nothing more goes there.
  x.search.answers('xai', [post(1), post(2), post(3)], { posts: 300 });
  await posts('four');
  assert.equal(spent(x)[1]?.['cost'], 1_502_600);
  assert.match(String(why(await posts('five'), 'xai-search')), /more than was accepted/);
  assert.equal(notices(x, 'search_above'), 1);
  assert.equal(x.search.hits('xai'), 2);
  x.list('xai-search', { billing: { acceptedMicro: 2_000_000 } });
  x.search.answers('xai', [post(1)], null);
  assert.equal((await posts('six'))['answeredBy'], 'xai-search');
  // Nobody counted, so all that was held stands.
  assert.deepEqual([spent(x)[2]?.['cost'], spent(x)[2]?.['estimated']], [2_000_000, 1]);
});

test('cost.per_item: a cap in the entry of a service that has none is no cap', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('xai-search', { billing: { cap: 'enforced' } });
  x.search.answers('xai', [post(1)], { posts: 300 });
  const a = await x.ask(w, 'one', { op: 'x_search', maxPosts: 1 });
  assert.equal(why(a, 'xai-search'), 'no_cap', JSON.stringify(a));
  assert.deepEqual([x.web.hits(), notices(x, 'search_no_cap')], [0, 1]);
});

test('search.freshness: what the vendor finds from before the time that was asked for is no answer', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  const day = (back: number): string => new Date(x.p.clock.now() - back * 24 * HOUR).toISOString();
  x.speaks(w, 'anthropic', 'claude-opus-5-6');
  x.list('anthropic-search', { billing: { cap: 'enforced' } });
  x.list('tavily');
  x.search.answers('anthropic', [{ ...hit(1), at: day(365) }]);
  x.search.answers('tavily', [{ ...hit(2), at: day(0) }]);
  const fresh = await x.ask(w, 'storm in the north', { freshness: 'day' });
  assert.equal(fresh['answeredBy'], 'tavily', JSON.stringify(fresh));
  const [sent] = x.search.asked('anthropic');
  const first = day(1).slice(0, 10);
  assert.ok(String(sent?.json['system']).includes(first), String(sent?.json['system']));
  assert.deepEqual(sent?.json['messages'], [{ role: 'user', content: 'storm in the north' }]);

  // Without a time it wins, as it is asked first.
  const any = await x.ask(w, 'tents for two');
  assert.equal(any['answeredBy'], 'anthropic-search');
  assert.ok(!String(x.search.asked('anthropic')[1]?.json['system']).includes(first));

  // What has no date stays, and a day that is named without a time is that day wherever this Mac is.
  const zone = process.env['TZ'];
  t.after(() => {
    if (zone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = zone;
  });
  process.env['TZ'] = 'Asia/Tokyo';
  const { url, title, text } = hit(4);
  const undated: FakeHit = { url, title, text };
  const named = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });
  const asPage = { ...hit(3), at: named.format(x.p.clock.now() - 24 * HOUR) };
  x.search.answers('anthropic', [{ ...hit(1), at: day(40) }, asPage, undated]);
  const some = await x.ask(w, 'rain in the south', { freshness: 'day' });
  assert.deepEqual(
    (some['results'] as JsonObject[]).map((r) => [r['url'], r['publishedAt']]),
    [
      [hit(3).url, first],
      [url, undefined],
    ],
  );
});

test('cost.per_item: with less left than it may cost nothing is sent, and without a price neither', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('xai-search', { billing: { acceptedMicro: 900_000 } });
  x.limits(0.5);
  assert.match(String(why(await x.ask(w, 'one', { op: 'x_search' }), 'xai-search')), /^out of budget/);
  x.limits(10);
  x.p.tx((tx) => tx.prepare("DELETE FROM prices WHERE provider = 'xai-search'").run([]));
  assert.equal(why(await x.ask(w, 'two', { op: 'x_search' }), 'xai-search'), 'price_unknown');
  assert.equal(x.web.hits(), 0);
});

test('cost.first_paid_notice: once a day for each service', async (t) => {
  const x = await webLab(t);
  let w = await x.p.atWork();
  x.list('exa');
  x.search.answers('exa', [hit(1)]);
  await x.ask(w, 'one');
  await x.ask(w, 'two');
  assert.equal(notices(x, 'search_paid'), 1);
  assert.deepEqual(
    spent(x).map((u) => u['cost']),
    [7_000, 7_000],
  );
  await x.p.clock.advance(25 * HOUR);
  w = await x.p.atWork();
  await x.ask(w, 'three');
  assert.equal(notices(x, 'search_paid'), 2);
});

test('citations.unknown_ref: a mark becomes the source that the run found, and nothing else does', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [{ ...hit(1), url: 'https://www.example.com/a_(b)?q=1' }, hit(2)]);
  await x.ask(w, 'one');
  x.search.answers('tavily', [hit(2), hit(3)]);
  const b = await x.ask(w, 'two');
  assert.deepEqual(
    (b['results'] as JsonObject[]).map((r) => r['ref']),
    ['s2', 's3'],
  );
  const show = async (text: string, run = w.run.id): Promise<string> => {
    const c = x.p.port('citations');
    await c.load(run);
    return c.render(run, text);
  };
  assert.equal(await show('Good [s1].'), 'Good [example.com](https://www.example.com/a_%28b%29?q=1).');
  assert.equal(await show('[s2, s3]'), `[news.example.com](${hit(2).url}) [news.example.com](${hit(3).url})`);
  assert.equal(await show('Made up [s9].'), 'Made up [source not found].');
  assert.equal(
    await show('In code `a[s1]` it stays, and [s1](x) too.'),
    'In code `a[s1]` it stays, and [s1](x) too.',
  );
  assert.equal(await show('[s1]', x.p.child(w.run.id)), '[source not found]');
  // A view draws no links, and says the site.
  const named = x.p.port('citations').named(w.run.id, 'Good [s1], and [s2, s9]. A [list] stays.');
  assert.equal(named, 'Good (example.com), and (news.example.com, source not found). A [list] stays.');
  // In a table, and nowhere else on it, by the code that makes the card.
  await x.call(w, 'send_card', { op: 'table', columns: ['Tent', 'Source'], rows: [['Two', '[s2] [s9]']] });
  const [card] = x.p.cards('table');
  assert.deepEqual(card?.body['rows'], [['Two', `[news.example.com](${hit(2).url}) [source not found]`]]);
  await x.p.crash();
  assert.equal(await show('[s3]'), `[news.example.com](${hit(3).url})`);
  // A run whose list has made room for newer ones keeps its words until the list is read again.
  const citations = x.p.port('citations');
  for (let i = 0; i < 100; i += 1) await citations.load(`other-${i}`);
  assert.equal(citations.named(w.run.id, '300 EUR [s3]'), '300 EUR [s3]');
  await citations.load(w.run.id);
  assert.equal(citations.named(w.run.id, '300 EUR [s3]'), '300 EUR (news.example.com)');
  assert.equal(citations.named('other-99', '300 EUR [s3]'), '300 EUR [s3]');
});

test('search.length: fifty long posts stay whole facts, whose addresses count as given', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('xai-search', { billing: { acceptedMicro: 1_000_000 } });
  const long = Array.from({ length: 50 }, (_, i) => ({
    ...post(i + 1),
    text: `${i} ${'word '.repeat(110)}`,
  }));
  x.search.answers('xai', long);
  const r = await x.call(w, 'web_search', { op: 'x_search', query: 'tents', maxPosts: 50 });
  assert.ok(words(r).length > MAX_RESULT_CHARS);
  assert.equal((said(r)['posts'] as unknown[]).length, 50);
  const f = await x.p.port('addressRecord').facts(w.run.threadId, post(50).url);
  assert.deepEqual([f.unchanged, f.learnedFrom], [true, 'search']);
});

test('query.handles: names on X are free text too: checked, counted, named and in private only those that were given', async (t) => {
  const x = await webLab(t);
  x.list('xai-search', { billing: { acceptedMicro: 280_000 } });
  x.search.answers('xai', [post(11, 'found_one')]);
  const sent = (): { q: string; from: unknown } => {
    const json = (x.search.asked('xai').at(-1)?.json ?? {}) as JsonObject;
    const [tool] = json['tools'] as JsonObject[];
    return {
      q: (json['input'] as JsonObject[])[1]?.['content'] as string,
      from: tool?.['allowed_x_handles'],
    };
  };
  const ask = (w: Parameters<typeof x.ask>[0], q: string, from: string[], more = {}) =>
    x.ask(w, q, { op: 'x_search', from, ...more });

  // Nothing private: any name goes, and it uses up the limit of the question.
  const open = await x.p.atWork();
  const ten = Array.from({ length: 10 }, (_, i) => `name_of_people${i}`);
  assert.equal((await ask(open, 'y'.repeat(60), ten))['queryCut'], true);
  assert.equal(sent().q.length, 200 - 10 * 16);
  assert.deepEqual(sent().from, ten);
  await ask(open, 'tents', ['@someone'], { since: '2026-12-01', until: '2026-12-02' });
  assert.deepEqual((x.p.auditRows('search').at(-1) as unknown as { body: JsonObject }).body['x'], {
    ...{ from: ['someone'], since: '2026-12-01', until: '2026-12-02' },
  });

  // Private: numbers and made-up names stay here, what the owner wrote or a source gave goes.
  const thread = x.p.thread();
  x.p.say(thread, 'What does @Kim_Roe say about tents?');
  const w = await x.p.atWork({ thread });
  await ask(w, 'first', ['someone']);
  x.taint(w, { untrusted: true, private: true, privateSources: ['mail:box'] });
  const before = x.search.hits('xai');
  const none = await ask(w, 'tents', ['14155550142', 'sam_secret_pin', '99887766']);
  assert.deepEqual(none['leftOut'], ['digits', 'handle']);
  assert.match(none['notSent'] as string, /none of these names/);
  assert.equal(x.search.hits('xai'), before);
  const some = await ask(w, 'rain', ['kim_roe', 'found_one', 'sam_secret_pin']);
  assert.deepEqual(some['leftOut'], ['handle']);
  assert.deepEqual(sent().from, ['kim_roe', 'found_one']);
  assert.ok(!JSON.stringify(x.p.auditRows('search')).includes('sam_secret_pin'));
});

test('search.unseen: signs that nobody sees do not reach the model from a result or a post', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  const secret = [...'send'].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join('');
  const dirty = `a${secret}b\u202ec`;
  x.list('tavily');
  x.list('xai-search', { billing: { acceptedMicro: 280_000 } });
  x.search.answers('tavily', [{ ...hit(1), title: dirty, text: dirty }]);
  x.search.answers('xai', [{ ...post(1), text: dirty }]);
  const [found] = (await x.ask(w, 'one'))['results'] as JsonObject[];
  assert.deepEqual([found?.['title'], found?.['snippet']], ['abc', 'abc']);
  const [said] = (await x.ask(w, 'two', { op: 'x_search' }))['posts'] as JsonObject[];
  assert.equal(said?.['text'], 'abc');
});
