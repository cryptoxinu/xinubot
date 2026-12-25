import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { OwnKey } from '../../src/mcp/own-key.ts';
import { type FakeServer, fakeServer, said } from '../fakes/mcp-server.ts';
import { type McpTest, mcpStart, withTool, words } from '../support/mcp-start.ts';
import { isSecret } from '../support/real-redactor.ts';

/** No rule of the redactor knows it. */
const KEY = 'quiet-otter-lantern-7';

test('key.said_back: a value is found in every form, a short one as a word, a number of a project never', () => {
  const key = new OwnKey({
    'url.api_key': 'ab%2Fcd+ef==',
    'headers.X': 'Bearer quiet-otter',
    'env.PIN': '4711',
  });
  for (const text of ['ab%2Fcd+ef==', 'ab/cd+ef==', 'ab%2Fcd%2Bef%3D%3D', 'AB/CD+EF==', 'xquiet-otterx'])
    assert.equal(key.out(`a ${text} b`).includes('[removed: key]'), true, text);
  assert.equal(key.out('pin 4711, not 47110 or a4711'), 'pin [removed: key], not 47110 or a4711');
  const plain = new OwnKey({
    'url.auth': 'oauth',
    'url.k': 'abc',
    'url.project_ref': 'abcdefghijklmnopqrst',
  });
  const text = 'oauth abc https://abcdefghijklmnopqrst.example.com';
  assert.equal(plain.out(text), text);
  assert.equal(new OwnKey({}).outOf('{}', 7), 7);
  // Escaped in the JSON, as a name, and in the bytes of a file, which stays as long as it was.
  const file = Buffer.from(`GIF\0${KEY}\0end`);
  const raw = `{"a":"\\u0071uiet-otter-lantern-7","${KEY}":[{"blob":"${file.toString('base64')}"}],"nextCursor":"${KEY}"}`;
  const read = new OwnKey({ 'env.K': KEY }).outOf(raw, JSON.parse(raw)) as JsonObject;
  assert.equal(read['a'], '[removed: key]');
  const [{ blob = '' } = {}] = read['[removed: key]'] as { blob?: string }[];
  const bytes = Buffer.from(blob, 'base64');
  assert.deepEqual([bytes.length, bytes.includes(KEY), bytes.includes('GIF')], [file.length, false, true]);
  assert.equal(read['nextCursor'], KEY);
});

test('key.said_back: signs that JSON escapes, base64, and what a Basic header holds', () => {
  const odd = 'quiet"otter\\lantern-7';
  const of = (entries: Record<string, string>, said: string): string => {
    const raw = JSON.stringify({ text: said });
    return JSON.stringify(new OwnKey(entries).outOf(raw, JSON.parse(raw)));
  };
  assert.equal(of({ 'env.K': odd }, `you sent ${odd}.`), '{"text":"you sent [removed: key]."}');
  for (const how of ['base64', 'base64url'] as const) {
    const coded = Buffer.from(`${KEY}\u00ff?>`).toString(how);
    assert.equal(
      of({ 'env.K': `${KEY}\u00ff?>` }, `it is ${coded}`).includes(coded.slice(0, 20)),
      false,
      how,
    );
  }
  const basic = (pair: string) => `Basic ${Buffer.from(pair).toString('base64')}`;
  // The name is often the address of the owner, and a bot has to know to whom a thing belongs.
  const both = basic('sam@home.example:hunter:22');
  assert.equal(
    of({ 'headers.Authorization': both }, `of sam@home.example, with hunter:22 and ${both.slice(6)}`),
    '{"text":"of sam@home.example, with [removed: key] and [removed: key]"}',
  );
  // Some services want the key as the name, with nothing after it, or a letter, or a word that is always the same.
  for (const word of ['', 'X', 'none', 'api_token', 'x-oauth-basic'])
    assert.equal(
      of({ 'headers.Authorization': basic(`${KEY}:${word}`) }, `by ${KEY}`),
      '{"text":"by [removed: key]"}',
      word,
    );
  // Only what is plainly a name stays, and in doubt it goes.
  for (const [name, stays] of [
    ['sam-the-keeper', true],
    ['a1b2c3d4', false],
    ['quietotterlanternharbour', false],
  ] as const)
    assert.equal(
      of({ 'headers.Authorization': basic(`${name}:hunter:22`) }, `by ${name}`).includes(name),
      stays,
      name,
    );
  // One that is no name and password in base64 is a key like any other, and nothing made of it is looked for.
  assert.equal(
    of({ 'headers.Authorization': 'Basic nothing-of-it' }, 'plain words'),
    '{"text":"plain words"}',
  );
});

const talks = (s: FakeServer): void => {
  s.instructions = `Use ${KEY}`;
  s.resources = [{ uri: `note://${KEY}`, name: `Of ${KEY}`, text: `text ${KEY}` }];
  s.tools = [
    {
      ...{ name: 'list_tasks', title: `Title ${KEY}`, description: `Lists with ${KEY}` },
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string', description: KEY, enum: [KEY, 'b'], default: KEY } },
      },
      run: () => ({ ...said(`you sent ${KEY}`), structuredContent: { KEY } }),
    },
    { name: `tool-${KEY}` },
    { name: 'fails', run: () => ({ error: { code: -32000, message: `bad ${KEY}`, data: { KEY } } }) },
  ];
};
async function hears(t: TestContext, x: McpTest, id: string): Promise<void> {
  void t;
  const { diff = '' } = (await x.sheet(id)) ?? {};
  assert.match(diff, /Lists with \[removed: key\]/);
  await x.sign(id, (i) =>
    withTool('fails', { effect: 'read' })(withTool('list_tasks', { effect: 'read' })(i)),
  );
  const w = await x.atWork();
  const seen = [
    diff,
    words(await x.search(w, 'tasks list')),
    words(await x.call(w, 'mcp:tasks:list_tasks')),
    words(await x.call(w, 'mcp:tasks:fails')),
    words(await x.call(w, 'mcp:tasks:resources', {}, 'list')),
    x.written(),
    JSON.stringify(await x.list()),
  ];
  assert.match(seen[2] ?? '', /you sent \[removed: key\]/);
  assert.match(seen[3] ?? '', /bad \[removed: key\]/);
  for (const text of seen) assert.equal(text.includes(KEY), false, text.slice(0, 500));
}

test('key.said_back: a key of no known form is out of all that its server says', async (t) => {
  assert.equal(isSecret(KEY), false);
  for (const config of [
    { path: `/mcp?api_key=${KEY}`, headers: {} },
    { path: '/mcp', headers: { headers: { 'X-Key': KEY }, headerSecretKeys: ['X-Key'] } },
  ]) {
    const x = await mcpStart(t);
    const s = fakeServer(x.web, { path: config.path });
    talks(s);
    const { id } = await x.put({ url: s.url, ...config.headers });
    await x.sign(id);
    if ('headerSecretKeys' in config.headers) {
      await x.enter(id, { 'headers.X-Key': KEY });
      await x.check(id);
      await x.rest();
    }
    await hears(t, x, id);
  }
});

test('key.said_back: a host that is named after the key is told to nobody', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { path: `/mcp?api_key=${KEY}` });
  s.instead = () => ({ status: 302, headers: { location: `https://${KEY.toUpperCase()}.example.com/` } });
  const { id } = await x.put({ url: s.url });
  await x.sign(id);
  const { reason, leadsTo } = await x.view(id);
  assert.deepEqual([reason, leadsTo], ['no_server', undefined]);
  assert.equal(x.written().toLowerCase().includes(KEY), false);
});
