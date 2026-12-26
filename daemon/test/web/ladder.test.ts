import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { registerAccountTool } from '../../src/web/accounts.ts';
import type { Searches } from '../../src/web/history.ts';
import { wordsOf } from '../../src/web/query-check.ts';
import type { Rung } from '../../src/web/types.ts';
import { refusedWith } from '../support/core-tools.ts';
import { hit, post } from '../support/fake-search.ts';
import { accountId } from '../support/policy-start.ts';
import { SPACE, type WebLab, account, webLab } from '../support/web-lab.ts';

const FAILS = { status: 500 };
const tries = (a: JsonObject): string[] =>
  (a['tries'] as { rung: number; provider: string; outcome: string }[]).map(
    (t) => `${t.rung} ${t.provider} ${t.outcome}`,
  );
const why = (a: JsonObject, provider: string): unknown =>
  (a['tries'] as JsonObject[]).find((t) => t['provider'] === provider)?.['reason'];
const urls = (a: JsonObject, k = 'results'): unknown[] => (a[k] as JsonObject[]).map((r) => r['url']);

/** A browser as L17 will register one: rung 5. */
function browser(x: WebLab): { asked: string[] } {
  const asked: string[] = [];
  const rung: Rung = {
    ...{ n: 5, name: 'browser', offers: () => true },
    attempt: (q, leaving) => {
      leaving();
      asked.push(q.query);
      return Promise.resolve([]);
    },
  };
  x.p.port('ladder').register(rung);
  return { asked };
}

test('ladder.order: the vendor, then what is free, then what is paid, and the first answer wins', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.speaks(w, 'anthropic', 'claude-opus-5-6');
  x.list('anthropic-search', { billing: { cap: 'enforced' } });
  x.list('tavily');
  x.list('exa');
  x.search.fails('anthropic', FAILS);
  x.search.fails('tavily', FAILS);
  x.search.answers('exa', [hit(1), hit(2)]);
  const a = await x.ask(w, 'best tents 2026');
  assert.deepEqual(tries(a), ['2 anthropic-search failed', '3 tavily failed', '4 exa answered']);
  assert.equal(a['answeredBy'], 'exa');
  assert.deepEqual(urls(a), [hit(1).url, hit(2).url]);
  // The vendor's search is a request of its own that holds the question and one tool.
  const [sent] = x.search.asked('anthropic');
  assert.deepEqual(sent?.json['messages'], [{ role: 'user', content: 'best tents 2026' }]);
  assert.equal((sent?.json['tools'] as unknown[]).length, 1);

  x.search.answers('anthropic', [hit(3)]);
  const b = await x.ask(w, 'another question');
  assert.equal(b['answeredBy'], 'anthropic-search');
  // From its data, and never from an address in its prose.
  assert.deepEqual(urls(b), [hit(3).url]);
  assert.equal(x.search.hits('tavily'), 1);
});

test('ladder.order: whoever is not listed, has no key or no such search is left out and not asked about', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('exa');
  x.keys.clear();
  const a = await x.ask(w, 'tents');
  assert.deepEqual(a['results'], []);
  assert.equal(a['answeredBy'], null);
  assert.equal(why(a, 'tavily'), 'not listed');
  assert.equal(why(a, 'exa'), 'no key');
  assert.deepEqual([x.web.hits(), x.p.cards('approval').length], [0, 0]);
});

test('ladder.order: X goes to the vendor of X alone, and its posts are those that it names as sources', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.list('xai-search', { billing: { acceptedMicro: 280_000 } });
  x.search.answers('xai', [post(11), post(12)]);
  const more = { op: 'x_search', from: ['@someone'], since: '2026-12-01', until: '2026-12-24' };
  const a = await x.ask(w, 'tents', more);
  assert.deepEqual(urls(a, 'posts'), [post(11).url, post(12).url]);
  const [tool] = x.search.asked('xai')[0]?.json['tools'] as JsonObject[];
  assert.deepEqual(tool, {
    ...{ type: 'x_search', allowed_x_handles: ['someone'] },
    ...{ from_date: '2026-12-01', to_date: '2026-12-25' },
  });
  assert.equal(x.search.hits('tavily'), 0);
  assert.equal(
    (await x.ask(w, 'tents', { op: 'x_search', since: '2026-13-41' }))['code'],
    'invalid_argument',
  );
});

