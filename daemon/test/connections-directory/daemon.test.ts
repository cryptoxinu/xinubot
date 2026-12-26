import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionView, JsonObject } from '@xinu/proto';
import { fakeServer } from '../fakes/mcp-server.ts';
import { rawEntry, vendorTools } from '../support/directory.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { signInAt } from '../support/mcp-auth.ts';
import { ownerOf } from '../support/mcp-owner.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const TOOL = 'mcp:example-tasks:find_tasks';
const turn = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const find = turn('tool_search', { op: 'search', query: 'find tasks' });
const use = turn('tool_call', { op: 'call', name: TOOL, operation: 'call', args: { q: 'paint' } });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('daemon.directory: connected by its name, used in its own space alone, and gone with its access', async (t) => {
  const web = await startFixtureWeb(t);
  const s = fakeServer(web, { tools: vendorTools() });
  // The clock of the daemon is the one of this Mac, and so is the one of the service.
  const clock = { now: () => Date.now() };
  const desk = signInAt({ web, clock } as unknown as Parameters<typeof signInAt>[0], s);
  const none = [find, use, says('I find nothing here.')];
  const turns = [find, use, says('Paint is on it.'), ...none, ...none];
  const d = await wholeDaemon(t, turns, {
    ...{ web, directory: [rawEntry(Date.now())], spaces: ['personal', 'work'] },
  });
  const owner = ownerOf(d);
  const { services } = (await d.phone.call('GET', '/accounts')) as unknown as {
    services: { id: string; name: string }[];
  };
  const known = services.find((x) => x.name === 'Example Tasks') ?? assert.fail('the list has no such name');
  const said = (await d.phone.change('POST', '/accounts', {
    ...{ service: known.id, space: 'personal' },
  })) as unknown as { accounts: ConnectionView[] };
  const { id = '', next } = said.accounts[0] ?? {};
  assert.equal(next, 'sign_in');
  const { url } = (await owner.post(`/accounts/${id}/oauth/start`, {
    redirect: { kind: 'loopback', port: 49391 },
  })) as unknown as { url: string };
  const done = await owner.post(`/accounts/${id}/oauth/finish`, desk.auth.consent(url, { as: sam }));
  assert.equal(done['status'], 'connected', JSON.stringify(done));
  assert.match((await owner.sign(id)).diff, /a\.example\.com/);

  assert.equal(
    await d.ask(await d.thread(), 'Is paint on my list?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual(
    s.calls.map((c) => [c.name, c.args]),
    [['find_tasks', { q: 'paint' }]],
  );
  const first = d.script.seen.map(textOf).join('\n');
  assert.match(first, /Our words for find tasks/);
  assert.doesNotMatch(first, /Canary words/);

  /** In this thread a bot finds nothing of it, and its name leads nowhere. */
  const isNotThere = async (thread: string): Promise<void> => {
    const { length } = d.script.seen;
    assert.equal(await d.ask(thread, 'Is it on my list?'), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(s.calls.length, 1);
    assert.doesNotMatch(d.script.seen.slice(length).map(textOf).join('\n'), /Our words for find tasks/);
  };
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  await isNotThere((thread as { id: string }).id);

  await owner.remove(id);
  await until('the access has ended', () => desk.auth.alive(sam).length === 0);
  for (let i = 0; i < 400 && (await owner.accounts()).length > 0; i += 1)
    await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(await owner.accounts(), []);
  await isNotThere(await d.thread());
  for (const secret of desk.auth.secrets()) assert.ok(!d.lines.join('').includes(secret));
  d.script.check();
});
