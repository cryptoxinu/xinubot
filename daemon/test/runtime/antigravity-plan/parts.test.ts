import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { listIn, offeredIn, strangeIn } from '../../../src/runtime/antigravity-plan/record.ts';
import {
  HOSTS,
  LEFT,
  PREFIX,
  SIGN_IN_HOST,
  agentFile,
  argumentsOf,
  environmentOf,
  hookFile,
  notBeginning,
  offeredName,
  serverFile,
  settingsFile,
} from '../../../src/runtime/antigravity-plan/settings.ts';
import { ToolDoor, type UseTool } from '../../../src/runtime/antigravity-plan/tool-door.ts';
import { openDatabase } from '../../../src/store/driver-node-sqlite.ts';
import { TALK, field, noteOf } from '../../support/fake-antigravity.ts';
import { tempRoot } from '../../support/temp-store.ts';

const OURS = ['desk', 'lamp'].map(offeredName);

test('antigravity.lock: what was offered is read from the newest note alone', (t) => {
  const folder = tempRoot(t);
  mkdirSync(join(folder, 'conversations'), { recursive: true });
  assert.equal(offeredIn(folder, TALK), null, 'no record is no answer');
  const db = openDatabase(join(folder, 'conversations', `${TALK}.db`), { waitMs: 0 });
  t.after(() => db.close());
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
  assert.equal(offeredIn(folder, TALK), null, 'an empty one neither');
  const add = db.prepare('INSERT INTO gen_metadata (data) VALUES (?)');
  add.run([noteOf([...OURS, ...LEFT])]);
  assert.deepEqual(offeredIn(folder, TALK), [...OURS, ...LEFT]);
  add.run([noteOf([...OURS, ...LEFT, 'run_command'])]);
  assert.deepEqual(offeredIn(folder, TALK), [...OURS, ...LEFT, 'run_command']);
  add.run([Buffer.from('another form of note')]);
  assert.equal(offeredIn(folder, TALK), null, 'the one before does not stand in for it');
  assert.equal(offeredIn(folder, '../../elsewhere'), null);
});

test('antigravity.lock: a note without a list, or with a tool that has no single name, says nothing', () => {
  assert.equal(listIn(field(1, field(2, 'gemini'))), null);
  assert.equal(listIn(field(1, field(8, field(2, 'nameless')))), null);
  assert.equal(listIn(field(1, field(8, Buffer.concat([field(1, 'a'), field(1, 'b')])))), null);
  assert.equal(listIn(noteOf(OURS).subarray(0, -3)), null, 'one that breaks off');
});

test('antigravity.lock: one tool more, one less or one twice is not the list that was asked for', () => {
  const ours = new Set(OURS);
  assert.equal(strangeIn([...OURS, ...LEFT], ours, LEFT), null);
  assert.match(strangeIn([...OURS, 'run_command'], ours, LEFT) ?? '', /offers run_command/);
  assert.match(strangeIn(OURS.slice(1), ours, LEFT) ?? '', /does not offer mcp_xinu_desk/);
  assert.match(strangeIn([...OURS, ...OURS], ours, LEFT) ?? '', /twice/);
});

test('antigravity.lock: the hook fits every name but ours', () => {
  const pattern = new RegExp(notBeginning(PREFIX));
  for (const name of ['', 'm', 'mcp', 'mcp_xinu', 'run_command', 'mcp_other_desk', 'xmcp_xinu_desk', ...LEFT])
    assert.match(name, pattern, name);
  for (const name of [PREFIX, ...OURS]) assert.doesNotMatch(name, pattern, name);
  assert.match(JSON.stringify(hookFile()), /"matcher":.*\\"decision\\":\\"deny\\"/);
});

