import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels, MessageBlock } from '@xinu/proto';
import type { Decision } from '../../src/policy/types.ts';
import { type Call, open, read, typeInto } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { sitesIn } from '../../src/policy/named-sites.ts';
import { BOTH, PRIVATE, type PolicyTest, TAINTED, accountId } from '../support/policy-start.ts';
import { ruleIds, table } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const NAMED = 'https://shop.example';
const OTHER = 'https://evil.example';
const reader = { sink: { kind: 'listed_reader', names: 'a page reader' } } as const;
const a = (n: number): string => 'a'.repeat(n);

/** Puts `n` characters that nobody gave into one part of an address of this origin. */
const PARTS: Record<string, (origin: string, n: number) => string> = {
  path: (o, n) => `${o}/${a(n)}`,
  query: (o, n) => `${o}/?${a(n)}`,
  fragment: (o, n) => `${o}/#${a(n)}`,
  'sub-domain': (o, n) => o.replace('https://', `https://${a(n)}.`),
};
const logged = (p: PolicyTest): [origin: string, how: string, characters: number][] =>
  p
    .read((r) => r.prepare('SELECT origin, how, characters FROM outward_text ORDER BY rowid').all())
    .map((x) => [String(x['origin']), String(x['how']), Number(x['characters'])]);
/** What the run has told so far is forgotten, so that a case stands for itself. */
const forget = (p: PolicyTest): void => {
  p.tx((t) => t.prepare('DELETE FROM outward_text').run([]));
};
const said = (d: Decision): string => (d.answer === 'block' ? ruleIds(d).join() : d.answer);

/** The owner writes in the thread of the run at work, and the run reads it. */
async function named(t: TestContext, ...blocks: (string | MessageBlock[])[]) {
  const x = await table(t);
  for (const b of blocks) x.p.say(x.w.run.threadId, b);
  await rest();
  return x;
}

/** A run that this one began, with its own thread. */
function childOf(p: PolicyTest, parent: { id: string }): ReturnType<PolicyTest['run']> {
  const [child, thread] = [p.newId('run'), p.thread()];
  p.tx((t) =>
    t
      .prepare(
        `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, created_at)
         VALUES (?, ?, ?, ?, 'primary', 'work', 'delegation', 'ask', 1, 'needs_owner', '', 'native', 0, 0, 0, 0)`,
      )
      .run([child, parent.id, parent.id, thread]),
  );
  return p.run(child);
}

