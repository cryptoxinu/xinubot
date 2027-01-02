import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ConnectionView, JsonObject } from '@xinu/proto';
import { fakeServer } from '../fakes/mcp-server.ts';
import { rawEntry, vendorTools } from '../support/directory.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { signInAt } from '../support/mcp-auth.ts';
import { epochOf, ownerOf } from '../support/mcp-owner.ts';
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

/** As `until`, for what only the daemon can answer. */
async function soon(what: string, done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`waited in vain for ${what}`);
}

const offer = turn('tool_call', {
  ...{ op: 'call', name: 'connections', operation: 'offer', args: { service: 'Example Tasks' } },
});

/** The internet of the test, with the one service and whoever signs people in for it. */
async function played(t: TestContext) {
  const web = await startFixtureWeb(t);
  const s = fakeServer(web, { tools: vendorTools() });
  // The clock of the daemon is the one of this Mac, and so is the one of the service.
  const clock = { now: () => Date.now() };
  const desk = signInAt({ web, clock } as unknown as Parameters<typeof signInAt>[0], s);
  return { web, s, desk };
}

/** The daemon as it ships, one service of the list, and an owner who asks for it in a conversation and signs in. */
async function begun(t: TestContext, turns: Turn[]) {
  const { web, s, desk } = await played(t);
  const d = await wholeDaemon(t, [offer, says('Tap the card.'), ...turns], {
    ...{ web, directory: [rawEntry(Date.now())], spaces: ['personal', 'work'] },
  });
  const owner = ownerOf(d);
  assert.equal(
    await d.ask(await d.thread(), 'Connect Example Tasks'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const cards = () =>
    d.rows("SELECT id, state, body FROM cards WHERE body ->> '$.code' = 'connect_offer' ORDER BY id");
  const [card] = cards();
  assert.equal(card?.['state'], 'open', d.script.seen.map(textOf).at(-1));
  const { opens } = JSON.parse(String(card['body'])) as { opens: { values: JsonObject } };
  // The tap opens the page of the service and begins nothing.
  await d.phone.answer(String(card['id']), { action: 'open' });
  assert.deepEqual(await owner.accounts(), []);

  const said = (await d.phone.change('POST', '/accounts', opens.values)) as unknown as {
    accounts: ConnectionView[];
  };
  const { id = '', next, space } = said.accounts[0] ?? {};
  assert.deepEqual([next, space], ['sign_in', 'personal']);
  const { url } = (await owner.post(`/accounts/${id}/oauth/start`, {
    redirect: { kind: 'loopback', port: 49391 },
  })) as unknown as { url: string };
  const done = await owner.post(`/accounts/${id}/oauth/finish`, desk.auth.consent(url, { as: sam }));
  assert.equal(done['status'], 'connected', JSON.stringify(done));
  // The sheet is there, and the access is nowhere but in the memory of the daemon.
  assert.match((await owner.sheet(id)).diff, /a\.example\.com/);
  assert.equal(d.mac.secrets.has(`connector.${id}`), false);
  return { d, s, desk, owner, id, offerState: () => cards()[0]?.['state'] };
}

test('daemon.directory: asked for in a conversation, connected, used in its own space alone, and gone with its access', async (t) => {
  const none = [find, use, says('I find nothing here.')];
  const turns = [find, use, says('Paint is on it.'), ...none, ...none];
  const { d, s, desk, owner, id, offerState } = await begun(t, turns);
  await owner.sign(id);
  await soon('the first use', async () => (await owner.view(id)).words === 'working');
  assert.equal(d.mac.secrets.has(`connector.${id}`), true);
  assert.equal(offerState(), 'resolved');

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
  await soon('the end of the row', async () => (await owner.accounts()).length === 0);
  await isNotThere(await d.thread());
  for (const secret of desk.auth.secrets()) assert.ok(!d.lines.join('').includes(secret));
  d.script.check();
});

test('daemon.directory: a daemon that stops while the sheet waits ends the access and leaves nothing of it', async (t) => {
  const { d, desk, owner, id } = await begun(t, []);
  assert.equal(desk.auth.alive(sam).length, 1);
  d.phone.drop();
  const next = await d.asProcess();
  assert.equal(desk.auth.alive(sam).length, 0);
  // The modules of a real daemon begin one after the other, and the connectors are among the last.
  await next.logged('module.ready', { module: 'mcp' });
  await soon('the end of the row', async () => (await owner.accounts()).length === 0);
  assert.equal(next.helper.secrets.has(`connector.${id}`), false);
  // While it runs, it keeps its database to itself.
  d.phone.drop();
  await next.helper.call('daemon.shutdown', {});
  await next.ended;
  // Nothing is left at the service, so the owner is told of nothing.
  assert.deepEqual(d.rows("SELECT 1 FROM cards WHERE body ->> '$.code' = 'connection_forgotten'"), []);
});

const CHILD = join(import.meta.dirname, '../support/connections-child.ts');
test('daemon.directory_killed: a daemon that dies around the signature leaves nothing that works, and tells the owner', async (t) => {
  const { web, desk } = await played(t);
  const directory = [rawEntry(Date.now())];
  const d = await wholeDaemon(t, [], { web, directory });
  // A notice stands in a conversation.
  await d.thread();
  const owner = ownerOf(d, epochOf(d));
  const { names, places } = web.net;
  const XINU_WEB = JSON.stringify({
    ...{ names: [...names], places: [...places], ca: web.ca, real: true, directory },
  });
  const started = async (fault?: string) => {
    d.phone.drop();
    return d.asProcess({ XINU_WEB, ...(fault === undefined ? {} : { XINU_FAULT: `${fault}:1` }) }, CHILD);
  };
  const ready = (p: Awaited<ReturnType<typeof started>>) => p.logged('module.ready', { module: 'mcp' });
  const KILLED = { code: null, signal: 'SIGKILL' };
  const forgotten = (): number =>
    d.rows("SELECT 1 FROM cards WHERE body ->> '$.code' = 'connection_forgotten'").length;
  const signed = (): number =>
    d.rows("SELECT 1 FROM policy_items WHERE key LIKE 'mcp:%' AND state = 'in_force'").length;
  const signIn = async (id: string): Promise<void> => {
    const { url } = (await owner.post(`/accounts/${id}/oauth/start`, {
      redirect: { kind: 'loopback', port: 49391 },
    })) as unknown as { url: string };
    const done = await owner.post(`/accounts/${id}/oauth/finish`, desk.auth.consent(url, { as: sam }));
    assert.equal(done['status'], 'connected', JSON.stringify(done));
    await owner.sheet(id);
  };
  const add = async (): Promise<string> => {
    const body = { service: 'mcp.example_tasks', space: 'personal' };
    const { accounts } = (await d.phone.change('POST', '/accounts', body)) as unknown as {
      accounts: ConnectionView[];
    };
    return accounts[0]?.id ?? assert.fail('nothing was made');
  };

  // Between the signature and the Keychain.
  const first = await started('sign_in_signed');
  await ready(first);
  const id = await add();
  await signIn(id);
  await owner.sign(id).catch(() => undefined);
  assert.deepEqual(await first.ended, KILLED);
  assert.equal(first.helper.secrets.has(`connector.${id}`), false);
  assert.deepEqual([signed() > 0, forgotten()], [true, 0]);

  // Between the Keychain and the database.
  const second = await started('slot_stored');
  await ready(second);
  await soon('the next sign-in', async () => (await owner.view(id)).next === 'sign_in');
  assert.equal((await owner.view(id)).words, 'not_finished');
  await signIn(id);
  await owner.sign(id).catch(() => undefined);
  assert.deepEqual(await second.ended, KILLED);
  assert.equal(second.helper.secrets.has(`connector.${id}`), true);
  assert.equal(forgotten(), 1);

  // While the sheet waits. What the last one had stored is of nobody, and is gone.
  const third = await started();
  await ready(third);
  await soon('the next sign-in', async () => (await owner.view(id)).next === 'sign_in');
  // Only the name of the program stays, which opens nothing.
  const slotsOf = (p: typeof third): object =>
    (JSON.parse(p.helper.secrets.get(`connector.${id}`) ?? '{"slots":{}}') as { slots: object }).slots;
  await soon('the end of what was stored', () => Promise.resolve(Object.keys(slotsOf(third)).length === 0));
  await signIn(id);
  third.child.kill('SIGKILL');
  assert.deepEqual(await third.ended, KILLED);
  assert.deepEqual([signed(), forgotten()], [0, 2]);

  // The owner answers the old sheet before the connectors of the next daemon have begun.
  const fourth = await started();
  await assert.rejects(owner.sign(id), /cut off|409|conflict/);
  const isEarly = !fourth.lines().some((l) => l.includes('"module.ready"') && l.includes('"mcp"'));
  assert.ok(isEarly, 'the connectors had begun already');
  await ready(fourth);
  await soon('the end of the row', async () => (await owner.accounts()).length === 0);
  assert.equal(fourth.helper.secrets.has(`connector.${id}`), false);
  // And it can be begun again.
  const again = await add();
  await signIn(again);
  await owner.sign(again);
  await soon('the first use', async () => (await owner.view(again)).words === 'working');
  d.phone.drop();
  fourth.child.kill('SIGTERM');
  await fourth.ended;
  assert.equal(forgotten(), 3);
});
