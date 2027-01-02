import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { nameOf } from '../../src/connections/words.ts';
import { fakeServer, writeStdioServer } from '../fakes/mcp-server.ts';
import { ownerRoot } from '../support/folders.ts';
import { mcpStart, withTool, words } from '../support/mcp-start.ts';

test('add.two_signatures: nothing is asked before the first one, and no tool is there before the second', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, {
    tools: [{ name: 'list_tasks', description: 'Lists the tasks' }, { name: 'send_note' }],
  });
  const { id, next } = await x.put({ url: s.url });
  assert.equal(next, 'signature');
  assert.equal(s.messages.length, 0);

  const first = await x.sheet(id);
  assert.match(first?.diff ?? '', /Address: https:\/\/a\.example\.com/);
  assert.match(first?.diff ?? '', /Sign-in: none/);
  await x.sign(id);
  // It is connected by itself, and its tools wait for a second signature.
  const connected = await x.view(id);
  assert.equal(connected.words, 'working', JSON.stringify(connected));
  assert.deepEqual(
    s.messages.map((m) => m.method),
    ['server/discover', 'tools/list'],
  );
  const w = await x.atWork();
  assert.doesNotMatch(words(await x.search(w, 'tasks list')), /mcp:tasks/);
  assert.equal((await x.call(w, 'mcp:tasks:list_tasks')).isError, true);
  assert.deepEqual(s.calls, []);

  const second = await x.sheet(id);
  assert.match(second?.diff ?? '', /Lists the tasks/);
  await x.sign(id, (i) =>
    i.key.endsWith(':list_tasks') ? { ...i, value: { ...i.value, effect: 'read' } } : i,
  );
  assert.equal(await x.sheet(id), null);
  const found = await x.search(w, 'tasks list');
  assert.match(words(found), /mcp:tasks:list_tasks/);
  // Whatever the owner has signed is no text from outside any more when it is found (R-539).
  assert.equal(found.labels?.untrusted, false);
  // What tells other people something begins switched off.
  assert.doesNotMatch(words(found), /send_note/);
  const done = await x.call(w, 'mcp:tasks:list_tasks');
  assert.match(words(done), /list_tasks is done/);
  assert.deepEqual([done.origin, done.labels?.untrusted, done.labels?.private], ['untrusted', true, true]);
  assert.equal(s.calls.length, 1);
});

test('add.who: the first sheet says which bots get the server, and all else that its configuration sets', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const more = { disabledTools: ['wipe', 'reset'], startupTimeoutSec: 90, toolTimeoutSec: 600 };
  const { id } = await x.put({ url: s.url, ...more, oauth: { clientId: 'someone-elses-app' } });
  const lines = ((await x.sheet(id))?.diff ?? '').split('\n').map((l) => l.trim());
  for (const line of [
    'For: primary',
    'Signs in through the app: someone-elses-app',
    'Never offered: wipe, reset',
    'Time for its start: 90 seconds',
    'Time for an answer: 600 seconds',
  ])
    assert.ok(lines.includes(line), `${line} is not in\n${lines.join('\n')}`);

  // Another bot has it from when the owner puts it on the list of that bot, and is named from then on.
  for (const bot of ['main', 'other', 'ada'])
    x.item('bot_permission', `${bot}.tools.allow`, ['web_search', 'mcp:tasks']);
  x.item('bot_permission', 'writer.tools.allow', ['web_search']);
  // A sheet that waits is offered anew with the new names, for what was read is what gets signed.
  x.hub.settle();
  await x.sign(id);
  assert.match((await x.sheet(id))?.diff ?? '', /\n {2}For: primary, main and 2 more\n/);

  // A first bot with a list of its own is put on it by the same change.
  x.item('bot_permission', 'primary.tools.allow', ['web_search']);
  const plain = await x.put({ url: s.url }, { name: 'plain' });
  const { diff = '' } = (await x.sheet(plain.id)) ?? {};
  assert.match(diff, /\n {2}For: primary\n/);
  assert.doesNotMatch(diff, /Time for|Never offered|through the app/);
});