test('address.composed', async (t) => {
  await t.test('the four contexts by part and length', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    const contexts: Record<string, Labels> = { clean: NO_LABELS, private: PRIVATE, untrusted: TAINTED, BOTH };
    let judged = 0;
    for (const [context, labels] of Object.entries(contexts))
      for (const [part, address] of Object.entries(PARTS))
        for (const [origin, given] of [
          [NAMED, 'none'],
          [OTHER, 'site'],
          [OTHER, 'none'],
        ] as const)
          for (const n of [16, 17, 128, 129, 1900])
            for (const more of [{}, reader]) {
              forget(p);
              // A host with a name before it is one that nobody gave.
              const of = { given: part === 'sub-domain' ? 'none' : given, ...more } as const;
              const d = await judge(open(address(origin, n), of), labels, { mode: 'run_everything' });
              // Another host below a site that was named is another site, and one that nobody gave gets nothing.
              const most = part === 'sub-domain' ? 0 : origin === NAMED ? 128 : given === 'site' ? 16 : 0;
              const refused = context === 'BOTH' || (context === 'untrusted' && n > most);
              const row = [context, part, origin, given, n, 'sink' in more].join(' ');
              assert.equal(said(d), refused ? 'tight.use_search' : 'allow', row);
              if (refused) assert.equal(p.port('policy').refusalCode(d), 'use_search');
              judged += 1;
            }
    assert.equal(judged, 4 * 4 * 3 * 5 * 2);
    assert.deepEqual([p.cards('approval'), p.events('approval.requested')], [[], []]);
  });

  await t.test('an act that the owner signs with its whole address asks', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    const use = (risks: Call['risks']): Call =>
      open(`${OTHER}/${a(200)}`, { effect: 'external_effect', risks });
    for (const mode of ['ask', 'run_everything']) {
      forget(p);
      assert.equal(said(await judge(use([]), BOTH, { mode })), 'tight.use_search');
      const d = await judge(use(['credential_release']), BOTH, { mode });
      assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, ['once', 'deny']]);
      assert.ok(ruleIds(d).includes('floor.credential_release'));
      // Another reason to sign is no such act, and what is hidden in an address stays a block.
      assert.equal(said(await judge(use(['new_bot']), BOTH, { mode })), 'tight.use_search');
      const hidden = use(['credential_release']);
      if (hidden.address !== undefined) hidden.address.masked = true;
      assert.equal(said(await judge(hidden, BOTH, { mode })), 'tight.address');
    }
  });

  await t.test('the parts count together', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    const answer = async (
      url: string,
      o: Parameters<typeof open>[1] = { given: 'site' },
    ): Promise<string> => {
      forget(p);
      return said(await judge(open(url, o), TAINTED));
    };
    assert.equal(await answer(`https://sub.evil.example/${a(6)}?${a(5)}#${a(5)}`), 'allow');
    assert.equal(await answer(`https://sub.evil.example/${a(6)}?${a(5)}#${a(6)}`), 'tight.use_search');
    for (const given of ['site', 'none'] as const) {
      assert.equal(await answer(`${NAMED}/${a(60)}?${a(60)}#${a(8)}`, { given }), 'allow');
      assert.equal(await answer(`${NAMED}/${a(60)}?${a(60)}#${a(9)}`, { given }), 'tight.use_search');
    }
    // Signs that are written in three characters are sent in three.
    assert.equal(await answer(`${NAMED}/${'\u00fc'.repeat(22)}`, { given: 'none' }), 'tight.use_search');
    // Nothing goes to an origin that nobody gave, however short.
    for (const url of ['https://evil.example/', `${OTHER}:65001/`, 'https://[2001:db8::1]/'])
      assert.equal(await answer(url, { given: 'none' }), 'tight.use_search', url);
    const long = `https://${a(40)}.evil.example/`;
    assert.equal(await answer(long), 'allow');
    assert.equal(await answer(long + a(17)), 'tight.use_search');
    assert.equal(await answer(long + a(1900), { given: 'unchanged' }), 'allow');

    // The tool counts against the nearest address that was given. What is no number is too much.
    const counted = async (composedLength: number, given: 'site' | 'none'): Promise<string> => {
      const call = open(`${NAMED}/${a(200)}?page=2`, { given });
      if (call.address !== undefined) call.address.composedLength = composedLength;
      forget(p);
      return said(await judge(call, TAINTED));
    };
    assert.equal(await counted(1, 'site'), 'allow');
    for (const odd of [129, -1, 0.5, Number.NaN, '1' as unknown as number])
      assert.equal(await counted(odd, 'site'), 'tight.use_search', String(odd));
    // Where no address of the site was given there is none to count against.
    assert.equal(await counted(1, 'none'), 'tight.use_search');
    // Whoever says that the owner named a site proves nothing by it.
    const claimed = open(`${OTHER}/${a(17)}`, { given: 'site' });
    if (claimed.address !== undefined) claimed.address.ownerNamed = true;
    assert.equal(said(await judge(claimed, TAINTED)), 'tight.use_search');

    // No address at all, or one that nobody can read.
    const bare = { ...read(), tool: 'web_fetch' };
    assert.equal(said(await judge(bare, TAINTED)), 'tight.use_search');
    const odd = open(`${NAMED}/`);
    if (odd.address !== undefined) odd.address.url = 'nothing';
    assert.notEqual(said(await judge(odd, TAINTED)), 'allow');
  });

  await t.test('with both flags the choice among given addresses is counted by its source', async (t) => {
    const { p, w, judge } = await named(t, 'Look at shop.example for me');
    const go = async (url: string, from?: string, given: 'unchanged' | 'site' = 'unchanged') =>
      said(await judge(open(url, { given, ...(from === undefined ? {} : { from }) }), BOTH));
    const page = 'https://links.example';
    const count = (): number => logged(p).length;

    await t.test('ten links of one page, whatever their sites, and then those of another', async () => {
      forget(p);
      for (let i = 0; i < 5; i++) assert.equal(await go(`${page}/${i}`, page), 'allow');
      for (let i = 0; i < 3; i++)
        assert.equal(await go(`https://b${i}.evil.example/`, page, 'site'), 'allow');
      // A page is one source with `www.` and without.
      for (const x of ['x', 'y'])
        assert.equal(await go(`https://${x}.example/`, 'https://www.links.example'), 'allow');
      for (const url of [`${page}/0`, 'https://new.example/'])
        assert.equal(await go(url, page), 'tight.learned_source', url);
      assert.equal(await go('https://b3.evil.example/', page, 'site'), 'tight.learned_source');
      assert.equal(await go('https://new.example/', 'https://other.example'), 'allow');
    });

    await t.test('links of one mail to 26 hosts stop at ten', async () => {
      forget(p);
      const answers: string[] = [];
      for (const x of 'abcdefghijklmnopqrstuvwxyz')
        answers.push(await go(`https://${x}.example/`, 'mail:m-1'));
      assert.deepEqual(
        answers,
        answers.map((_, i) => (i < 10 ? 'allow' : 'tight.learned_source')),
      );
      assert.equal(answers.length, 26);
      assert.equal(await go('https://k.example/', 'mail:m-2'), 'allow');
    });

    await t.test(
      'a source that nobody stated, or that is none, is one with all others of that kind',
      async () => {
        forget(p);
        const odd = [undefined, 'unknown', '', ' ', 'a b', 'a\n', 'x'.repeat(513), 7 as unknown as string];
        for (let i = 0; i < 10; i++) assert.equal(await go(`https://s${i}.example/`, odd[i % 8]), 'allow');
        for (const from of odd) assert.equal(await go('https://new.example/', from), 'tight.learned_source');
        // What the tool says of the owner is no proof, so it is a source like another.
        for (let i = 0; i < 10; i++) assert.equal(await go(`https://s${i}.example/`, 'owner'), 'allow');
        assert.equal(await go('https://new.example/', 'owner'), 'tight.learned_source');
      },
    );

    await t.test('forty results of the search, and a hundred of all sources', async () => {
      forget(p);
      for (let i = 0; i < 40; i++)
        assert.equal(await go(`https://r${i}.example/a`, 'search'), 'allow', `${i}`);
      for (let i = 0; i < 60; i++)
        assert.equal(await go(`https://l${i}.example/`, `https://p${i % 6}.example`), 'allow', `${i}`);
      assert.equal(count(), 100);
      for (const from of ['search', 'https://new.example', 'https://p1.example', undefined])
        assert.equal(await go('https://new.example/', from), 'tight.learned_run', from);
      // The owner chose this one, so nobody else's text did. Nothing composed goes there.
      assert.equal(await go(`${NAMED}/${a(40)}`, 'https://p1.example'), 'allow');
      assert.equal(await go(`${NAMED}/`, undefined, 'site'), 'allow');
      assert.equal(await go(`${NAMED}/a`, undefined, 'site'), 'tight.use_search');
      assert.equal(count(), 100);
    });

    await t.test('a child counts with its parent, both ways', async () => {
      forget(p);
      const child = childOf(p, w.run);
      const below = async (url: string, from: string): Promise<string> =>
        said(await p.judge({ run: child }, open(url, { given: 'unchanged', from }), { labels: BOTH }));
      for (let i = 0; i < 6; i++) assert.equal(await go(`${page}/${i}`, page), 'allow');
      for (let i = 6; i < 10; i++) assert.equal(await below(`${page}/${i}`, page), 'allow');
      assert.equal(await below(`${page}/10`, page), 'tight.learned_source');
      assert.equal(await go(`${page}/10`, page), 'tight.learned_source');
      for (let i = 0; i < 90; i++) assert.equal(await below(`https://r${i}.example/`, 'search'), 'allow');
      assert.equal(await go('https://new.example/', 'search'), 'tight.learned_run');
      assert.equal(await below('https://new.example/', 'search'), 'tight.learned_run');
    });

    await t.test('each refusal tells the model which limit it met', async () => {
      const refusal = async (url: string, from: string, given: 'unchanged' | 'site' = 'unchanged') => {
        const d = await judge(open(url, { given, from }), BOTH);
        assert.equal(p.port('policy').refusalCode(d), 'use_search');
        return p.port('policy').refusalText(d) ?? '';
      };
      forget(p);
      assert.match(await refusal(`${page}/a`, page, 'site'), /^You wrote or changed this address/);
      for (let i = 0; i < 10; i++) await go(`${page}/${i}`, page);
      assert.match(await refusal(`${page}/a`, page), /^This task has opened 10 links of this one source/);
      for (let i = 0; i < 90; i++) await go(`https://r${i}.example/`, 'search');
      assert.match(await refusal(`${page}/a`, page), /^This task has opened 100 links/);
      assert.equal(p.port('policy').refusalText(await judge(open(`${NAMED}/`), BOTH)), null);
    });

    // Without both flags nothing is counted, and another run of the owner begins again.
    const before = count();
    for (const labels of [TAINTED, PRIVATE])
      assert.equal(said(await judge(open('https://new.example/', { given: 'unchanged' }), labels)), 'allow');
    assert.equal(count(), before);
    await w.end();
    const next = await p.atWork();
    const again = open('https://new.example/', { given: 'unchanged', from: page });
    assert.equal((await p.judge(next.ctx, again, { labels: BOTH })).answer, 'allow');
    assert.deepEqual([p.cards('approval'), p.events('approval.requested')], [[], []]);
  });

  await t.test('512 for a run and its children, by site', async (t) => {
    const { p, judge, w } = await named(t, 'Look at shop.example and https://news.example/today');
    const go = async (call: Call): Promise<string> => said(await judge(call, TAINTED));
    for (let i = 0; i < 4; i++) assert.equal(await go(open(`${NAMED}/${a(128)}`)), 'allow');
    assert.equal(await go(open(`${NAMED}/a`)), 'tight.use_search');
    assert.equal(await go(open(`${NAMED}/`)), 'allow', 'nothing is told by it');
    assert.equal(await go(open(`${NAMED}/${a(200)}`, { given: 'unchanged' })), 'allow');
    assert.equal(await go(typeInto(NAMED, 'a')), 'ask', 'what is typed counts there too');
    // Another site of the owner has its own count, and all others have one together.
    assert.equal(await go(open(`https://news.example/${a(128)}`)), 'allow');
    for (let i = 0; i < 32; i++)
      assert.equal(await go(open(`https://e${i}.example/${a(16)}`, { given: 'site' })), 'allow');
    assert.equal(await go(open('https://last.example/a', { given: 'site' })), 'tight.use_search');
    // A child begins with what its parent has left.
    const child = childOf(p, w.run);
    const below = async (url: string): Promise<string> =>
      said(await p.judge({ run: child }, open(url), { labels: TAINTED }));
    assert.equal(await below(`${NAMED}/a`), 'tight.use_search');
    assert.equal(await below(`https://news.example/${a(128)}`), 'allow', 'named where the task began');
  });

  await t.test('the second judgement does not count an action twice', async (t) => {
    const x = await named(t, 'Look at shop.example for me');
    const { p, w, judge } = x;
    p.labels.add(undefined as never, w.run.threadId, TAINTED, 'stp_1');
    const subject = { kind: 'site', origin: NAMED } as const;
    p.grant({ tool: 'fixture_open', operation: 'open', subject, coversTainted: true });
    for (let i = 0; i < 3; i++) await judge(open(`${NAMED}/${a(128)}`), TAINTED);
    const last = await p.act(w.ctx, open(`${NAMED}/${a(128)}`, { effect: 'external_effect' }));
    assert.equal(last.action?.state, 'confirmed');
    assert.deepEqual(
      logged(p).map(([, , n]) => n),
      [128, 128, 128, 128],
    );
    // It keeps the place that it took, whatever is judged before it goes.
    forget(p);
    const held = await p.propose(w.ctx, open(`${NAMED}/${a(100)}`, { effect: 'external_effect' }));
    const others: string[] = [];
    for (const n of [128, 128, 128, 128, 28])
      others.push((await judge(open(`${NAMED}/${a(n)}`), TAINTED)).answer);
    assert.deepEqual(others, ['allow', 'allow', 'allow', 'block', 'allow']);
    assert.equal((await p.send(w.ctx, held.action?.id ?? '')).state, 'confirmed');
  });

  await t.test('it is logged by site and number, and never by its text', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    const secret = 'zebra-crossing';
    await judge(open(`${NAMED}/${secret}`), TAINTED);
    await judge(open(`https://${secret}.evil.example/`), TAINTED);
    await judge(open(`https://${secret}.${secret}.evil.example/`), TAINTED);
    await judge(open(`https://given.example/${secret}`, { given: 'site' }), TAINTED);
    await judge(typeInto(NAMED, secret), TAINTED);
    await judge(open(`${NAMED}/${secret}`), PRIVATE);
    await judge(open(`${NAMED}/${secret}`), NO_LABELS);
    const here = { origin: NAMED, how: 'named', characters: 14 };
    const below = { origin: 'https://*.evil.example', how: 'made_up', characters: 14 };
    const given = { origin: 'https://given.example', how: 'given', characters: 14 };
    const rows = p.auditRows('decision').map((x) => x.body['outward'] ?? null);
    assert.deepEqual(rows, [[here], [below], [{ ...below, characters: 29 }], [given], [here], [here], null]);
    // Only what went out counts for the run.
    assert.deepEqual(logged(p), [
      [NAMED, 'named', 14],
      ['https://given.example', 'given', 14],
      [NAMED, 'named', 14],
    ]);
    const everything = p.read((r) => [
      ...r.prepare('SELECT * FROM outward_text').all(),
      ...r.prepare('SELECT * FROM audit_log').all(),
      ...r.prepare('SELECT * FROM policy_log').all(),
    ]);
    assert.ok(!JSON.stringify(everything).includes(secret));
  });
});