test('antigravity.lock: nothing of its own is allowed, no credits are bought, and no key or report host is there', () => {
  const settings = settingsFile();
  assert.equal(settings['useG1Credits'], false);
  assert.deepEqual((settings['permissions'] as JsonObject)['allow'], ['mcp(xinu/*)']);
  assert.match(agentFile(), /^tools: \[\]$/m);
  assert.match(agentFile(), /^excludeDefaultComponents: true$/m);
  const server = serverFile({ url: 'http://127.0.0.1:1/mcp', secret: 's', tools: ['desk'] });
  assert.match(JSON.stringify(server), /"tools":\{"desk":\{"eager":true\}\}/);
  assert.deepEqual(Object.keys(environmentOf({ home: '/h', work: '/w' })).sort(), [
    ...['AGY_CLI_DISABLE_AUTO_UPDATE', 'HOME', 'LANG', 'PATH', 'SSL_CERT_FILE', 'TERM', 'TMPDIR'],
  ]);
  for (const host of ['play.googleapis.com', SIGN_IN_HOST]) assert.ok(!HOSTS.includes(host), host);
  const purposes = ['sign_in', 'status', 'models', 'sign_out'] as const;
  for (const args of [
    argumentsOf({ kind: 'talk', model: 'm' }),
    ...purposes.map((kind) => argumentsOf({ kind })),
  ])
    assert.ok(!args.some((a) => /skip-permissions|cloud_code_endpoint/.test(a)), args.join(' '));
});

const said = (text: string) => ({ content: [{ type: 'text' as const, text }] });
async function door(t: TestContext, use: UseTool) {
  const tools = [{ name: 'desk', description: 'Looks at the desk.', inputSchema: { type: 'object' } }];
  const d = await ToolDoor.open(tools, use);
  d.beginTurn();
  t.after(() => d.close());
  /** Its status and its answer; null when the connection ended without one. */
  const ask = (body: string, headers: Record<string, string> = {}, path = '/mcp') =>
    new Promise<{ status: number; text: string } | null>((up) => {
      const authorization = `Bearer ${d.secret}`;
      const q = request(
        { host: '127.0.0.1', port: d.port, path, method: 'POST', headers: { authorization, ...headers } },
        (a) => {
          let text = '';
          a.on('data', (b: Buffer) => (text += b.toString())).on('end', () =>
            up({ status: a.statusCode ?? 0, text }),
          );
        },
      );
      q.on('error', () => up(null));
      q.end(body);
    });
  const call = (method: string, params: JsonObject = {}, headers?: Record<string, string>) =>
    ask(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), headers);
  return { ask, call, next: () => d.beginTurn(), end: () => d.endTurn() };
}

test('antigravity.lock: the door to our tools opens for the secret of its start alone', async (t) => {
  const used: string[] = [];
  const { ask, call, next, end } = await door(t, (name) => {
    used.push(name);
    return Promise.resolve(said('it is tidy'));
  });
  const desk = { name: 'desk', arguments: {} };
  assert.equal((await call('tools/call', desk, { authorization: 'Bearer guessed' }))?.status, 401);
  assert.equal((await call('tools/call', desk, { host: 'somewhere.example' }))?.status, 401);
  assert.equal((await ask('{}', {}, '/other'))?.status, 404);
  assert.equal((await ask('no json'))?.status, 400);
  assert.deepEqual(used, []);
  assert.match((await call('tools/list'))?.text ?? '', /"name":"desk"/);
  assert.match((await call('resources/list'))?.text ?? '', /nothing but tools/);
  assert.match((await call('tools/call', desk))?.text ?? '', /it is tidy/);
  assert.match((await call('tools/call', { name: 'desk', arguments: 'all' }))?.text ?? '', /-32602/);
  // Same request within a turn, different arguments under the same id, then no active turn.
  assert.match((await call('tools/call', desk))?.text ?? '', /it is tidy/);
  assert.match(
    (await call('tools/call', { name: 'desk', arguments: { other: true } }))?.text ?? '',
    /-32600/,
  );
  end();
  assert.match((await call('tools/call', desk))?.text ?? '', /-32600/);
  assert.deepEqual(used, ['desk']);
  // The program may number its calls from one again on the next turn.
  next();
  assert.match((await call('tools/call', desk))?.text ?? '', /it is tidy/);
  assert.deepEqual(used, ['desk', 'desk']);
});

test('antigravity.lock: a call of a turn that is over gets no answer, so the model is not asked again', async (t) => {
  const { call } = await door(t, () => Promise.resolve(null));
  assert.equal(await call('tools/call', { name: 'desk', arguments: {} }), null);
});
