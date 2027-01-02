import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HealthComponent, JsonObject, View } from '@xinu/proto';
import { openPeriods } from '../../src/engine/periods.ts';
import { dayOf, ownerZone } from '../../src/engine/zone.ts';
import type { Host } from '../../src/host.ts';
import { ANTIGRAVITY } from '../../src/runtime/antigravity-plan/open.ts';
import { argsFault } from '../../src/tools/schema.ts';
import { viewsModule } from '../../src/views/module.ts';
import { amountText, answered } from '../../src/views/source-query.ts';
import { type Read, type SourceContext, viewSources } from '../../src/views/source-registry.ts';
import { phone } from '../support/engine-start.ts';
import { profileOf } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { until } from '../support/model-lab.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { sends } from './lab.ts';

/** `sources.own_space` (L25a, rule 54): usage, health and what waits, for the space of the view and those who see it. */

const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'Boathouse at quokkatown';
const DOLLAR = 1_000_000;
type StateSource = 'usage' | 'health' | 'waiting';

interface Lab {
  x: MemoryTest;
  rows: HealthComponent[];
  /** What the view of this conversation gets of a source. */
  reads: (name: StateSource, threadId: string, query?: JsonObject) => Promise<Read>;
  /** The values of its rows, in the order of its fields. */
  cells: (name: StateSource, threadId: string, query?: JsonObject) => Promise<unknown[][]>;
  /** A finished run that has cost so much. */
  spends: (
    threadId: string,
    micro: number,
    o?: { provider?: string; at?: number; estimated?: boolean },
  ) => string;
  touched: (name: StateSource, event: JsonObject, space?: string) => boolean | undefined;
}

async function lab(t: TestContext, extend?: (h: Host) => void): Promise<Lab> {
  const rows: HealthComponent[] = [];
  const x = await memoryStart(t, {
    modules: [viewsModule()],
    extend(h) {
      h.provide('healthParts', { also: () => undefined, components: () => rows, dates: () => [] });
      extend?.(h);
    },
  });
  for (const bot of ['ada', 'cleo']) x.bot(bot);
  x.bot('pip', ['personal']);
  const sourceOf = (name: StateSource) => viewSources.get(name) ?? assert.fail(`${name} is not registered`);
  const contextOf = (threadId: string): SourceContext => {
    const now = x.clock.now();
    const { zone, thread } = x.store.readTx((r) => ({
      zone: ownerZone(r),
      thread: r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]),
    }));
    const about = { bot: String(thread?.['bot']), space: String(thread?.['space']) };
    const call = { ...about, threadId } as unknown as SourceContext['call'];
    return { host: x.h, ...about, now, zone, today: dayOf(now, zone).name, call };
  };
  const reads: Lab['reads'] = async (name, threadId, query = {}) => {
    const source = sourceOf(name);
    assert.equal(argsFault(source.schema, query), null);
    const read = await source.read(query, contextOf(threadId));
    return read !== null && 'rows' in read ? read : assert.fail(JSON.stringify(read));
  };
  let n = 0;
  return {
    ...{ x, rows, reads },
    async cells(name, threadId, query = {}) {
      const { rows: all, fields } = answered(
        await reads(name, threadId, query),
        query,
        contextOf(threadId).today,
      );
      return all.map(({ cells }) => fields.map((f) => cells[f]));
    },
    spends(threadId, micro, { provider = 'one', at = x.clock.now(), estimated = false } = {}) {
      const id = x.e.newId('run');
      x.tx((tx) => {
        tx.prepare(
          `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
             spent_micro, generation, ended_at, created_at)
           SELECT ?1, ?1, id, bot, space, 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, ?3, ?3
           FROM threads WHERE id = ?2`,
        ).run([id, threadId, at]);
        tx.prepare(
          `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, provider, model,
             input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated, created_at)
           SELECT ?1, id, ?2, 1, 'none', bot, space, source, ?3, 'large', 100, 0, 0, 10, '{}', 400, ?4, ?5, ?6
           FROM runs WHERE id = ?7`,
        ).run([`use_${++n}`, x.e.newId('stp'), provider, micro, estimated ? 1 : 0, at, id]);
      });
      return id;
    },
    touched: (name, event, space = 'work') => sourceOf(name).touches?.({}, event, { bot: 'primary', space }),
  };
}

