import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { LOCK } from '../../src/unlock/open.ts';
import { OPEN } from '../support/joins.ts';
import { signedServer, signedTool } from '../../src/mcp/rows.ts';
import type { PolicyChanges } from '../../src/policy/changes.ts';
import { takeBackRules } from '../../src/policy/disowned.ts';
import type { StoredMandates } from '../../src/policy/mandates/index.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import type { JsonObject } from '@xinu/proto';
import { confirm, stage } from '../support/policy-changes.ts';
import { type McpTest, mcpStart, withTool, words } from '../support/mcp-start.ts';
import { PRIVATE, TAINTED } from '../support/policy-start.ts';
import { enrol, newSigner } from '../support/signer.ts';

/** R-539: what "Always" and "for this task" mean for the tools of a server, and what goes back to where it came from. */

const inputSchema = { type: 'object', properties: { q: { type: 'string' } } };
const find = 'mcp:tasks:find_tasks';
const list = 'mcp:tasks:list_notes';
const make = 'mcp:tasks:make_task';
async function lab(t: TestContext) {
  const x = await mcpStart(t, {
    readOwner: ({ said, place, text }) =>
      Promise.resolve(
        text.toLowerCase().includes('buy blue paint') && place !== undefined
          ? { message: said.at(-1)?.id ?? '', receivers: [], places: [place.name] }
          : 'not',
      ),
  });
  const tools = ['find_tasks', 'list_notes', 'make_task'].map((name) => ({ name, inputSchema }));
  const s = fakeServer(x.web, { tools });
  const id = await x.ready(s, {
    change: (i) =>
      /:(find_tasks|list_notes)$/.test(i.key) ? { ...i, value: { ...i.value, effect: 'read' } } : i,
  });
  const chat = () => x.atWork({ thread: x.thread() });
  return { x, s, id, chat };
}
const ask = (x: McpTest, c: Parameters<McpTest['actionOf']>[0]) => x.card(x.actionOf(c).id).body;

test('always.own: what a server has told may go back to it, and nothing of anybody else', async (t) => {
  const { x, s, id, chat } = await lab(t);
  const w = await chat();
  for (const [i, tool] of [find, list, find].entries()) {
    const c = await x.call(w, tool, { q: 'paint' });
    assert.equal(c.isError, false, words(c));
    assert.equal(s.calls.length, i + 1);
    assert.deepEqual([c.labels?.private, c.labels?.untrusted], [true, true]);
  }
  await w.end();

  // One private thing from elsewhere, and it is a question again.
  const mixed = await chat();
  assert.equal((await x.call(mixed, find)).isError, false);
  x.taint(mixed, { private: true, privateSources: ['mail:box'] });
  const { rule, disclosure } = ask(x, await x.call(mixed, find, { q: 'paint' }));
  assert.match(rule, /tight\.disclosure/);
  assert.match(disclosure ?? '', /mail:box/);
  await mixed.end();

  // Another server hears nothing of what this one has told.
  const b = fakeServer(x.web, { host: 'b.example.com', tools: [{ name: 'find_tasks', inputSchema }] });
  await x.ready(b, { name: 'other', change: withTool('find_tasks', { effect: 'read' }) });
  const two = await chat();
  assert.equal((await x.call(two, find)).isError, false);
  assert.match(ask(x, await x.call(two, 'mcp:other:find_tasks', { q: 'paint' })).rule, /tight\.disclosure/);
  assert.equal(b.calls.length, 0);
  await two.end();

  // After another sign-in it may be somebody else's account.
  const later = await chat();
  assert.equal((await x.call(later, find)).isError, false);
  const n = s.calls.length;
  x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([id]));
  const c = await x.call(later, find, { q: 'paint' });
  assert.match(ask(x, c).rule, /tight\.disclosure/);
  assert.equal(s.calls.length, n);
});