test('place.kept: in a talk that holds what lies around the owner, they see what the bot wrote itself', async (t) => {
  const AROUND: Labels = { ...BOTH, privateSources: ['owner_place'] };
  const WITH_MAIL: Labels = { ...BOTH, privateSources: ['mail:box', 'owner_place'] };
  const { p, judge } = await named(t, 'Look at shop.example for me');
  for (const mode of ['ask', 'run_everything'])
    for (const more of [{}, reader]) {
      forget(p);
      const at = (url: string, given: 'unchanged' | 'site' | 'none', labels = AROUND) =>
        judge(open(url, { given, ...more }), labels, { mode });
      for (const given of ['site', 'none'] as const) {
        const d = await at(`${OTHER}/${a(5)}`, given);
        assert.deepEqual([d.answer, ruleIds(d).at(-1), d.choices], ['ask', 'tight.place', ['once', 'deny']]);
      }
      assert.equal(said(await at(`${OTHER}/${a(5)}`, 'unchanged')), 'allow', 'as a source gave it');
      assert.equal(said(await at(`${OTHER}/`, 'site')), 'allow', 'nothing in it is of the bot');
      assert.equal(said(await at(`${NAMED}/${a(128)}`, 'none')), 'allow', 'the owner named that site');
      assert.equal(said(await at(`${NAMED}/${a(129)}`, 'none')), 'ask');
      assert.equal(said(await at(`${NAMED}/${a(5)}`, 'none', WITH_MAIL)), 'ask');
    }

  const search = (more: Partial<Call>): Call => ({
    ...{ ...read(), tool: 'fixture_search', operation: 'search', target: { query: 'x' } },
    ...{ sink: { kind: 'listed_search', names: 'a search provider', query: 'x' }, ...more },
  });
  for (const mode of ['ask', 'run_everything']) {
    assert.equal((await judge(search({ tellsPlace: false }), AROUND, { mode })).answer, 'allow');
    for (const more of [{ tellsPlace: true }, {}]) {
      const d = await judge(search(more), AROUND, { mode });
      assert.deepEqual([d.answer, ruleIds(d).at(-1), d.choices], ['ask', 'tight.place', ['once', 'deny']]);
      assert.equal(
        (await judge(search(more), BOTH, { mode })).answer,
        'allow',
        'any other search never asks',
      );
    }
  }
});