test('sources.own_space: money is of the space of the view and of those who may see it', async (t) => {
  const { x, reads, cells, spends, touched } = await lab(t);
  const [ada, cleo] = [x.chat({ bot: 'ada' }), x.chat({ bot: 'cleo' })];
  const hidden = x.chat({ bot: 'cleo', privateTo: DEVICE });
  const other = x.chat({ bot: 'cleo', privateTo: 'dev_01JZ0000000000000000000009' });
  const personal = x.chat({ bot: 'pip', space: 'personal' });
  const own = spends(ada, DOLLAR);
  spends(ada, DOLLAR / 4, { estimated: true });
  spends(ada, 7 * DOLLAR, { at: x.clock.now() - 40 * DAY });
  const secret = spends(hidden, 2 * DOLLAR, { provider: 'two' });
  spends(other, 16 * DOLLAR, { provider: 'four' });
  const elsewhere = spends(personal, 32 * DOLLAR, { provider: 'three' });
  const purged = spends(cleo, 64 * DOLLAR, { provider: 'five' });
  x.tx((tx) => tx.prepare('DELETE FROM runs WHERE id = ?').run([purged]));

  const { today } = x.store.readTx((r) => ({ today: dayOf(x.clock.now(), ownerZone(r)).name }));
  assert.deepEqual(await cells('usage', ada), [[today, 'Ada', 'one', '1.25 USD', true]]);
  assert.deepEqual(await cells('usage', ada, { show: 'bots' }), [['Ada', '1.25 USD', true]]);
  assert.deepEqual(await cells('usage', ada, { show: 'providers', days: 7 }), [['one', '1.25 USD', true]]);
  assert.deepEqual(await cells('usage', personal, { show: 'bots' }), [['Pip', '32 USD', false]]);
  // On the device of a private conversation its own money counts too, and that of another device does not.
  assert.deepEqual(await cells('usage', hidden, { show: 'bots', days: 1 }), [
    ['Cleo', '2 USD', false],
    ['Ada', '1.25 USD', true],
  ]);
  const [sum] = await cells('usage', ada, { by: 'day', sum: ['cost'], since: 1 });
  assert.deepEqual(sum?.slice(1), [today, 1, '1.25 USD'], 'the query adds it up, and no model does');
  for (const since of ['year', 32])
    await assert.rejects(
      reads('usage', ada, { since }),
      /the days go back 31/,
      'never a part as if it were all',
    );

  const { labels } = await reads('usage', ada);
  assert.deepEqual(labels, { spaces: ['work'], private: true, untrusted: false, privateSources: ['usage'] });

  assert.equal(touched('usage', { runId: own }), true);
  assert.equal(touched('usage', { runId: own }, 'personal'), false);
  for (const runId of [secret, elsewhere, purged]) assert.equal(touched('usage', { runId }), false);
});

test('sources.own_space: the money of a removed bot stays, and its name does not', async (t) => {
  const { x, reads, cells, spends } = await lab(t);
  const [ada, cleo] = [x.chat({ bot: 'ada' }), x.chat({ bot: 'cleo' })];
  spends(cleo, 3 * DOLLAR);
  assert.deepEqual(await cells('usage', ada, { show: 'bots' }), [['Cleo', '3 USD', false]]);
  x.put({ 'bots/cleo/BOT.yaml': null });
  assert.deepEqual(await cells('usage', ada, { show: 'bots' }), [['A removed bot', '3 USD', false]]);
  for (const show of ['days', 'bots', 'limits'])
    assert.doesNotMatch(JSON.stringify(await reads('usage', ada, { show })), /cleo/i);
});