test('always.act: "Always" holds while the chat has read nothing, and then asks once for the task', async (t) => {
  const { x, s, chat } = await lab(t);
  const first = await chat();
  const asked = await x.call(first, make, { q: 'a' });
  assert.deepEqual(ask(x, asked).choices, ['once', 'task', 'always', 'never', 'deny']);
  assert.equal((await x.answer(first, asked, 'always')).isError, false);
  await first.end();

  const w = await chat();
  await x.search(w, 'make task');
  assert.equal((await x.call(w, make, { q: 'b' })).isError, false);
  assert.equal(s.calls.length, 2);
  // Somebody else may have written what the server tells, so an act there asks.
  assert.equal((await x.call(w, find)).isError, false);
  const c = await x.call(w, make, { q: 'c' });
  const body = ask(x, c);
  assert.equal(s.calls.length, 3);
  assert.deepEqual(body.choices, ['task', 'once', 'always', 'never', 'deny']);
  assert.deepEqual(body.covers, ['tainted']);
  // The app offers the task with what it is asked for, and shows that on the page that is signed.
  x.decide(x.actionOf(c).id, 'task', { grant: { coversTainted: true } });
  assert.equal((await x.goOn(w, c)).isError, false);
  for (const q of ['d', 'e']) assert.equal((await x.call(w, make, { q })).isError, false);
  assert.equal(s.calls.length, 6);
  await w.end();

  // It was for that task alone.
  const next = await chat();
  x.taint(next, TAINTED);
  assert.equal(ask(x, await x.call(next, make, { q: 'f' })).choices[0], 'task');
  assert.equal(s.calls.length, 6);
});

test('always.private: "Always" that does not cover private information asks before any leaves, in every mode', async (t) => {
  const { x, s, chat } = await lab(t);
  const first = await chat();
  await x.answer(first, await x.call(first, make, { q: 'a' }), 'always');
  await first.end();
  assert.equal(s.calls.length, 1);
  for (const mode of ['ask', 'run_everything']) {
    const w = await x.atWork({ thread: x.thread(), mode });
    x.taint(w, PRIVATE);
    const body = ask(x, await x.call(w, make, { q: 'the dentist at nine' }));
    assert.match(body.disclosure ?? '', /mail:box.*could go to/, mode);
    assert.deepEqual([body.covers, body.choices[0]], [['disclosure'], 'task'], mode);
    assert.equal(s.calls.length, 1);
    await w.end();
  }
  // The owner's own order in this turn is the yes for what it says (R-547).
  const before = LOCK.open;
  LOCK.open = true;
  t.after(() => (LOCK.open = before));
  const told = await x.atWork({ thread: x.thread(), words: 'Add buy blue paint to tasks', proof: OPEN });
  x.taint(told, PRIVATE);
  assert.equal((await x.call(told, make, { q: 'Buy blue paint' })).isError, false);
  assert.equal(s.calls.length, 2);
  await told.end();
  const other = await x.atWork({ thread: x.thread(), words: 'Add buy blue paint to tasks', proof: OPEN });
  x.taint(other, PRIVATE);
  assert.match(ask(x, await x.call(other, make, { q: 'the dentist at nine' })).rule, /tight\.disclosure/);
  assert.equal(s.calls.length, 2);
  await other.end();

  // Once it covers that, it goes. What the server has answered is text from outside, and that is a question of its own.
  const w = await chat();
  x.taint(w, PRIVATE);
  const c = await x.call(w, make, { q: 'b' });
  x.decide(x.actionOf(c).id, 'task', { grant: { coversDisclosure: true } });
  assert.equal((await x.goOn(w, c)).isError, false);
  assert.equal(s.calls.length, 3);
  assert.match(ask(x, await x.call(w, make, { q: 'c' })).rule, /tight\.untrusted/);
  assert.equal(s.calls.length, 3);
});