test('ladder.order: X is not asked about more names than it takes', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('xai-search', { billing: { acceptedMicro: 280_000 } });
  x.search.answers('xai', [post(11)]);
  // A call of a tool waits until the module has begun its work, and has its prices; the ladder does not.
  await x.ask(w, 'before');
  const { id: stepId } = w.ctx.beginStep({ kind: 'tool', tool: 'web_search' });
  const ask = (names: number, words: string) => {
    const from = Array.from({ length: names }, (_, i) => `name${i}`);
    const opts = { runId: w.run.id, stepId, signal: AbortSignal.timeout(60_000), maxResults: 5, x: { from } };
    const about = { runId: w.run.id, space: SPACE, kind: 'x' as const, query: words, words };
    return x.p.port('ladder').ask({ ...about, opts });
  };
  const { tries: none } = await ask(21, 'one');
  assert.match(none.find((s) => s.provider === 'xai-search')?.reason ?? '', /at most 20 names/);
  assert.equal(x.search.hits('xai'), 0);
  assert.equal((await ask(20, 'two')).answeredBy, 'xai-search');
});

test('ladder.tries: two a rung and five for the providers, also over repeated calls and a restart', async (t) => {
  const x = await webLab(t);
  let w = await x.p.atWork();
  x.speaks(w, 'anthropic', 'claude-opus-5-6');
  x.list('anthropic-search', { billing: { cap: 'enforced' } });
  x.list('tavily');
  x.list('exa');
  // Refused without a time of rest, so that nothing but the count holds them back.
  for (const s of ['anthropic', 'tavily', 'exa'] as const) x.search.fails(s, { status: 400 });
  await x.ask(w, 'Best tents, 2026?');
  await x.ask(w, 'tents best 2026');
  const third = await x.ask(w, 'BEST 2026 tents');
  const hits = () => (['anthropic', 'tavily', 'exa'] as const).map((s) => x.search.hits(s));
  assert.deepEqual(hits(), [2, 2, 1]);
  assert.equal(why(third, 'exa'), 'no tries left');
  const first = w.run.id;

  await x.p.crash();
  x.limits();
  w = await x.p.atWork({ thread: w.run.threadId });
  const row = x.p.read((r) =>
    r.prepare('SELECT count(*) AS n FROM audit_log WHERE kind = ?').get(['search']),
  );
  assert.equal(row?.['n'], 5);
  // The sixth is for a browser alone.
  const { asked } = browser(x);
  await x.ask(w, 'other words here');
  assert.equal(asked.length, 1);
  // The first question of the first run has none left after the restart either, but the one for a browser.
  const before = hits();
  const { id: stepId } = w.ctx.beginStep({ kind: 'tool', tool: 'web_search' });
  const query = 'best tents 2026';
  await x.p.port('ladder').ask({
    ...{ runId: first, space: SPACE, kind: 'web', query, words: wordsOf(query) },
    opts: { runId: first, stepId, signal: AbortSignal.timeout(60_000), maxResults: 5 },
  });
  assert.deepEqual(hits(), before);
  assert.deepEqual(asked, ['other words here', query]);
});

test('ladder.tries: the sixth goes to a browser, and there is no seventh', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  const { asked } = browser(x);
  x.list('tavily');
  x.list('exa');
  for (const s of ['tavily', 'exa'] as const) x.search.fails(s, { status: 400 });
  // The words in another order, as equal calls in a row end the run.
  for (const q of ['a b c', 'b c a', 'c a b', 'c b a']) await x.ask(w, q);
  assert.deepEqual([x.search.hits('tavily'), x.search.hits('exa'), asked.length], [2, 2, 2]);
});

test('ladder.denied_is_final: a question that was refused is asked nowhere else', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.list('exa');
  x.search.answers('tavily', [hit(1)]);
  x.p.item('thing_setting', '*/*/web_search.search', 'block');
  assert.equal((await x.ask(w, 'the plans of Sam'))['code'], 'policy_blocked');
  x.p.item('thing_setting', '*/*/web_search.search', 'allow');
  const again = await x.call(w, 'web_search', { op: 'search', query: 'Sam: the plans of' });
  refusedWith(again, 'policy_blocked', /refused before/);
  assert.equal(x.web.hits(), 0);
  assert.equal((await x.ask(w, 'something else'))['answeredBy'], 'tavily');
});