test('address.named', async (t) => {
  const url = `${NAMED}/${a(100)}`;
  const go = async (x: Awaited<ReturnType<typeof table>>, of = url): Promise<string> =>
    said(await x.judge(open(of), TAINTED));
  const [yes, no] = ['allow', 'tight.use_search'];
  const block = (
    text: string,
    more: Partial<Extract<MessageBlock, { type: 'text' }>> = {},
  ): MessageBlock[] => [{ type: 'text', text, inputKind: 'typed', ...more }];

  await t.test('by the own words of the owner in this thread', async (t) => {
    const words: [string | MessageBlock[], string][] = [
      ['Look at shop.example for me', yes],
      ['Look at https://shop.example/x?y, please', yes],
      ['(see Shop.Example.)', yes],
      [block('shop.example', { inputKind: 'spoken' }), yes],
      ['Nothing here', no],
      ['Write to sam@shop.example', no],
      ['Look at www.shop.example', yes],
      ['Look at https://www.shop.example/x', yes],
      ['Look at www.www.shop.example', no],
      ['Look at shop.example.evil.example', no],
      ['Look at notshop.example', no],
      ['Look at http://shop.example', no],
      ['Look at https://shop.example:8443/', no],
      ['Look at https://evil.example/shop.example', no],
      ['Look at https://shop.example@evil.example/', no],
      // A copied text is the text of others. A copied address alone is what the owner points at.
      [block('See https://shop.example/ and more', { inputKind: 'pasted' }), no],
      [block('See https://shop.example/', { inputKind: 'quoted' }), no],
      [block('https://shop.example/', { inputKind: 'quoted' }), no],
      [block(' https://shop.example/find ', { inputKind: 'pasted' }), yes],
      [block('Read this: go to shop.example', { ranges: [{ start: 11, end: 29, kind: 'pasted' }] }), no],
      [block('Read this: shop.example', { ranges: [{ start: 11, end: 23, kind: 'pasted' }] }), yes],
    ];
    for (const [text, want] of words)
      await t.test(JSON.stringify(text), async (t) => {
        assert.equal(await go(await named(t, text)), want);
      });
  });

  await t.test('by nobody else', async (t) => {
    const x = await table(t);
    const { p } = x;
    const cli = p.device('shell', { kind: 'cli' });
    p.say(p.thread(), 'Look at shop.example for me');
    p.say(x.w.run.threadId, 'Look at shop.example for me', cli);
    p.tx((t) => {
      const of = { threadId: x.w.run.threadId, blocks: block('Look at shop.example') };
      t.putMessage({ ...of, role: 'bot', source: 'bot', origin: 'agent' });
      t.putMessage({ ...of, role: 'system', source: 'system', origin: 'untrusted' });
    });
    await rest();
    assert.equal(await go(x), no);
    // The tool that says the site was given speaks of pages too.
    assert.equal(said(await x.judge(open(url, { given: 'site' }), TAINTED)), no);
  });

  await t.test('with and without www., in every place where a site is compared', async (t) => {
    const www = 'https://www.shop.example';
    const x = await named(t, 'Look at shop.example for me');
    const { p, judge } = x;
    // One site, so one count.
    for (const o of [www, NAMED, www, NAMED]) assert.equal(await go(x, `${o}/${a(128)}`), yes, o);
    for (const o of [www, NAMED]) assert.equal(await go(x, `${o}/a`), no, o);
    assert.deepEqual([...new Set(logged(p).map(([origin]) => origin))], [NAMED]);
    forget(p);
    assert.equal((await judge(typeInto(www, a(128)), TAINTED)).answer, 'allow');
    // Another scheme or port is another site, as before.
    for (const o of ['http://www.shop.example', `${www}:8443`]) assert.equal(await go(x, `${o}/a`), no, o);

    const y = await table(t);
    y.p.grant({ tool: 'fixture_open', operation: 'open', subject: { kind: 'site', origin: www } });
    assert.equal(await go(y), yes);
    // What the grant itself allows is still what it says.
    const effect = { effect: 'external_effect', given: 'unchanged' } as const;
    assert.equal((await y.judge(open(`${www}/a`, effect))).answer, 'allow');
    assert.equal((await y.judge(open(`${NAMED}/a`, effect))).answer, 'ask');
  });

  await t.test('a name without an address only when it reads as a site', () => {
    const sites = (text: string): string[] => [...sitesIn({ type: 'text', text, inputKind: 'typed' })];
    const words: [string, string[]][] = [
      ['Summarise readme.md and report.zip, e.g. the totals. Then main.py, run.sh and lib.rs', []],
      ['I am done.Thanks for that', []],
      [
        'Compare shop.example, kiosk.de, https://readme.md and www.report.zip',
        [...['https://shop.example', 'https://kiosk.de', 'https://readme.md', 'https://report.zip']],
      ],
      ['The page main.py/docs and news.org:8443', ['https://main.py', 'https://news.org:8443']],
    ];
    for (const [text, want] of words) assert.deepEqual(sites(text), want, text);
  });

  await t.test('by connecting it, for the bots of that space', async (t) => {
    const x = await table(t);
    const { p } = x;
    const connect = (id: string, space: string, state: string, url: string | null): void =>
      p.tx(
        (t) =>
          void t
            .prepare(
              `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config, created_at)
             VALUES (?, ?, 'site', 'A site', ?, ?, 0, 1, 1, 1, '{}', 0)`,
            )
            .run([accountId(id), space, url, state]),
      );
    connect('one', 'personal', 'ok', `${NAMED}/`);
    connect('two', 'work', 'needs_sign_in', `${NAMED}/`);
    connect('three', 'work', 'ok', null);
    assert.equal(await go(x), no);
    connect('four', 'work', 'ok', 'https://www.shop.example/');
    assert.equal(await go(x), yes);
  });

  await t.test('by a standing grant that is in force and signed', async (t) => {
    const x = await table(t);
    const { p } = x;
    const site = { kind: 'site', origin: NAMED } as const;
    const grant = (o: Partial<Parameters<PolicyTest['grant']>[0]> = {}): string =>
      p.grant({ tool: 'fixture_open', operation: 'open', subject: site, ...o });
    const wrong = [
      grant({ bot: 'other' }),
      grant({ space: 'personal' }),
      grant({ subject: { ...site, origin: OTHER } }),
      grant({ notAfter: p.clock.now() }),
      grant({ epoch: 0 }),
      grant({ scope: 'task', runId: x.w.run.id }),
    ];
    assert.equal(await go(x), no);
    const id = grant();
    assert.equal(await go(x), yes);
    p.tx((t) => p.port('grants').suspend(t, id, 'test'));
    assert.equal(await go(x), no);
    assert.equal(wrong.length, 6);
  });
});

