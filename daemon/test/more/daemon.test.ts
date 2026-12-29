import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { frame } from '../../src/connectors/more/chrome.ts';
import { MORE } from '../../src/connectors/more/open.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('as shipped no extra connection is offered', async (t) => {
  const d = await wholeDaemon(t, [], { rules: mayConnect });
  assert.equal(await d.host.need('more-connections'), 'ready');
  const { services } = await app(d.phone).list();
  for (const id of ['chrome_tab', 'things', 'bear', 'trello', 'linear_notices', 'sentry_notices'])
    assert.ok(!services.some((s) => s.id === id));
});

test('daemon.apps: connecting, reading and pausing the shared tab and Trello', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('api.trello.com/1/members/me', { body: '{"id":"member","username":"member"}' });
  web.set('api.trello.com/1/members/me/boards', { body: '[{"name":"Planning"}]' });
  const switches = ['bear', 'things', 'chrome', 'trello'] as const;
  for (const key of switches) MORE[key] = true;
  t.after(() => {
    for (const key of switches) MORE[key] = false;
  });
  const d = await wholeDaemon(t, [], { web, rules: mayConnect });
  assert.equal(await d.host.need('more-connections'), 'ready', d.lines.slice(-8).join('\n'));
  const accounts = app(d.phone);
  const { services } = await accounts.list();
  for (const id of ['chrome_tab', 'bear', 'things', 'trello'])
    assert.ok(
      services.some((s) => s.id === id),
      id,
    );
  const socket = connect(join(d.root, 'tmp', 'chrome.sock'));
  t.after(() => {
    socket.destroy();
  });
  await once(socket, 'connect');
  socket.write(frame({ start: true }));
  await once(socket, 'data');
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
    await d.phone.change('POST', `/accounts/${id}/pause`);
    await assert.rejects(tool.run(op, args, ctx), /connected/);
  }
});

for (const name of ['linear', 'sentry'] as const)
  test(`daemon.${name}: a signed routine reads one issue and receives no tools`, async (t) => {
    const web = await startFixtureWeb(t);
    let fresh = false;
    const answer = (v: unknown) => ({ type: 'application/json', body: JSON.stringify(v) });
    const issues = () =>
      fresh
        ? [
            {
              id: '53',
              title: 'The missing item',
              project: { id: '12' },
              status: 'unresolved',
              assignee: { id: '4' },
              state: { type: 'started' },
            },
          ]
        : [];
    web.set('api.linear.app/graphql', () =>
      answer({
        data: { viewer: { id: '4', organization: { id: '3' }, assignedIssues: { nodes: issues() } } },
      }),
    );
    web.set('sentry.io/api/0/projects/sample/project/', answer({ id: '12', organization: { id: '3' } }));
    web.set('sentry.io/api/0/organizations/sample/issues/', () => answer(issues()));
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
    await until('quiet first look', () =>
      d
        .rows('SELECT state FROM watches WHERE source = ?', 'registered:' + name)
        .some((r) => typeof r['state'] === 'string'),
    );
    assert.deepEqual(d.rows('SELECT id FROM occurrences'), []);
    fresh = true;
    await d.waited(301000);
    await until('notice run', () => d.rows("SELECT state FROM occurrences WHERE state='done'").length > 0);
    assert.equal(d.script.seen.length, 1);
    assert.deepEqual(d.script.seen[0]?.tools, []);
    assert.match(textOf(d.script.seen[0]), /The missing item/);
  });
