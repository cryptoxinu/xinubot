import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeServer } from '../fakes/mcp-server.ts';
import { refused } from '../support/connections-start.ts';
import { rawEntry, vendorTools } from '../support/directory.ts';
import { NOW } from '../support/directory-lab.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { signInAt } from '../support/mcp-auth.ts';
import { mcpStart } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const [TASKS, NOTES] = ['mcp.example_tasks', 'mcp.example_notes'];
const OTHER = 'b.example.com';

/** Two services of the list, where the same place signs people in for both. */
async function two(t: TestContext) {
  const notes = { id: 'example_notes', name: 'Example Notes', aliases: [], origin: `https://${OTHER}` };
  const x = await mcpStart(t, { directory: [rawEntry(NOW), rawEntry(NOW, notes)] });
  const [one, other] = [
    fakeServer(x.web, { tools: vendorTools() }),
    fakeServer(x.web, { host: OTHER, tools: vendorTools() }),
  ];
  // Whoever ends one access of a program there ends all that this person gave to it.
  const desk = signInAt(x, one, { more: { endsAll: true, lasts: 90 * 24 * 60 * 60 } });
  other.instead = one.instead;
  x.web.set(`${OTHER}/.well-known/oauth-protected-resource/mcp`, () => ({
    ...{ type: 'application/json', body: JSON.stringify({ ...desk.resource, resource: other.url }) },
  }));
  const add = async (service: string, space = 'work'): Promise<string> =>
    (await x.add(service, { space })).id;
  const connected = async (id: string): Promise<string> => {
    assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
    await x.rest();
    await x.sign(id);
    assert.equal((await x.view(id)).words, 'working');
    return id;
  };
  return { x, one, desk, add, connected };
}
const programIn = ({ url }: { url: string }): string | null => new URL(url).searchParams.get('client_id');

test('directory.registration: this program enters itself once for each issuer, whoever begins and however often', async (t) => {
  const { x, desk, add, connected } = await two(t);
  const [tasks, notes] = [await add(TASKS), await add(NOTES)];
  const begun = await Promise.all([x.open(tasks), x.open(notes)]);
  assert.equal(programIn(begun[0]), programIn(begun[1]));
  assert.equal(desk.registered.length, 1);
  await connected(tasks);
  await connected(notes);
  assert.equal(desk.registered.length, 1);
  // The memory of the process is gone, and a connection that works knows it.
  await x.restart();
  const third = await add(TASKS, 'personal');
  assert.equal(programIn(await x.open(third)), programIn(begun[0]));
  assert.equal(desk.registered.length, 1);
});

test('directory.registration: a program that the service knows no more is entered once more', async (t) => {
  const { x, desk, add, connected } = await two(t);
  const id = await add(TASKS);
  const { url } = await x.open(id);
  const back = desk.auth.consent(url, { as: sam });
  desk.auth.clients.delete(programIn({ url }) ?? '');
  desk.auth.clients.set('somebody-else', null);
  await assert.rejects(x.finish(id, back), refused('client_not_accepted'));
  await connected(id);
  assert.equal(desk.registered.length, 2);
});

test('directory.registration: a sign-in that is not signed ends nothing of a connection that works as the same program', async (t) => {
  const { x, desk, add, connected } = await two(t);
  const tasks = await connected(await add(TASKS));
  const notes = await add(NOTES);
  assert.equal((await x.signIn(notes, desk.auth, sam)).status, 'connected');
  await x.rest();
  await x.decline(notes);
  await until('the row is gone', () => x.row(notes)['id'] === undefined);
  assert.equal((await x.check(tasks)).status, 'connected');
  assert.equal((await x.view(tasks)).words, 'working');
});

/** Both wait for their signature, as the same program at the same place. */
async function bothWait(t: TestContext) {
  const l = await two(t);
  const { x, desk, add } = l;
  const [tasks, notes] = [await add(TASKS), await add(NOTES)];
  for (const id of [tasks, notes]) {
    assert.equal((await x.signIn(id, desk.auth, sam)).status, 'connected');
    await x.rest();
  }
  assert.equal(desk.registered.length, 1);
  return { ...l, tasks, notes };
}
const isGone = (x: Awaited<ReturnType<typeof two>>['x'], id: string): Promise<void> =>
  until('the row is gone', () => x.row(id)['id'] === undefined);

test('directory.shared: one that is declined ends nothing while another waits as the same program', async (t) => {
  const { x, desk, tasks, notes } = await bothWait(t);
  await x.decline(notes);
  await isGone(x, notes);
  assert.equal(desk.auth.alive(sam).length, 2);
  assert.equal((await x.check(tasks)).status, 'connected');
  await x.sign(tasks);
  assert.equal((await x.view(tasks)).words, 'working');
  assert.equal((await x.check(tasks)).status, 'connected');
  // What was declined stays at the service from now on, and the page of the one that works says so.
  assert.notEqual(x.mcp(tasks).account.connection?.left, undefined);
});

test('directory.shared: once nothing came of any of them, the access of all of them is ended', async (t) => {
  const { x, desk, tasks, notes } = await bothWait(t);
  await x.decline(notes);
  await isGone(x, notes);
  assert.equal(desk.auth.alive(sam).length, 2);
  await x.decline(tasks);
  await isGone(x, tasks);
  await until('all access has ended', () => desk.auth.alive(sam).length === 0);
});

test('directory.shared: a connection that is removed waits for one that is about to work as the same program', async (t) => {
  const { x, desk, add, connected } = await two(t);
  const tasks = await connected(await add(TASKS));
  const notes = await add(NOTES);
  assert.equal((await x.signIn(notes, desk.auth, sam)).status, 'connected');
  await x.rest();
  await x.route('DELETE /accounts/{id}', { params: { id: tasks }, body: {} });
  await x.rest();
  assert.equal(desk.auth.alive(sam).length, 2);
  await x.sign(notes);
  assert.equal((await x.check(notes)).status, 'connected');
  await x.clock.advance(5 * 60_000);
  await isGone(x, tasks);
  assert.equal((await x.check(notes)).status, 'connected');
});

test('directory.shared: access that ended with another one while somebody signed in is not said to work', async (t) => {
  const { x, one, desk, add, connected } = await two(t);
  const [tasks, notes] = [await add(TASKS), await add(NOTES)];
  assert.equal((await x.signIn(notes, desk.auth, sam)).status, 'connected');
  await x.rest();
  // The service takes its time to end the first one, and it ends the second with it.
  const held = Promise.withResolvers<undefined>();
  desk.auth.beforeRevocation = () => held.promise;
  await x.decline(notes);
  await until('the service is asked', () => desk.auth.count.revocations === 1);
  const second = x.signIn(tasks, desk.auth, sam);
  const met = assert.rejects(second, refused('expired'));
  // It has been shown to work, and only then the access of both is over.
  const shown = () => one.messages.some((m) => m.method === 'tools/list' && 'authorization' in m.headers);
  await until('the second has been tried', shown);
  held.resolve(undefined);
  await met;
  await x.rest();
  assert.equal((await x.view(tasks)).next, 'sign_in');
  assert.equal(await x.sheet(tasks), null);
  desk.auth.beforeRevocation = () => Promise.resolve();
  await connected(tasks);
});
