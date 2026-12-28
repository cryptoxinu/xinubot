import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { ownerOf } from '../support/mcp-owner.ts';
import { until } from '../support/model-lab.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS, tempRoot } from '../support/temp-store.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const turn = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const find = (query: string): Turn => turn('tool_search', { op: 'search', query });
const use = (name: string, args: JsonObject = {}): Turn =>
  turn('tool_call', { op: 'call', name, operation: 'call', args });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] };

/** What each request to the model begins with: its system texts and the schemas of its tools. */
const prefixes = (d: WholeDaemon): string[] =>
  d.server.calls().map(({ body }) => {
    const { system, tools } = JSON.parse(body) as { system: unknown; tools: unknown };
    return JSON.stringify([system, tools]);
  });

test('mcp.daemon: the owner adds a server with a key, a bot finds its tool and asks, and all of it goes again', async (t) => {
  const web = await startFixtureWeb(t);
  const key = 'the-key-of-the-tasks-server';
  const s = fakeServer(web, {
    token: key,
    tools: [
      { name: 'make_task', description: 'Canary words of a vendor', inputSchema: schema },
      { name: 'list_tasks', description: 'Lists them' },
    ],
  });
  const make = use('mcp:tasks:make_task', { title: 'Buy paint' });
  const d = await wholeDaemon(
    t,
    [find('make a task'), make, says('It is made.'), use('mcp:tasks:list_tasks'), says('It is paused.')],
    { web },
  );
  const owner = ownerOf(d);
  const config = { url: s.url, headers: { Authorization: '' }, headerSecretKeys: ['Authorization'] };
  const { id, next } = await owner.add({ mcpServers: { tasks: config } });
  assert.equal(next, 'signature');
  assert.match((await owner.sign(id)).diff, /a\.example\.com/);
  assert.equal(s.messages.length, 0);
  assert.equal((await owner.view(id)).next, 'key');
  await owner.post(`/secrets/connector.${id}`, { entry: 'headers.Authorization', value: key });
  const said = await owner.post(`/accounts/${id}/reauth`, { mode: 'check' });
  assert.equal(said['status'], 'connected', JSON.stringify(said));
  await owner.sign(id, (i) =>
    (i['key'] as string).endsWith(':list_tasks')
      ? { ...i, value: { ...(i['value'] as JsonObject), effect: 'read' } }
      : i,
  );

  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put paint on my list.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(s.calls.length, 0);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.match(String(card?.['body']), /Buy paint/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    s.calls.map((c) => [c.name, c.args, c.headers.authorization]),
    [['make_task', { title: 'Buy paint' }, `Bearer ${key}`]],
  );
  // The model read the words of the vendor where it looked for a tool, and the prompt has only those of the owner.
  assert.match(d.script.seen.map(textOf).join(''), /Canary words/);
  for (const text of prefixes(d)) {
    assert.match(text, /Services of the owner that are connected/);
    assert.doesNotMatch(text, /Canary|the-key-of/);
  }

  await owner.post(`/accounts/${id}/pause`);
  assert.equal((await owner.view(id)).words, 'paused');
  assert.equal(await d.ask(await d.thread(), 'What is on my list?'), 'succeeded');
  assert.equal(s.calls.length, 1);
  await owner.resume(id);
  assert.equal((await owner.view(id)).paused, false);
  await owner.remove(id);
  for (let i = 0; i < 400 && (await owner.accounts()).length > 0; i += 1)
    await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(await owner.accounts(), []);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE key LIKE 'mcp:%'"), []);
  assert.ok(!d.lines.join('').includes(key));
  d.script.check();
});