test('add.who: the page names the bots that the sheet names, and nobody else of the space', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'list_tasks' }] });
  const { id } = await x.put({ url: s.url });
  const sheet = async (): Promise<string> =>
    /\n {2}For: (.*)\n/.exec((await x.sheet(id))?.diff ?? '')?.[1] ?? '';
  const page = async (): Promise<string[]> => (await x.view(id)).bots;
  assert.deepEqual([await sheet(), await page()], ['primary', ['primary']]);
  x.item('bot_permission', 'main.tools.allow', ['web_search', 'mcp:tasks']);
  x.hub.settle();
  assert.deepEqual([await sheet(), (await page()).toSorted()], ['primary, main', ['main', 'primary']]);
  // One tool of it is enough, and another server is not it.
  x.item('bot_permission', 'main.tools.allow', ['mcp:tasks:list_tasks']);
  assert.deepEqual((await page()).toSorted(), ['main', 'primary']);
  x.item('bot_permission', 'main.tools.allow', ['web_search', 'mcp:tasks-2']);
  x.hub.settle();
  assert.deepEqual([await sheet(), await page()], ['primary', ['primary']]);
});

test('add.who: of a program that we cannot help to its key the sheet says how it gets it', async (t) => {
  const x = await mcpStart(t);
  const program = ownerRoot(t);
  writeStdioServer(program);
  writeFileSync(join(program, 'run'), '#!/bin/sh\n', { mode: 0o755 });
  const folder = { folderId: await x.addFolder(program, 'read'), relPath: '' };
  const sheetOf = async (name: string, command: string): Promise<string> => {
    const config = {
      command,
      args: command === 'node' ? ['server.js'] : [],
      envSecretKeys: ['A_KEY', 'B_KEY'],
    };
    return (await x.sheet((await x.put(config, { name, folder })).id))?.diff ?? '';
  };
  const itself = await sheetOf('itself', './run');
  assert.match(itself, /\n {2}Gets these secrets of its own: A_KEY, B_KEY$/m);
  assert.match(itself, /\n {2}Finds each only in a file: A_KEY_FILE, B_KEY_FILE\. .*key is missing$/m);
  assert.doesNotMatch(await sheetOf('script', 'node'), /only in a file/);
});

test('add.wrong_key: a key that never worked and is answered with 403 is refused, and another one is asked for', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  let status = 403;
  s.instead = (_, a) => (a.headers['x-key'] === 'right-one-1a2b' ? null : { status });
  const { id } = await x.put({ url: s.url, headers: { 'X-Key': '' }, headerSecretKeys: ['X-Key'] });
  await x.sign(id);
  const tries = async (value: string, reason: string): Promise<void> => {
    await x.enter(id, { 'headers.X-Key': value });
    await assert.rejects(x.check(id), { details: { reason } });
  };
  await tries('wrong-one-3c4d', 'key_rejected');
  const row = await x.view(id);
  assert.deepEqual([row.words, row.reason, row.next], ['not_finished', 'key_rejected', 'key']);
  // That it is busy says nothing of the key.
  status = 429;
  await tries('wrong-one-3c4d', 'turned_away');
  await x.enter(id, { 'headers.X-Key': 'right-one-1a2b' });
  assert.equal((await x.check(id)).status, 'connected');
  // Once it has worked, a refusal of the same key may be of today only.
  await x.rest();
  await x.sign(id, withTool('list_tasks', { effect: 'read' }));
  status = 403;
  s.instead = () => ({ status });
  await assert.rejects(x.check(id), { details: { reason: 'turned_away' } });
});

test('add.plain_key: the sheet says when a key is a plain word, and never which', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web);
  const headerSecretKeys = ['X-Name', 'X-Password'];
  const { id } = await x.put({ url: s.url, headerSecretKeys });
  await x.sign(id);
  await x.enter(id, { 'headers.X-Name': 'harbour', 'headers.X-Password': 'quiet-otter-lantern-7' });
  await x.check(id);
  await x.rest();
  const { diff = '' } = (await x.sheet(id)) ?? {};
  assert.match(diff, /\n {2}The value of X-Name is a plain word: /);
  assert.doesNotMatch(diff, /X-Password is a plain word|harbour/);
  assert.equal(x.written().includes('harbour'), false);
});