test('sources.own_space: what is left under a limit is told only when all of it was spent here', async (t) => {
  const { x, cells, spends } = await lab(t);
  const [ada, hidden] = [x.chat({ bot: 'ada' }), x.chat({ bot: 'cleo', privateTo: DEVICE })];
  const personal = x.chat({ bot: 'pip', space: 'personal' });
  x.limit('bot_day:ada', 5);
  x.limit('bot_day:pip', 6);
  const limit = async (thread: string, name: string): Promise<unknown[] | undefined> =>
    (await cells('usage', thread, { show: 'limits' })).find(([l]) => l === name);
  spends(ada, DOLLAR);
  assert.deepEqual((await limit(ada, 'Today'))?.slice(1, 5), ['100 USD', '1 USD', '0 USD', '99 USD']);
  assert.deepEqual((await limit(ada, 'Ada, today'))?.slice(1, 5), ['5 USD', '1 USD', '0 USD', '4 USD']);
  assert.equal(await limit(ada, 'Pip, today'), undefined, 'a bot of another space has no line');

  spends(hidden, DOLLAR);
  assert.deepEqual(await limit(ada, 'Today'), ['Today', '100 USD', null, null, null, null]);
  assert.equal((await limit(hidden, 'Today'))?.[4], '98 USD');
  assert.equal((await limit(ada, 'Ada, today'))?.[4], '4 USD', 'nobody else spends under this one');

  spends(personal, DOLLAR);
  for (const thread of [ada, hidden, personal])
    assert.deepEqual(await limit(thread, 'Today'), ['Today', '100 USD', null, null, null, null]);
});

test('sources.own_space: what the accounts of the models have left is told of those that the space may use', async (t) => {
  const asked: unknown[] = [];
  const at = Date.UTC(2031, 4, 6, 23, 0);
  const { x, cells } = await lab(t, (h) =>
    h.provide('accountPool', {
      ...{ summary: () => '', news: () => '', held: () => null },
      pick: () => ({ no: { why: 'none', message: '' } }),
      accounts: (_, o) => {
        asked.push(o?.space);
        const used = { requests: 3, inputTokens: 10, outputTokens: 5, costMicro: 0 };
        return [
          {
            ...{ id: 'acc_1', label: 'Claude Personal', provider: 'one', company: 'Claude' },
            ...{ runtime: 'claude', status: 'exhausted', leftPct: 0, resetsAt: at, role: 'backup', used },
          },
        ];
      },
    }),
  );
  const [row] = await cells('usage', x.chat({ bot: 'ada' }), { show: 'accounts' });
  assert.deepEqual(asked, ['work']);
  assert.deepEqual(row?.slice(0, 3), ['Claude Personal', 'Claude', 'exhausted']);
  assert.match(String(row?.[3]), /^at its limit, back in /);
  assert.deepEqual(row?.slice(4, 6), [0, false]);
  assert.match(String(row?.[6]), /^2031-05-0[67]T\d\d:\d\d$/, 'a time as the clock of the owner shows it');
  assert.deepEqual(row?.slice(7), [null, 3, '0 USD']);
});

test('sources.own_space: after a change of the time zone the money stands under the day in which it counts', async (t) => {
  const { x, cells, spends } = await lab(t);
  phone(x, 'UTC');
  const ada = x.chat({ bot: 'ada' });
  const { name } = x.tx((tx) => openPeriods(tx, x.clock.now(), true).day);
  spends(ada, DOLLAR);
  // There it is one in the morning of the next day.
  await x.clock.advance(3 * 60 * 60 * 1000);
  phone(x, 'Pacific/Kiritimati');
  assert.notEqual(
    x.store.readTx((r) => dayOf(x.clock.now(), ownerZone(r)).name),
    name,
  );
  assert.deepEqual(await cells('usage', ada), [[name, 'Ada', 'one', '1 USD', false]]);
  assert.deepEqual(await cells('usage', ada, { show: 'bots', days: 1 }), [['Ada', '1 USD', false]]);
  const today = (await cells('usage', ada, { show: 'limits' })).find(([limit]) => limit === 'Today');
  assert.deepEqual(today?.slice(1, 5), ['100 USD', '1 USD', '0 USD', '99 USD']);
});

