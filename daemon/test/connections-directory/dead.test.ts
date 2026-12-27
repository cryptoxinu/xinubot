import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPaused } from '../../src/engine/rows.ts';
import { refused } from '../support/connections-start.ts';
import { dayBefore, keyEntry, rawEntry } from '../support/directory.ts';
import { redirect } from '../support/fixture-web.ts';
import { words } from '../support/mcp-start.ts';
import { NOTHING, NOW, lab, leftBy } from '../support/directory-lab.ts';

type Lab = Awaited<ReturnType<typeof lab>>;
const QUARTER = 15 * 60_000;
const MCP = 'a.example.com/mcp';
const json = (body: object) => ({ type: 'application/json', body: JSON.stringify(body) });

const dead: [string, (l: Lab) => void, 'not_available' | 'issuer_changed'][] = [
  ['is gone', ({ x }) => x.web.set(MCP, { status: 404 }), 'not_available'],
  ['has a fault', ({ x }) => x.web.set(MCP, { status: 500 }), 'not_available'],
  ['wants no sign-in any more', ({ s }) => (s.instead = null), 'not_available'],
  [
    'leads to another place',
    ({ x }) => x.web.set(MCP, redirect('https://b.example.com/mcp', 307)),
    'not_available',
  ],
  [
    'says nothing of its sign-in',
    ({ x }) => x.web.set('a.example.com/.well-known/oauth-protected-resource/mcp', { status: 404 }),
    'not_available',
  ],
  [
    'signs people in elsewhere',
    ({ x }) => {
      x.web.set(
        'a.example.com/.well-known/oauth-protected-resource/mcp',
        json({ resource: 'https://a.example.com/mcp', authorization_servers: ['https://b.example.com'] }),
      );
      x.web.set(
        'b.example.com/.well-known/oauth-authorization-server',
        json({ issuer: 'https://b.example.com', code_challenge_methods_supported: ['S256'] }),
      );
    },
    'issuer_changed',
  ],
  [
    'leads to another address of its own',
    ({ x }) => x.web.set(MCP, redirect('https://a.example.com/v2/mcp', 307)),
    'not_available',
  ],
  [
    'takes no new programs any more',
    ({ desk }) => {
      const rest = Object.entries(desk.metadata).filter(([name]) => name !== 'registration_endpoint');
      desk.metadata = Object.fromEntries(rest);
    },
    'not_available',
  ],
  [
    'does not say any more that its issuer names itself',
    ({ desk }) => {
      desk.metadata = { ...desk.metadata, authorization_response_iss_parameter_supported: false };
    },
    'not_available',
  ],
];
for (const [why, change, reason] of dead)
  for (const days of [10, 300])
    test(`directory.dead: nothing begins at a service that ${why} (looked at ${String(days)} days ago)`, async (t) => {
      const l = await lab(t, rawEntry(NOW, { recorded: dayBefore(NOW, days) }));
      change(l);
      await assert.rejects(l.add(), refused(reason));
      assert.deepEqual([await leftBy(l.x), l.desk.registered.length], [NOTHING, 0]);
      assert.equal(l.x.web.hits('b.example.com/mcp'), 0);
      assert.equal(l.desk.auth.grants.length, 0);
    });

test('directory.dead: a service with a key that answers anybody gets no key', async (t) => {
  const l = await lab(t, keyEntry(NOW));
  l.s.instead = null;
  await assert.rejects(l.add(), refused('not_available'));
  assert.deepEqual(await leftBy(l.x), NOTHING);
  // Once it is as it was, the same tap works.
  l.s.token = 'the-key-of-the-owner-3';
  assert.equal((await l.add()).next, 'key');
});

test('directory.moved: three weeks without an answer are three looks, and then the owner is told', async (t) => {
  const { x, s, connected } = await lab(t);
  const id = await connected();
  const look = () => x.job('connections.directory');
  const answers = s.instead;
  const before = s.messages.length;
  await look();
  // A look has no token, so nobody learns whose it is.
  assert.deepEqual(
    s.messages.slice(before).map((m) => [m.method, m.headers.authorization]),
    [['server/discover', undefined]],
  );
  s.instead = () => ({ status: 503 });
  await look();
  await look();
  assert.deepEqual([(await x.view(id)).words, x.mcp(id).failedProbes], ['working', 2]);
  // One that answers again begins from nothing.
  s.instead = answers;
  await look();
  assert.equal(x.mcp(id).failedProbes, undefined);
  s.instead = () => ({ status: 503 });
  for (let i = 0; i < 3; i += 1) await look();
  assert.equal((await x.view(id)).words, 'working');
  // The connection itself is asked now, with what it has, and as patiently as after any other failure.
  for (let i = 0; i < 100 && (await x.view(id)).words === 'working'; i += 1) {
    await x.clock.advance(QUARTER);
    await new Promise((r) => setTimeout(r, 20));
  }
  const { words: word, reason } = await x.view(id);
  assert.deepEqual([word, reason], ['needs_you', 'server_unreachable']);
});

test('directory.moved: a service that signs people in elsewhere is stopped at the first look', async (t) => {
  const { x, desk, connected } = await lab(t);
  const id = await connected();
  desk.resource = { ...desk.resource, authorization_servers: ['https://b.example.com'] };
  x.web.set(
    'b.example.com/.well-known/oauth-authorization-server',
    json({ issuer: 'https://b.example.com', code_challenge_methods_supported: ['S256'] }),
  );
  await x.job('connections.directory');
  await x.rest();
  assert.equal(x.mcp(id).account.paused, true);
  const calls = x.web.asked.length;
  assert.equal((await x.call(await x.atWork(), 'mcp:example-tasks:find_tasks', { q: 'a' })).isError, true);
  assert.equal(x.web.asked.length, calls);
});

test('directory.moved: nothing is looked at while it is paused, or before it was connected', async (t) => {
  const { x, add, signIn } = await lab(t);
  const look = async (): Promise<number> => {
    const before = x.web.asked.length;
    await x.job('connections.directory');
    return x.web.asked.length - before;
  };
  const { id } = await add();
  assert.equal(await look(), 0);
  await signIn(id);
  await x.sign(id);
  assert.ok((await look()) > 0);
  const pause = (to: '0' | '1') =>
    x.f.store?.tx((tx) => tx.prepare("UPDATE meta SET value = ? WHERE key = 'paused'").run([to]));
  pause('1');
  assert.equal(x.read(isPaused), true);
  assert.equal(await look(), 0);
  pause('0');
  await x.route('POST /accounts/{id}/pause', { params: { id }, body: {} });
  assert.equal(await look(), 0);
});

test('directory.moved: a list of a later build changes nothing of what is connected', async (t) => {
  const { x, connected } = await lab(t);
  const id = await connected();
  const before = JSON.stringify([x.mcp(id).definition, x.mcp(id).signIn, x.mcp(id).entry]);
  x.hub.directory(() => []);
  await x.job('connections.directory');
  await x.rest();
  assert.equal(JSON.stringify([x.mcp(id).definition, x.mcp(id).signIn, x.mcp(id).entry]), before);
  assert.equal((await x.view(id)).pendingId, undefined);
  assert.match(words(await x.call(await x.atWork(), 'mcp:example-tasks:find_tasks', { q: 'a' })), /is done/);
});