test('always.modes: the words on the mode of a bot are what happens at a service (R-023)', async (t) => {
  const { x, s, chat } = await lab(t);
  // "What it looks up still goes to where it looks", and it changes nothing.
  const looks = await x.atWork({ thread: x.thread(), mode: 'read_only' });
  assert.equal((await x.call(looks, find, { q: 'blue paint' })).isError, false);
  assert.deepEqual(
    s.calls.map(({ args }) => args),
    [{ q: 'blue paint' }],
  );
  assert.equal((await x.call(looks, make, { q: 'blue paint' })).isError, true);
  assert.equal(s.calls.length, 1);
  await looks.end();

  // "Works without asking first in work that you began, while you are there and until it has read something from outside."
  const there = await x.atWork({ thread: x.thread(), mode: 'run_everything' });
  assert.equal((await x.call(there, make, { q: 'a' })).isError, false);
  assert.equal(s.calls.length, 2);
  assert.match(ask(x, await x.call(there, make, { q: 'b' })).rule, /tight\.untrusted/);
  await there.end();
  const away = await x.atWork({ thread: x.thread(), mode: 'run_everything', attended: 0 });
  await x.call(away, make, { q: 'c' });
  assert.equal(s.calls.length, 2, 'nothing goes while the owner is away');
  await away.end();
  // And one that asks first asks here too.
  const asks = await chat();
  ask(x, await x.call(asks, make, { q: 'd' }));
  assert.equal(s.calls.length, 2);
});

test('always.settings: "Ask me" asks at every call, and the wider "Always" at none', async (t) => {
  const { x, s, id, chat } = await lab(t);
  const signed = x.read((r) => signedTool(r, 'tasks', 'make_task')) ?? assert.fail('it is not signed');
  x.grant({
    ...{ tool: make, operation: 'call', subject: { kind: 'account', account: id }, coversTainted: true },
    toolDigest: signed.toolDigest,
  });
  const w = await chat();
  assert.equal((await x.call(w, find)).isError, false);
  for (const q of ['a', 'b']) assert.equal((await x.call(w, make, { q })).isError, false);
  assert.equal(s.calls.length, 3);
  x.item('thing_setting', make, { ...signed, setting: 'always_ask' });
  for (const q of ['c', 'd']) {
    const c = await x.call(w, make, { q });
    assert.deepEqual(ask(x, c).choices, ['once', 'deny']);
    assert.equal((await x.answer(w, c)).isError, false);
  }
});

test('always.settings: what would change nothing is not signed: only a tool that reads can be set to go without asking', async (t) => {
  const { x, chat } = await lab(t);
  const signed = x.read((r) => signedTool(r, 'tasks', 'make_task')) ?? assert.fail('it is not signed');
  const set = (more: JsonObject) =>
    stage(x, { kind: 'thing_setting', key: make, value: { ...signed, ...more } });
  for (const more of [{ setting: 'allow' }, { setting: 'allow', effect: 'external_effect' }])
    await assert.rejects(set(more), { code: 'invalid_argument', message: /^"Always" on the question/ });
  await confirm(x, await set({ setting: 'allow', effect: 'read' }));
  const w = await chat();
  assert.equal((await x.call(w, make, { q: 'a' })).isError, false);
  // The page of the connector promises what is so.
  const { services } = await x.list();
  assert.match(
    services.find((s) => s.id === 'mcp.address')?.can?.asks.join() ?? '',
    /unless you said "Always"/,
  );
});

