import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { NONE } from '../../src/tools/labels.ts';
import { floorRules } from '../../src/policy/registries.ts';
import { moreConnections } from '../../src/connectors/more/module.ts';
import { frame } from '../../src/connectors/more/chrome.ts';
import { MORE } from '../../src/connectors/more/open.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { rest } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('as shipped the shared tab is the one extra connection that is offered', async (t) => {
  const d = await wholeDaemon(t, [], { rules: mayConnect });
  assert.equal(await d.host.need('more-connections'), 'ready');
  const { services } = await app(d.phone).list();
  const extra = ['chrome_tab', 'things', 'bear', 'trello', 'linear_notices', 'sentry_notices'];
  assert.deepEqual(
    extra.filter((id) => services.some((s) => s.id === id)),
    ['chrome_tab'],
  );
});

test('daemon.apps: connecting, reading and pausing the shared tab and Trello', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('api.trello.com/1/members/me', { body: '{"id":"member","username":"member"}' });
  web.set('api.trello.com/1/members/me/boards', {
    body: '[{"name":"Planning","url":"https://example.org/board"}]',
  });
  const switches = ['bear', 'things', 'chrome', 'trello'] as const;
  const before = { ...MORE };
  for (const key of switches) MORE[key] = true;
  t.after(() => Object.assign(MORE, before));
  const sent: URL[] = [];
  const d = await wholeDaemon(t, [], {
    web,
    rules: mayConnect,
    swap: (m, root) =>
      m.name === 'more-connections'
        ? moreConnections(join(root, 'tmp'), web.ca, (q) => {
            if (typeof q['url'] === 'string') sent.push(new URL(q['url']));
            return Promise.resolve({ done: true });
          })
        : m,
  });
  assert.equal(await d.host.need('more-connections'), 'ready', d.lines.slice(-8).join('\n'));
  const accounts = app(d.phone);
  const { services } = await accounts.list();
  for (const id of ['chrome_tab', 'bear', 'things', 'trello'])
    assert.ok(
      services.some((s) => s.id === id),
      id,
    );
  for (const [tool, operation] of [
    ['chrome_tab', 'click'],
    ['chrome_tab', 'type'],
    ['trello', 'add'],
    ['trello', 'change'],
    ['things', 'change'],
    ['bear', 'change'],
  ] as const)
    assert.deepEqual(floorRules({ tool, operation, kind: tool }), []);
  const socket = connect(join(d.root, 'tmp', 'chrome.sock'));
  t.after(() => {
    socket.destroy();
  });
  await once(socket, 'connect');
  socket.write(frame({ start: true }));
  await once(socket, 'data');
  const todo = await accounts.add('things', 'personal');
  await accounts.enter(todo.id, 'token', 'mock');
  const proof = await accounts.check(todo.id);
  assert.equal(proof['status'], 'connected');
  assert.match(JSON.stringify(proof['proof']), /version.*first update/);
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as { id: string }).id;
  d.script.add(
    {
      events: [
        {
          tool_call: {
            name: 'tool_call',
            args: {
              op: 'call',
              name: 'things',
              operation: 'add',
              args: { account: todo.id, title: 'Study', deadline: '2028-05-14' },
            },
          },
        },
        { stop: 'tool_calls' },
      ],
    },
    says('Added.'),
  );
  assert.equal(
    await d.ask(threadId, 'Add Study in Things, deadline May 14 2028.'),
    'succeeded',
    d.lines.slice(-6).join('\n'),
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.searchParams.get('deadline'), '2028-05-14');
  assert.equal(d.rows("SELECT state FROM actions WHERE tool='things'")[0]?.['state'], 'confirmed');
  const ctx: ToolContext = {
    threadId: 'chat',
    bot: 'primary',
    space: 'personal',
    runId: 'run',
    stepId: 'step',
    attended: true,
    clock: d.host.clock,
    signal: t.signal,
    stopping: t.signal,
    blobs: d.host.port('blobs'),
    cards: { create: () => assert.fail(), update: () => assert.fail() },
    progress: () => undefined,
    commit: () => assert.fail(),
  };
  for (const name of ['trello', 'chrome_tab']) {
    const { id } = await accounts.add(name, 'personal');
    if (name === 'trello') {
      await accounts.enter(id, 'key', 'mock');
      await accounts.enter(id, 'token', 'mock');
    }
    const check = await accounts.check(id);
    assert.equal(check['status'], 'connected', JSON.stringify(check));
    const tool = d.host
      .port('toolRegistry')
      .all()
      .find((v) => v.name === name);
    assert.ok(tool);
    const op = name === 'trello' ? 'boards' : 'read';
    const args = { account: id };
    const read = tool.run(op, args, ctx);
    if (name === 'chrome_tab') {
      const [command] = (await Promise.race([once(socket, 'data'), read.then(() => assert.fail())])) as [
        Buffer,
      ];
      const { request } = JSON.parse(command.subarray(4).toString()) as { request: string };
      socket.write(frame({ request, result: { text: 'Planning' } }));
    }
    const answer = await read;
    assert.match(JSON.stringify(answer.content), /Planning/);
    assert.equal(answer.labels?.untrusted, true);
    assert.deepEqual(answer.labels?.privateSources, [id]);
    if (name === 'trello') {
      d.script.add(
        {
          events: [
            { tool_call: { name: 'tool_call', args: { op: 'call', name, operation: op, args } } },
            { stop: 'tool_calls' },
          ],
        },
        says('Planning.'),
      );
      assert.equal(await d.ask(threadId, 'List my Trello boards.'), 'succeeded');
      const addresses = d.host.port('addressRecord');
      const board = 'https://example.org/board';
      assert.ok((await addresses.addresses(threadId)).has(board));
      assert.equal((await addresses.facts(threadId, board)).unchanged, false);
      const runId = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', threadId)[0]?.['id']);
      const sha256 = d.store.tx((t) => {
        const how = { mediaType: 'text/plain', origin: 'agent' as const, labels: NONE };
        const { sha256: blob } = d.host.port('blobs').putIn(t, Buffer.from('test file'), how);
        t.putCard({
          kind: 'file',
          threadId,
          runId,
          createdBy: 'bot',
          labels: NONE,
          body: { blob, name: 'sample.txt', preview: 'Test' },
        });
        return blob;
      });
      const file = { account: id, id: 'a'.repeat(24), sha256, name: 'sample.txt' };
      const here = { ...ctx, threadId, runId, key: 'attach' };
      if (typeof tool.facts !== 'function') assert.fail();
      await assert.rejects(async () => tool.facts?.('attach', file, ctx), /no such file/);
      const approved = await tool.facts('attach', file, here);
      web.set('api.trello.com/1/cards/' + file.id + '/attachments', { body: '{"id":"file1"}' });
      await tool.run('attach', file, { ...here, approved });
      const post = web.asked.find((a) => a.host === 'api.trello.com' && a.method === 'POST');
      assert.match(post?.body ?? '', /filename="sample.txt"[\s\S]+test file/);
      web.set('api.trello.com/1/members/me/boards', { status: 401 });
      await assert.rejects(tool.run(op, args, ctx));
      assert.equal(d.rows('SELECT state FROM accounts WHERE id = ?', id)[0]?.['state'], 'needs_sign_in');
      continue;
    }
    await d.phone.change('POST', `/accounts/${id}/pause`);
    await assert.rejects(tool.run(op, args, ctx), /connected/);
  }
});

