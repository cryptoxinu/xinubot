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
  return { x, desk, add, connected };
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