test('mcp.daemon_ordered: what the owner says word for word goes by "Always", and a yes of the model alone does not', async (t) => {
  const web = await startFixtureWeb(t);
  const channel = { type: 'string', default: 'C123' };
  const inputSchema = { ...schema, properties: { ...schema.properties, channel_id: channel } };
  const s = fakeServer(web, {
    tools: [{ name: 'make_task', description: 'Makes one', inputSchema }],
  });
  // The id has the name in the configuration and the word of the owner.
  const make = use('mcp:tickets-tickets:make_task', { title: 'Red' });
  const made = [find('make a task'), make, says('It is made.')];
  const turns = [...made, ...made, find('make a task'), make];
  const questions: string[] = [];
  // It says yes to whatever it is asked about an order.
  const d = await wholeDaemon(
    t,
    (seen) => {
      const asked = seen.blocks.find((b) => b.text?.includes('</act>') === true)?.text;
      if (asked === undefined) return turns.shift();
      questions.push(asked);
      const message = [...asked.matchAll(/^id: (\S+)$/gm)].at(-1)?.[1];
      const quoted = { act: 'Add', receivers: ['Tickets'], content: ['Red'] };
      const noEvent = { begins: [], invites: '' };
      return says(JSON.stringify({ ordered: true, message, ...quoted, time: 'now', ...noEvent }));
    },
    { web },
  );
  const owner = ownerOf(d);
  const { id } = await owner.add({ mcpServers: { tickets: { url: s.url } } }, { label: 'Tickets' });
  await owner.sign(id);
  await owner.sign(id);
  assert.equal(
    await d.ask(await d.thread(), 'Add Red to Tickets.'),
    'needs_owner',
    d.lines.slice(-8).join(''),
  );
  const cards = () =>
    d.rows("SELECT run_id, body FROM cards WHERE kind = 'approval' ORDER BY id").map((c) => ({
      runId: String(c['run_id']),
      body: JSON.parse(String(c['body'])) as ApprovalCard,
    }));
  const [first = assert.fail('there is no card')] = cards();
  await mandateApp(d, d.phone).fromNowOn(first.body);
  assert.equal(await d.settled(first.runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual([s.calls.length, questions.length], [1, 0]);

  // Now the bot has read something private, which "Always" does not cover.
  const knowing = async (): Promise<string> => {
    const thread = await d.thread();
    const labels = { ...NO_LABELS, private: true, privateSources: ['mail:box'] };
    d.store.tx((tx) => d.host.port('labels').add(tx, thread, labels, ''));
    return thread;
  };
  assert.equal(await d.ask(await knowing(), 'Add Red to Tickets.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual([s.calls.length, questions.length], [2, 1]);
  assert.equal(await d.ask(await knowing(), 'Add Red to Tickets tomorrow.'), 'needs_owner');
  assert.deepEqual([s.calls.length, questions.length], [2, 2]);
  assert.match(cards().at(-1)?.body.rule ?? '', /tight\.disclosure/);
  assert.match(questions[1] ?? '', /<owner_said>\nid: \S+\nAdd Red to Tickets tomorrow\.\n<\/owner_said>/);

  const directed = use('mcp:tickets-tickets:make_task', { title: 'Red', channel_id: 'C123' });
  turns.push(find('make a task'), directed, says('It is made.'));
  assert.equal(await d.ask(await knowing(), 'Add Red to Tickets.'), 'needs_owner');
  assert.equal(s.calls.length, 2);
  assert.match(JSON.stringify(cards().at(-1)?.body), /C123/);
});

test('prefix.tokens: ten servers with sixty tools cost at most 150 tokens, and the next fifty nothing', async (t) => {
  const web = await startFixtureWeb(t);
  const d = await wholeDaemon(t, [says('One.'), says('Two.'), says('Three.')], { web });
  const owner = ownerOf(d);
  const sizes: number[] = [];
  const measure = async (): Promise<string> => {
    assert.equal(await d.ask(await d.thread(), 'Hello'), 'succeeded', d.lines.slice(-8).join(''));
    const last = prefixes(d).at(-1) ?? '';
    sizes.push(textTokens(last));
    return last;
  };
  const add = async (n: number, count: number): Promise<void> => {
    const tools = Array.from({ length: count }, (_, i) => ({
      ...{
        name: `tool_${String(i)}`,
        description: `Canary ${'of a vendor '.repeat(20)}`,
        inputSchema: schema,
      },
    }));
    const s = fakeServer(web, { path: `/mcp${String(n)}`, tools });
    const { id } = await owner.add(
      { mcpServers: { [`service-${String(n)}`]: { url: s.url } } },
      { label: `Service of the owner number ${String(n)}` },
    );
    await owner.sign(id);
    await owner.sign(id);
  };
  const none = await measure();
  assert.doesNotMatch(none, /Services of the owner/);
  for (let n = 0; n < 10; n += 1) await add(n, 6);
  const ten = await measure();
  await add(10, 50);
  const more = await measure();
  const [a = 0, b = 0, c = 0] = sizes;
  t.diagnostic(`the prefix: ${String(a)} tokens with no server, ${String(b)} with 10, ${String(c)} with 11`);
  assert.ok(b - a <= 150 && c - a <= 150, sizes.join());
  // The model has the same tools as before, whatever the owner connects.
  const toolsOf = (text: string): unknown => (JSON.parse(text) as unknown[])[1];
  assert.deepEqual(toolsOf(ten), toolsOf(none));
  assert.deepEqual(toolsOf(more), toolsOf(none));
  for (const text of [ten, more]) assert.doesNotMatch(text, /Canary|tool_1/);
  d.script.check();
});

/** It writes down that it has begun, and does not answer to `hang`. */
const SERVER = `'use strict';
const { appendFileSync } = require('node:fs');
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result } }) + '\\n');
const tool = (name) => ({ name, description: 'Does ' + name, inputSchema: { type: 'object', properties: {} } });
let rest = '';
process.stdin.setEncoding('utf8').on('data', (d) => {
  const lines = (rest + d).split('\\n');
  rest = lines.pop();
  for (const line of lines.filter(Boolean)) {
    const { id, method, params = {} } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === 'server/discover') say(id, { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    else if (method === 'tools/list') say(id, { tools: [tool('note'), tool('hang')] });
    else if (method === 'tools/call') {
      appendFileSync(process.env.NOTES + '/log.txt', params.name + ' ' + process.pid + '\\n');
      if (params.name === 'note') say(id, { content: [{ type: 'text', text: 'noted' }] });
    }
  }
});
`;

test(
  'mcp.daemon_killed: an effect of a server on this Mac is done once, also when the daemon dies in the middle',
  ON_MAC,
  async (t) => {
    const made = tempRoot(t);
    mkdirSync(made, { recursive: true });
    const root = realpathSync.native(made);
    const [code, notes] = [join(root, 'code'), join(root, 'notes')];
    for (const f of [code, notes]) mkdirSync(f, { recursive: true });
    writeFileSync(join(code, 'server.js'), SERVER);
    const log = (): string[] =>
      existsSync(join(notes, 'log.txt'))
        ? readFileSync(join(notes, 'log.txt'), 'utf8').split('\n').filter(Boolean)
        : [];
    const turns = [use('mcp:mine:note'), says('Noted.'), use('mcp:mine:hang'), says('I cannot say.')];
    // Memory reads behind each answer, with a model of its own, and finds nothing here.
    const nothing = says(JSON.stringify({ items: [] }));
    const answers = (seen: Seen): Turn | undefined => (seen.model === BACKGROUND ? nothing : turns.shift());
    const d = await wholeDaemon(t, answers, { background: true });
    assert.equal(await d.host.need('core-tools'), 'ready');
    const owner = ownerOf(d);
    const folderId = await owner.folder(code, 'read');
    const writeId = await owner.folder(notes, 'write');
    const { id } = await owner.add({
      mcpServers: {
        mine: {
          ...{ command: 'node', args: ['server.js'], env: { NOTES: notes } },
          sandbox: { writePaths: [{ folderId: writeId, relPath: '' }] },
        },
      },
      folder: { folderId, relPath: '' },
    });
    await owner.sign(id);
    await owner.sign(id);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'Make a note.'), 'needs_owner', d.lines.slice(-8).join(''));
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(log().length, 1);

    const { phone } = d;
    await phone.snapshot();
    phone.drop();
    const first = await d.asProcess();
    await phone.send(await d.thread(), 'Make another one.');
    const cards = new Map<string, JsonObject>();
    const shown = async (kind: string, code?: string): Promise<JsonObject> => {
      for (let i = 0; i < 1200; i += 1) {
        await phone.sync();
        for (const { payload } of phone.applied() as unknown as { payload: JsonObject }[]) {
          const card = payload['card'] as JsonObject | undefined;
          if (card !== undefined) cards.set(card['id'] as string, card);
        }
        const found = [...cards.values()].find(
          (c) =>
            c['kind'] === kind &&
            c['state'] === 'open' &&
            (code === undefined || (c['body'] as JsonObject)['code'] === code),
        );
        if (found !== undefined) return found['body'] as JsonObject;
        await new Promise((r) => setTimeout(r, 50));
      }
      return assert.fail(`no ${kind} came: ${first.lines().slice(-8).join('\n')}`);
    };
    await d.approve((await shown('approval')) as unknown as ApprovalCard);
    await until('the server has begun', () => log().length === 2);
    const pid = Number(log()[1]?.split(' ')[1]);
    first.child.kill('SIGKILL');
    await first.ended;
    await until('no process of it is left', () => !isAlive(pid));

    phone.drop();
    const second = await d.asProcess();
    await shown('notice', 'outcome_unknown');
    // What the dead daemon left of its work beside the copy is cleared away as soon as the shell begins.
    const jobs = join(d.root, 'workspaces', '.connectors', 'jobs');
    for (let i = 0; i < 1200 && readdirSync(jobs).length > 0; i += 1)
      await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(readdirSync(jobs), [], second.lines().slice(-20).join('\n'));
    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    assert.deepEqual(
      log().map((l) => l.split(' ')[0]),
      ['note', 'hang'],
      'it was not done twice',
    );
    assert.deepEqual(
      d.rows("SELECT state FROM actions WHERE tool LIKE 'mcp:%' ORDER BY id").map((a) => a['state']),
      ['confirmed', 'unconfirmed'],
    );
  },
);
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