test('sources.own_space: what waits is a number by kind and bot, and never a word of it', async (t) => {
  const automations = ['brief', 'home', 'gone'].map((slug) => ({
    ...{ kind: 'automation', bot: 'ada', slug, name: SECRET, text: SECRET, since: 1 },
  }));
  const { x, reads, cells, touched } = await lab(t, (h) => h.provide('inboxItems', () => automations));
  const [ada, cleo, away] = [x.chat({ bot: 'ada' }), x.chat({ bot: 'cleo' }), x.chat({ bot: 'ada' })];
  const hidden = x.chat({ bot: 'cleo', privateTo: DEVICE });
  const personal = x.chat({ bot: 'pip', space: 'personal' });
  const notice = (threadId: string): string =>
    x.tx((tx) =>
      tx.putCard({
        ...{ kind: 'notice', threadId, createdBy: 'engine', labels: NO_LABELS },
        body: { code: 'long_work_waits', actions: ['go_on', 'stop_here'], text: SECRET },
      }),
    );
  const proposal = (source: JsonObject): string => {
    const id = x.e.newId('prp');
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, wanted_count, state, created_at)
           VALUES (?, 'home_edit', 'owner/PROFILE.md', ?, 'agent', ?, 0, 1, 'open', ?)`,
        )
        .run([id, `+${SECRET}`, JSON.stringify(source), x.clock.now()]),
    );
    return id;
  };
  // The third of them was removed, and has no row any more.
  for (const [slug, space] of [['brief', 'work'] as const, ['home', 'personal'] as const])
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count,
             failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
           VALUES ('ada', ?, '', 1, 0, 'normal', 'user', 0, 0, 0, '[]', ?, 0, 0, 1)`,
        )
        .run([slug, space]),
    );
  const [first, answeredOne] = [notice(ada), notice(ada), notice(ada)];
  x.tx((tx) => tx.updateCard(answeredOne, { state: 'dismissed' }));
  notice(away);
  x.tx((tx) => tx.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([away]));
  const [secret, elsewhere] = [notice(hidden), notice(personal)];
  const asked = proposal({ bot: 'cleo', threadId: cleo });
  const unasked = proposal({ bot: 'cleo' });
  const [theirs, foreign] = [
    proposal({ bot: 'cleo', threadId: hidden }),
    proposal({ bot: 'pip', threadId: personal }),
  ];

  const shared = [
    ['Notices', 'Ada', 2],
    ['Proposals', 'Cleo', 1],
    ['Automations', 'Ada', 1],
  ];
  assert.deepEqual(await cells('waiting', ada), shared);
  assert.deepEqual(await cells('waiting', hidden), [
    ['Notices', 'Ada', 2],
    ['Notices', 'Cleo', 1],
    ['Proposals', 'Cleo', 2],
    ['Automations', 'Ada', 1],
  ]);
  for (const thread of [ada, hidden, personal])
    assert.doesNotMatch(JSON.stringify(await reads('waiting', thread)), /quokkatown|A thread|PROFILE/);

  const card = (id: string): JsonObject => {
    const [event] = x
      .events('card.created')
      .filter((e) => (e['card'] as JsonObject | undefined)?.['id'] === id);
    return event ?? assert.fail(id);
  };
  assert.equal(touched('waiting', card(first)), true);
  for (const id of [secret, elsewhere]) assert.equal(touched('waiting', card(id)), false);
  // A call waits for a signature and then no more, and both are the same open card.
  for (const step of ['sheet', 'checking']) {
    const call = { ...(card(first)['card'] as JsonObject), kind: 'call', body: { step } };
    assert.equal(touched('waiting', { card: call }), true, step);
  }
  assert.equal(touched('waiting', { proposal: { id: asked } }), true);
  for (const id of [unasked, theirs, foreign]) assert.equal(touched('waiting', { proposal: { id } }), false);
  assert.equal(touched('waiting', { bot: 'ada', slug: 'brief' }), true);
  for (const slug of ['home', 'gone']) assert.equal(touched('waiting', { bot: 'ada', slug }), false);
  const thread = { id: ada, title: SECRET };
  assert.equal(touched('waiting', { thread }), false, 'a new title moves nothing');
  assert.equal(touched('waiting', { thread: { ...thread, archivedAt: 1 } }), true);

  x.put({ 'bots/cleo/BOT.yaml': null });
  assert.deepEqual(
    await cells('waiting', ada),
    shared.filter(([, bot]) => bot !== 'Cleo'),
    'nothing waits for a bot that is gone',
  );
});