for (const name of ['linear', 'sentry'] as const)
  test(`daemon.${name}: a signed routine reads one issue and receives no tools`, async (t) => {
    const web = await startFixtureWeb(t);
    let fresh = false;
    let throttled = false;
    const answer = (v: unknown) => ({ type: 'application/json', body: JSON.stringify(v) });
    const issues = () =>
      fresh
        ? [
            {
              id: '53',
              createdAt: '2090-01-02T00:00:00Z',
              firstSeen: '2090-01-02T00:00:00Z',
              title: 'The missing item',
              project: { id: '12' },
              status: 'unresolved',
              assignee: { id: '4' },
              state: { type: 'started' },
            },
          ]
        : [];
    web.set('api.linear.app/graphql', () =>
      throttled
        ? { status: 429, headers: { 'retry-after': '720' } }
        : answer({
            data: {
              viewer: {
                id: '4',
                organization: { id: '3' },
                assignedIssues: { nodes: issues(), pageInfo: { hasNextPage: false } },
              },
            },
          }),
    );
    web.set('sentry.io/api/0/projects/sample/project/', answer({ id: '12', organization: { id: '3' } }));
    web.set('sentry.io/api/0/organizations/sample/issues/', () => answer(issues()));
    const lookup = '/api/0/organizations/sample/issues/53/';
    let blocked = true;
    web.set('sentry.io' + lookup, () =>
      blocked ? { status: 429, headers: { 'retry-after': '93600' } } : answer(issues()[0]),
    );
    MORE[name] = true;
    t.after(() => {
      MORE[name] = false;
    });
    const d = await wholeDaemon(t, [says('An item went missing.')], { web, rules: mayConnect });
    for (const part of ['connections', 'more-connections', 'scheduler', 'triggers'])
      assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join('\n'));
    const accounts = app(d.phone);
    const routines = automationApp(d.phone);
    const { id } = await accounts.add(name + '_notices', 'personal');
    await accounts.enter(id, 'token', 'mock');
    if (name === 'sentry') {
      await accounts.enter(id, 'organization', 'sample');
      await accounts.enter(id, 'project', 'project');
    }
    const connected = await accounts.check(id);
    assert.equal(connected['status'], 'connected', JSON.stringify(connected));
    const { ref, free } = await routines.put(
      automation({
        slug: 'issues',
        name: 'New issues',
        prompt: 'Describe this issue.',
        budget: { perRunMicro: 100000, perDayMicro: 5000000 },
        trigger: {
          kind: 'event_source',
          source: { type: 'registered', name, params: { account: id, maxRunsPerDay: 3 } },
          state: 'new_items',
          extract: { type: 'text' },
          cooldown: 0,
        },
      }),
    );
    assert.equal(free, false);
    await routines.enable(ref);
    if (name === 'linear')
      assert.match((await routines.one('issues')).when, /newly seen open issues assigned to me/i);
    await until('quiet first look', () =>
      d
        .rows('SELECT state FROM watches WHERE source = ?', 'registered:' + name)
        .some((r) => typeof r['state'] === 'string' && r['state'].includes('"ids"')),
    );
    assert.deepEqual(d.rows('SELECT id FROM occurrences'), []);
    if (name === 'linear') {
      throttled = true;
      await d.waited(301000);
      await until('check delayed', () =>
        d
          .rows("SELECT state FROM watches WHERE source='registered:linear'")
          .some((r) => String(r['state']).includes('"since"')),
      );
      throttled = false;
      const count = web.asked.length;
      await d.waited(420000);
      assert.equal(web.asked.length, count);
    }
    fresh = true;
    await d.waited(301000);
    if (name === 'sentry') {
      const state = () =>
        String(d.rows("SELECT state FROM watches WHERE source='registered:sentry'")[0]?.['state']);
      await until('confirmation delayed', () => state().includes('"since"'));
      const asked = () => web.asked.filter((q) => q.path.startsWith('/api/0/organizations/sample/issues/'));
      assert.equal(asked().at(-1)?.path, lookup);
      const count = asked().length;
      blocked = false;
      await rest();
      await d.waited(24 * 3600000 + 1000);
      await until('one reminder', () => state().includes('"told":true'));
      await d.waited(121000);
      await rest();
      assert.equal(asked().length, count);
      assert.equal(d.script.seen.length, 0);
      assert.equal(d.rows('SELECT state FROM occurrences')[0]?.['state'], 'due');
      await d.waited(2 * 3600000);
      await until('resumed poll', () => !state().includes('"since"'));
      await d.waited(121000);
    }
    await until('notice run', () => d.rows("SELECT state FROM occurrences WHERE state='done'").length > 0);
    assert.equal(d.script.seen.length, 1);
    assert.deepEqual(d.script.seen[0]?.tools, []);
    assert.match(textOf(d.script.seen[0]), /The missing item/);
    if (name === 'linear') {
      const request = web.asked.filter((q) => q.host === 'api.linear.app').at(-1);
      const sent = JSON.parse(request?.body ?? '{}') as { variables: { filter: { id: { in: string[] } } } };
      assert.deepEqual(sent.variables.filter.id.in, ['53']);
    } else assert.equal(web.asked.filter((q) => q.path === lookup).length, 2);
    web.set(name === 'linear' ? 'api.linear.app/graphql' : 'sentry.io/api/0/organizations/sample/issues/', {
      status: 401,
    });
    await d.waited(301000);
    await until(
      'expired sign-in',
      () => d.rows('SELECT state FROM accounts WHERE id = ?', id)[0]?.['state'] === 'needs_sign_in',
    );
  });