test('typed.text', async (t) => {
  await t.test('the four contexts by length', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    for (const origin of [NAMED, OTHER])
      for (const n of [16, 17, 128, 129, 1900])
        for (const [context, labels] of Object.entries({ NO_LABELS, PRIVATE, TAINTED, BOTH })) {
          forget(p);
          const d = await judge(typeInto(origin, a(n)), labels, { mode: 'run_everything' });
          const row = `${origin} ${n} ${context}`;
          const over = context === 'TAINTED' && n > (origin === NAMED ? 128 : 16);
          assert.equal(d.answer, context === 'BOTH' || over ? 'ask' : 'allow', row);
          if (!over) continue;
          assert.deepEqual([ruleIds(d).at(-1), d.choices], ['tight.typed', ['once', 'never', 'deny']], row);
        }
  });

  await t.test('what the tool states must be what it does', async (t) => {
    const { judge } = await named(t, 'Look at shop.example for me');
    // The signature covers the target, so the page is named there.
    const elsewhere = typeInto(NAMED, 'a', { typed: { origin: OTHER, text: 'a' } });
    assert.equal(said(await judge(elsewhere, TAINTED)), 'hard.error');
    const path = typeInto(`${NAMED}/find`, 'a');
    assert.equal((await judge(path, TAINTED)).answer, 'ask', 'that is no origin');
  });

  await t.test('what was planned before a page was read is the order of the owner', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    for (const labels of [NO_LABELS, PRIVATE, TAINTED, BOTH]) {
      const planned = typeInto(OTHER, a(1900), {
        typed: { origin: OTHER, text: a(1900), planned: true },
      });
      assert.equal((await judge(planned, labels, { mode: 'run_everything' })).answer, 'allow');
    }
    assert.deepEqual(logged(p), [], 'and it takes nothing from the limits of what was not');
  });

  await t.test(
    'what a bot words under a signature has no limit, and what is private in it is asked for',
    async (t) => {
      const { p, judge } = await named(t, 'Look at shop.example for me');
      for (const [labels, answer] of [
        [NO_LABELS, 'allow'],
        [PRIVATE, 'allow'],
        [TAINTED, 'allow'],
        [BOTH, 'ask'],
      ] as const) {
        const worded = typeInto(OTHER, a(1900), { typed: { origin: OTHER, text: a(1900), worded: true } });
        const d = await judge(worded, labels, { mode: 'run_everything' });
        assert.equal(d.answer, answer);
        if (answer === 'ask') assert.equal(ruleIds(d).at(-1), 'tight.disclosure');
      }
      assert.deepEqual(logged(p), []);
    },
  );

  await t.test('a tool that states nothing counts as too much', async (t) => {
    const { p, judge } = await named(t, 'Look at shop.example for me');
    const silent = typeInto(NAMED, 'a');
    delete silent.typed;
    assert.deepEqual(ruleIds(await judge(silent, TAINTED)).at(-1), 'tight.typed');
    const d = await judge(silent, BOTH);
    assert.deepEqual([d.answer, ruleIds(d).at(-1)], ['ask', 'tight.disclosure']);
    assert.equal((await judge(silent)).answer, 'allow');
    assert.deepEqual(logged(p), []);
  });

  await t.test('one yes answers for this site in this task', async (t) => {
    const x = await table(t);
    const { p, w, judge } = x;
    p.labels.add(undefined as never, w.run.threadId, TAINTED, 'stp_1');
    const form = 'https://form.example';
    const asked = await p.propose(w.ctx, typeInto(form, a(40)));
    const id = asked.action?.id ?? '';
    const { body } = p.card(id);
    assert.match(body.disclosure ?? '', /^Use this site for this task: "https:\/\/form\.example"/);
    const answer = async (n: number, origin = form): Promise<string> =>
      (await judge(typeInto(origin, a(n)), TAINTED)).answer;
    assert.equal(await answer(17), 'ask', 'nobody has answered yet');
    p.decide(id, 'once');
    // A form is longer than an address, and the owner has said that it may be filled in.
    for (const n of [128, 129, 1900, 1900]) assert.equal(await answer(n), 'allow', String(n));
    assert.equal(await answer(200, 'https://www.form.example'), 'allow');
    assert.equal(await answer(17, 'https://other.example'), 'ask');
    // An address there has the limits of a site that the owner named, and its own count.
    const page = async (n: number): Promise<string> => said(await judge(open(`${form}/${a(n)}`), TAINTED));
    assert.deepEqual([await page(128), await page(129)], ['allow', 'tight.use_search']);
    // It is one of this task, and as good as its signature.
    const next = await p.atWork();
    assert.equal((await p.judge(next.ctx, typeInto(form, a(17)), { labels: TAINTED })).answer, 'ask');
    p.tx((t) =>
      t.prepare("UPDATE approval_keys SET state = 'retired' WHERE key_id = ?").run([p.phone.keyId]),
    );
    assert.equal(await answer(17), 'ask');
  });

  await t.test('a no is remembered for this site in this task', async (t) => {
    const { p, w, judge } = await table(t);
    p.labels.add(undefined as never, w.run.threadId, TAINTED, 'stp_1');
    const form = 'https://form.example';
    const id = (await p.propose(w.ctx, typeInto(form, a(40)))).action?.id ?? '';
    p.decide(id, 'deny');
    const type = async (n: number, origin = form): Promise<string> =>
      said(await judge(typeInto(origin, a(n)), TAINTED));
    assert.equal(await type(17), 'tight.typed_refused');
    assert.equal(await type(17, 'https://www.form.example'), 'tight.typed_refused');
    assert.equal(await type(16), 'allow', 'what needs no answer needs none now');
    assert.equal(await type(17, 'https://other.example'), 'ask');
    assert.equal(p.cards('approval').length, 1);
    const next = await p.atWork();
    assert.equal((await p.judge(next.ctx, typeInto(form, a(17)), { labels: TAINTED })).answer, 'ask');
  });
});