test('ladder.exhausted: a list of what was tried, and no source that was made up', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.list('exa');
  x.search.answers('tavily', []);
  x.search.fails('exa', { status: 402 });
  const a = await x.ask(w, 'nothing to be found');
  assert.deepEqual([a['results'], a['answeredBy']], [[], null]);
  assert.deepEqual(tries(a).slice(-3), ['3 tavily empty', '4 exa failed', '4 xai-search skipped']);
  assert.equal(why(a, 'exa'), 'its credit is used up');
  x.search.answers('tavily', [
    { url: 'javascript:alert(1)', title: 'no', text: 'no' },
    { url: 'not an address', title: 'no', text: 'no' },
  ]);
  assert.deepEqual((await x.ask(w, 'only bad addresses'))['results'], []);
});

test('ladder.account: a question about an account goes to its tool, or nowhere', async (t) => {
  const x = await webLab(t, { wire: () => registerAccountTool('mail', 'mail') });
  const w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  const ids = ['paused', 'signin', 'foreign'].map((n) => accountId(n));
  account(x.p, ids[0] ?? '', 'mail', { paused: 1 });
  account(x.p, ids[1] ?? '', 'mail', { state: 'needs_sign_in' });
  account(x.p, ids[2] ?? '', 'mail', { space: 'personal' });
  const of = async (id: string, query = 'letter from Sam') =>
    (await x.ask(w, query, { account: id }))['account'];
  assert.deepEqual(await of(x.p.mail), { state: 'use_tool', tool: 'mail' });
  assert.equal(x.web.hits(), 0);
  // Its answer did not refuse the question.
  assert.equal((await x.ask(w, 'letter from Sam'))['answeredBy'], 'tavily');
  for (const [i, id] of ids.entries()) {
    assert.equal(((await of(id, `question ${i} about Sam`)) as JsonObject)['state'], 'refused');
    const before = x.web.hits();
    const turned = await x.ask(w, `Sam about, question ${i}`);
    assert.equal((turned['account'] as JsonObject)['state'], 'refused');
    assert.equal(x.web.hits(), before);
  }
  // A tool that searched an account and was turned away says so, and a child is bound by it as well.
  x.p.port('refusedSearches').refuse(w.run.id, x.p.mail, 'salary list', 'the administrator forbids it');
  const { account: told } = await x.ask(w, 'List: salary');
  assert.deepEqual(told, { state: 'refused', reason: 'the administrator forbids it' });
  const child = x.p.child(w.run.id);
  const s = x.p.port('refusedSearches') as Searches;
  assert.equal(s.refusedIn(child, 'list salary')?.reason, 'the administrator forbids it');
});

test('local_only.web: a space that stays on this Mac searches nowhere, and the bot is told why', async (t) => {
  const x = await webLab(t);
  const w = await x.p.atWork();
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  x.p.item('thing_setting', `local_only.${SPACE}`, true);
  const r = await x.call(w, 'web_search', { op: 'search', query: 'tents' });
  refusedWith(r, 'policy_blocked', /This Mac only/);
  assert.equal(x.web.hits(), 0);
  x.p.item('thing_setting', `local_only.${SPACE}`, false);
  const other = await x.p.atWork();
  assert.equal((await x.ask(other, 'tents'))['answeredBy'], 'tavily');
});

test('ladder.account: what an account found is private, kept for nobody, and another run asks for itself', async (t) => {
  const x = await webLab(t);
  const [v, w] = [await x.p.atWork(), await x.p.atWork()];
  const asked: string[] = [];
  const both = Promise.withResolvers<undefined>();
  x.p.port('ladder').register({
    ...{ n: 6, name: 'a site', offers: () => true, accountFor: () => 'acc_1' },
    attempt: async (q, leaving) => {
      leaving();
      asked.push(q.runId);
      if (asked.length === 1) await both.promise;
      return [{ title: 'Tent', url: hit(1).url, snippet: '', provider: 'a site', rank: 1 }];
    },
  });
  const ask = (r: typeof w) => x.call(r, 'web_search', { op: 'search', query: 'the tent' });
  const first = ask(w);
  const second = ask(v);
  await new Promise(setImmediate);
  both.resolve(undefined);
  for (const r of [await first, await second]) {
    assert.deepEqual([r.labels?.untrusted, r.labels?.private], [true, true]);
    assert.deepEqual(r.labels?.privateSources, ['account:acc_1']);
  }
  assert.deepEqual(new Set(asked), new Set([v.run.id, w.run.id]));
  await ask(w);
  assert.equal(asked.length, 3);
});