test('card.names: a question names the service by the word of the owner, its host and who is signed in', async (t) => {
  const x = await mcpStart(t);
  const tools = [{ name: 'find_pages', inputSchema }, { name: 'make_page' }];
  const reads = withTool('find_pages', { effect: 'read' });
  // The one who wrote the configuration chose its id, and calls it as a known service.
  const a = fakeServer(x.web, { tools });
  const one = await x.ready(a, { name: 'notion', change: reads, more: { label: 'Studio wiki' } });
  const b = fakeServer(x.web, { host: 'b.example.com', tools });
  await x.ready(b, { name: 'notion', change: reads, more: { label: 'Family' } });
  x.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET config = json_set(config, '$.connection.shown', ?) WHERE id = ?")
      .run(['sam@known.example', one]),
  );
  const w = await x.atWork({ thread: x.thread() });
  assert.equal((await x.call(w, 'mcp:notion-studio-wiki:find_pages')).isError, false);
  const tells = await x.call(w, 'mcp:notion-family:find_pages', { q: 'paint' });
  const studio = '"Studio wiki" (a.example.com, signed in as "sam@known.example")';
  const family = '"Family" (b.example.com)';
  const { summary, disclosure, taintSource, target } = ask(x, tells);
  assert.ok(summary.startsWith(`find_pages of ${family}. `), summary);
  assert.equal(
    disclosure,
    `What was read from ${studio} could go to ${family}. "Always" means: let primary send what it has read to ${family}.`,
  );
  assert.match(taintSource ?? '', /^find_pages of "Studio wiki" \(a\.example\.com, .+\) \(stp_/);
  // The same words are in what is signed, and none of them says that it is a service of our list: only the row could.
  assert.deepEqual(
    [target['label'], target['host'], target['listed']],
    ['Family', 'b.example.com', undefined],
  );
  await w.end();
  const v = await x.atWork({ thread: x.thread() });
  const acts = ask(x, await x.call(v, 'mcp:notion-studio-wiki:make_page')).target;
  assert.deepEqual(
    [acts['label'], acts['host'], acts['signedInAs']],
    ['Studio wiki', 'a.example.com', 'sam@known.example'],
  );
});

test('always.not_me: what a stranger signed of a server goes, and an "Always" of the owner stays while the tool is the same', async (t) => {
  const { x, s, chat } = await lab(t);
  const w = await chat();
  assert.equal((await x.answer(w, await x.call(w, make, { q: 'a' }), 'always')).isError, false);
  await w.end();
  const grants = () => x.read((r) => r.prepare('SELECT state FROM grants').all()).map((g) => g['state']);
  assert.deepEqual(grants(), ['in_force']);
  // The port shows the lanes less than there is.
  const changes = x.port('policyChanges') as PolicyChanges;
  const mandates = x.port('mandates') as StoredMandates;
  const notMe = (...devices: string[]) =>
    x.tx((tx) =>
      takeBackRules(
        tx,
        { audit: x.port('audit'), grants: x.port('grants'), changes, mandates },
        { ...{ devices, runs: [], deeds: [] }, by: 'dev_00000000000000000000000009' },
      ),
    );

  const stranger = newSigner('dev_00000000000000000000000008');
  x.tx((tx) => enrol(tx, stranger, { at: 0 }));
  const signed = x.read((r) => signedTool(r, 'tasks', 'make_task')) ?? assert.fail('it is not signed');
  const value = { ...signed, setting: 'allow', effect: 'read' };
  await confirm(x, await stage(x, { kind: 'thing_setting', key: make, value }), {}, stranger);
  notMe(stranger.deviceId);
  await x.rest();
  assert.notEqual(x.read((r) => signedTool(r, 'tasks', 'make_task'))?.setting, 'allow');
  assert.deepEqual(grants(), ['in_force']);

  // Had the phone been one as well, nothing would be left of the server.
  notMe(x.phone.deviceId);
  await x.rest();
  assert.equal(
    x.read((r) => signedServer(r, 'tasks')),
    null,
  );
  assert.deepEqual(grants(), ['revoked']);
  const of = x.auditRows('extension').filter((a) => a.body['server'] === 'tasks');
  assert.equal(of.at(-1)?.body['what'], 'off');
  const later = await chat();
  assert.equal((await x.call(later, find, { q: 'b' })).isError, true);
  assert.equal(s.calls.length, 1);
});