test('sources.own_space: health says how the parts are, and nothing of an account of another space', async (t) => {
  // A plan whose switch is off has no line either.
  const was = ANTIGRAVITY.open;
  t.after(() => (ANTIGRAVITY.open = was));
  ANTIGRAVITY.open = false;
  const { x, rows, reads, touched } = await lab(t);
  const [work, personal, removed] = ['mailwork', 'mailhome', 'mailgone'].map((s) => profileOf(s));
  for (const [id, space] of [[work, 'work'] as const, [personal, 'personal'] as const])
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
           VALUES (?, ?, 'mail', 'Mail', 'needs_sign_in', 0, 1, 1, 1, '{}', 0)`,
        )
        .run([id ?? '', space]),
    );
  const connection = (id: string | undefined, title: string): HealthComponent => ({
    ...{ component: `connection:${id ?? ''}`, title, state: 'needs_sign_in' },
    detail: `${title} needs you to sign in again. Open Connections.`,
  });
  rows.push(
    { component: 'antigravity-plan', state: 'ready', title: 'Google plan' },
    { component: 'disk', state: 'low', detail: 'The disk is nearly full.' },
    { component: 'up', title: 'Always on', state: 'ok', detail: 'It has run since Monday.' },
    { component: 'backup', state: 'ok' },
    ...[connection(work, 'Work mail'), connection(personal, 'Home mail'), connection(removed, 'Old mail')],
    { component: 'models/vendor#home-key', state: 'degraded', detail: `${SECRET} was refused` },
    { component: 'policy', state: 'degraded', detail: `These do not count: ${SECRET}.` },
    { component: 'nobody_knows', title: SECRET, state: 'degraded', detail: SECRET },
  );
  const in_ = async (space: string) => {
    const read = await reads('health', x.chat({ bot: space === 'work' ? 'ada' : 'pip', space }));
    assert.doesNotMatch(JSON.stringify(read), /Google plan|antigravity-plan/);
    assert.doesNotMatch(JSON.stringify(read), /quokkatown|home-key|nobody_knows|Old mail/);
    return new Map(read.rows.map(({ values }) => [values['part'], values]));
  };
  const here = await in_('work');
  assert.deepEqual(here.get('Room on the Mac'), {
    ...{ part: 'Room on the Mac', state: 'Needs a look', fine: false, next: 'The disk is nearly full.' },
  });
  assert.equal(here.get('Work mail')?.['next'], 'Work mail needs you to sign in again. Open Connections.');
  assert.equal(here.has('Home mail'), false);
  assert.deepEqual(here.get('Backup'), { part: 'Backup', state: 'Works', fine: true, next: null });
  assert.equal(here.get('Models: vendor')?.['next'], 'It does not answer. Open Models in the app.');
  assert.equal(here.get('The rules')?.['next'], 'Some of the rules do not count. Open Rules in the app.');
  const fine = [...here.values()].map((v) => v['fine']);
  assert.deepEqual(
    fine,
    fine.toSorted((a, b) => Number(a) - Number(b)),
    'what needs him stands first',
  );
  const there = await in_('personal');
  assert.deepEqual([there.has('Home mail'), there.has('Work mail')], [true, false]);

  assert.equal(touched('health', { component: 'disk' }), true);
  assert.equal(touched('health', { component: `connection:${work ?? ''}` }), true);
  for (const component of [`connection:${personal ?? ''}`, `connection:${removed ?? ''}`, 'nobody_knows'])
    assert.equal(touched('health', { component }), false);
});

test('sources.asked_for: a view that a bot sends shows money, health and what waits, and stays right by itself', async (t) => {
  const view = {
    title: 'How things are',
    sources: [
      { id: 'money', name: 'usage', query: { show: 'bots', days: 7 } },
      { id: 'parts', name: 'health' },
      { id: 'waits', name: 'waiting' },
    ],
    blocks: [
      { type: 'list', id: 'by_bot', source: 'money', rows: [] },
      {
        type: 'stat',
        id: 'week',
        label: 'This week',
        value: { rule: 'sum', of: { source: 'money', field: 'cost' } },
      },
      { type: 'list', id: 'mac', source: 'parts', rows: [] },
      { type: 'list', id: 'open', source: 'waits', rows: [] },
    ],
  };
  const d = await wholeDaemon(t, [
    sends('view', { view }),
    { events: [{ text: 'Here it is.' }, { stop: 'end' }] },
    {
      events: [
        { tool_call: { name: 'ask_owner', args: { op: 'ask', prompt: SECRET, allowFreeText: true } } },
        { stop: 'tool_calls' },
      ],
    },
  ]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'How are things?'), 'succeeded', d.lines.slice(-8).join(''));
  const [made] = d.rows('SELECT id FROM views');
  assert.ok(made, d.lines.slice(-8).join(''));
  const look = async (): Promise<View> =>
    ((await d.phone.call('GET', `/views/${String(made['id'])}`)) as unknown as { view: View }).view;
  const cellsAt = (v: View, id: string): JsonObject[] => {
    const b = v.blocks.find((one) => one.id === id);
    return b?.type === 'list' ? b.rows.map((r) => r.cells as JsonObject) : assert.fail(`no list ${id}`);
  };
  const paid = (): number => Number(d.rows('SELECT sum(cost_micro) AS n FROM usage')[0]?.['n']) / DOLLAR;

  const first = await look();
  assert.ok(paid() > 0);
  assert.deepEqual(
    cellsAt(first, 'by_bot').map((c) => c['cost']),
    [amountText(paid(), 'USD')],
    'also what the answer after the view has cost',
  );
  const week = first.blocks.find((b) => b.id === 'week');
  assert.ok(week?.type === 'stat' && typeof week.value === 'object');
  assert.equal(week.value.result, paid());
  const parts = cellsAt(first, 'mac');
  assert.ok(parts.some((c) => c['state'] === 'Works'));
  assert.deepEqual(cellsAt(first, 'open'), []);

  // A question in another conversation of the space: a number here, and none of its words.
  assert.equal(await d.ask(await d.thread(), 'Ask me something.'), 'needs_owner', d.lines.slice(-8).join(''));
  d.script.check();
  const asked = d.script.seen.length;
  const second = await look();
  assert.deepEqual(
    cellsAt(second, 'open').map((c) => [c['kind'], c['count']]),
    [['Questions', 1]],
  );
  assert.doesNotMatch(JSON.stringify(second), /quokkatown/);
  assert.deepEqual(
    cellsAt(second, 'by_bot').map((c) => c['cost']),
    [amountText(paid(), 'USD')],
  );

  // The apps hear of the next one by itself, and no model is asked for what they read then.
  const told = (): JsonObject[] =>
    d
      .rows("SELECT payload FROM events WHERE type = 'view.changed' ORDER BY seq")
      .map((e) => JSON.parse(String(e['payload'])) as JsonObject);
  const before = told().length;
  d.store.tx((tx) =>
    tx.putCard({
      ...{ kind: 'notice', threadId: thread, createdBy: 'engine', labels: NO_LABELS },
      body: { code: 'long_work_waits', actions: ['go_on', 'stop_here'], text: SECRET },
    }),
  );
  await until('the apps are told', () =>
    told()
      .slice(before)
      .some((e) => (e['blocks'] as string[]).includes('open')),
  );
  assert.deepEqual(
    cellsAt(await look(), 'open')
      .map((c) => [c['kind'], c['count']])
      .toSorted(),
    [
      ['Notices', 1],
      ['Questions', 1],
    ],
  );
  assert.equal(d.script.seen.length, asked);
});