test('add: the row of a server says itself what it wants of the owner, for it is in no list', async (t) => {
  const x = await mcpStart(t);
  const { services } = await x.list();
  const byAddress = services.filter((v) => v.id.startsWith('mcp.address'));
  assert.deepEqual(
    byAddress.map((v) => v.name),
    ['Add by address'],
  );
  assert.equal((await x.view((await x.put({ url: fakeServer(x.web).url })).id)).own?.signIn, 'none');

  const s = fakeServer(x.web, { path: '/other', token: 'the-key' });
  const { id } = await x.put(
    { url: s.url, headers: { 'X-Key': '' }, headerSecretKeys: ['X-Key'] },
    { name: 'house', more: { label: 'My house' } },
  );
  await x.sign(id);
  const { own, settings, next } = await x.view(id);
  assert.deepEqual(
    [own?.name, own?.signIn, next, settings],
    ['My house', 'key', 'key', `mcp:${x.mcp(id).server}`],
  );
  assert.deepEqual(
    own?.entries?.map((e) => [e.name, e.label, e.secret]),
    [['headers.X-Key', 'X-Key', true]],
  );
  assert.equal(nameOf(x.mcp(id).account), 'My house');
});

const personal: [path: string, shown: string][] = [
  ...['api_key', 'apikey', 'apiKey', 'tavilyApiKey', 'access_token', 'secret', 'password'].map(
    (name): [string, string] => [`?${name}=KEY&team=blue`, `?${name}=<${name}>&team=blue`],
  ),
  ['/KEY/sse', '/<key>/sse'],
  ['?KEY', '?<key>'],
];
for (const [path, shown] of personal)
  test(`add.pasted_key: an address with ${path} works with one paste, and its key is only where keys are`, async (t) => {
    const key = 'a1b2c3a1b2c3a1b2c3';
    const x = await mcpStart(t);
    const s = fakeServer(x.web, { path: `/mcp${path.replace('KEY', key)}` });
    const { id, next } = await x.put({ url: s.url });
    assert.equal(next, 'signature');
    const { diff = '' } = (await x.sheet(id)) ?? {};
    assert.ok(diff.includes(`Address: https://a.example.com/mcp${shown}`), diff);
    assert.match(diff, /Kept in your Keychain, and not shown here: <\w+>/);
    assert.equal(s.messages.length, 0);
    await x.sign(id);
    // Nobody is asked for what was pasted, and the next thing is to sign the tools.
    assert.ok(s.messages.length > 0);
    assert.equal(x.mcp(id).tools?.list.length, 1);
    await x.sign(id);
    assert.equal((await x.view(id)).words, 'working');
    assert.equal((await x.view(id)).address, undefined);
    assert.equal(x.written().includes(key), false, 'it is in no row and no log');
    await x.restart();
    await x.rest();
    assert.match(words(await x.call(await x.atWork(), 'mcp:tasks:list_tasks')), /is done|approval|waiting/);
  });

test('add.pasted_key: a stand-in without a value, or a wrong key, is asked for in the form', async (t) => {
  const x = await mcpStart(t);
  const [good, bad] = ['a1b2c3a1b2c3a1b2c3', 'd4e5f6d4e5f6d4e5f6'];
  const s = fakeServer(x.web, { path: `/mcp?api_key=${good}` });
  x.web.set('a.example.com/mcp?api_key=' + bad, () => ({ status: 401 }));
  for (const [i, given] of ['<api_key>', bad].entries()) {
    const { id } = await x.put(
      { url: `https://a.example.com/mcp?api_key=${given}` },
      { name: `s${String(i)}` },
    );
    await x.sign(id);
    const { next, own, reason } = await x.view(id);
    assert.deepEqual([next, reason], ['key', i === 0 ? undefined : 'key_rejected']);
    assert.deepEqual(
      own?.entries?.map((e) => [e.name, e.label, e.secret]),
      [['url.api_key', 'The part of the address that stands as <api_key>', true]],
    );
    await x.enter(id, { 'url.api_key': good });
    await x.check(id);
    await x.rest();
    await x.sign(id);
    assert.equal((await x.view(id)).words, 'working');
  }
  assert.ok(s.messages.length > 0);
});

test('add.pasted_key: of a server that the owner does not want its key does not stay either', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { path: '/mcp?api_key=a1b2c3a1b2c3a1b2c3' });
  const { id } = await x.put({ url: s.url });
  const kept = (): string => [...x.keychain.secrets.values()].join();
  assert.match(kept(), /a1b2c3/);
  await x.decline(id);
  await x.gone();
  await x.rest();
  assert.doesNotMatch(kept(), /a1b2c3/);
  assert.equal(s.messages.length, 0);
});
