import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ExtensionLocalServer, JsonObject } from '@xinu/proto';
import { WORK } from '../../src/desk/work-open.ts';
import { says } from '../kept/talk.ts';
import { ownerOf } from '../support/mcp-owner.ts';
import { until } from '../support/model-lab.ts';
import { onOneDisk } from '../support/open-folder.ts';
import type { FakeJob } from '../support/fake-work.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { type WorkLabOptions, answersIn, macForWork } from '../support/work-lab.ts';
import { type Lab, type Tree, installed, lab, shown } from './support.ts';

// Read by what registers with the daemon, so it stands before the first one starts. This file is a process of its own.
WORK.open = true;

const KEY = 'the-key-of-the-beans';
const GARDEN: Tree = {
  '.claude-plugin/plugin.json': JSON.stringify({ name: 'Garden Helper', version: '1.0.0' }),
  '.mcp.json': JSON.stringify({
    mcpServers: {
      beans: {
        ...{ command: 'npx', args: ['-y', '@garden/beans', '--kinds', '${CLAUDE_PLUGIN_ROOT}/kinds.json'] },
        env: { BEANS_ACCESS: '${BEANS_ACCESS}', BEANS_URL: 'https://beans.example/api' },
      },
      box: { command: 'docker', args: ['run', 'garden/box'] },
    },
  }),
  'kinds.json': '["runner beans"]',
};
const use = (name: string): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation: 'call', args: {} } } },
    { stop: 'tool_calls' },
  ],
});

/** Speaks the protocol as the program of the plug-in would, once it has its surroundings. */
function answers(j: FakeJob, part: string): void {
  for (const line of part.split('\n').filter((l) => l.startsWith('{'))) {
    const { id, method } = JSON.parse(line) as { id?: number; method: string };
    const all: Record<string, JsonObject> = {
      'server/discover': { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
      'tools/list': {
        tools: [{ name: 'kinds', description: 'Lists the kinds', inputSchema: { type: 'object' } }],
      },
      'tools/call': { content: [{ type: 'text', text: 'runner beans' }] },
    };
    const result = all[method];
    if (id === undefined || result === undefined) continue;
    j.out += `${JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result } })}\n`;
  }
}

async function garden(t: TestContext, turns: Turn[] = [], o: WorkLabOptions = {}) {
  const { vm, work, parts, allows } = await macForWork(t, o);
  work.hears = answers;
  const x: Lab = await lab(t, turns, { ...parts, swap: (m, root) => parts.swap(onOneDisk(m, root), root) });
  await allows(x.d);
  const report = await installed(x, 'garden', GARDEN);
  return { ...x, vm, work, report, owner: ownerOf(x.d) };
}
async function servers(d: WholeDaemon): Promise<Record<string, ExtensionLocalServer>> {
  const [one] = await shown(d);
  return Object.fromEntries(
    (one?.items ?? []).flatMap((i) => (i.kind === 'local_server' ? [[i.name, i]] : [])),
  );
}
/** What a program of that Mac hears when it asks for this place with its own credential. */
function asks(d: WholeDaemon, j: FakeJob, place: string): Promise<number | undefined> {
  const { username, password } = j.asked.way ?? assert.fail('it has no way out');
  const headers = {
    'proxy-authorization': `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
  const { promise, resolve, reject } = Promise.withResolvers<number | undefined>();
  request({ socketPath: join(d.root, 'run', 'web.sock'), method: 'CONNECT', path: place, headers })
    .on('connect', (r, s) => {
      s.destroy();
      resolve(r.statusCode);
    })
    .on('response', (r) => resolve(r.statusCode))
    .on('error', reject)
    .end();
  return promise;
}

test('work.final: a plug-in account cannot take the 501st folder from an existing project', async (t) => {
  const { d, owner, report } = await garden(t);
  const thread = await d.thread();
  d.store.tx((t) =>
    t
      .prepare(
        `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<500)
    INSERT INTO desk_projects SELECT 'dpr_' || printf('%026d',n),?, 'run_1','primary','personal',printf('%d',n),NULL,'[]','{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}',? FROM numbers`,
      )
      .run([thread, d.host.clock.now()]),
  );
  const plugIn = { id: report.id, server: 'beans' };
  await assert.rejects(owner.add({ plugIn }), /too_large|500 projects|413/);
  assert.equal(d.rows("SELECT id FROM accounts WHERE kind='mcp'").length, 0);
  assert.equal(d.host.port('ownMacWork').rows.projects().length, 500);
  d.host.port('ownMacWork').rows.close('dpr_' + '1'.padStart(26, '0'));
  assert.equal((await owner.add({ plugIn })).next, 'signature');
});

test('shell.guest_servers: a server that came with a plug-in gives its tools to a bot out of the bot’s own Mac, and never runs on this one', async (t) => {
  const tool = 'mcp:garden-helper-beans:kinds';
  const x = await garden(t, [use(tool), says('Runner beans.')]);
  const { d, vm, work, owner, report } = x;
  const first = await servers(d);
  assert.deepEqual([first['beans']?.unsupported, first['beans']?.cannot], [undefined, undefined]);
  assert.match(first['box']?.cannot ?? '', /no containers/);

  const plugIn = { id: report.id, server: 'beans' };
  await assert.rejects(owner.add({ plugIn: { ...plugIn, server: 'box' } }), /containers|400|unsupported/);
  await assert.rejects(owner.add({ plugIn: { ...plugIn, server: 'peas' } }));
  await assert.rejects(owner.add({ plugIn, env: { BEANS_URL: 'https://elsewhere.example' } }));
  const { id, next } = await owner.add({ plugIn, hosts: ['more.example'] });
  assert.equal(next, 'signature');
  const { diff } = await owner.sign(id);
  assert.match(diff, /Runs in the bot's own Mac, and never on this one: npx -y @garden\/beans/);
  assert.match(diff, /Came with the plug-in .*Garden Helper/);
  assert.match(diff, /Network: beans\.example, more\.example, and the usual sources of packages/);
  assert.match(diff, /Gets no file and no folder of yours/);
  assert.match(diff, /Gets these secrets of its own: BEANS_ACCESS/);
  assert.deepEqual([work.jobs.size, vm.orders], [0, []], 'nothing starts before its key is there');

  await owner.post(`/secrets/connector.${id}`, { entry: 'env.BEANS_ACCESS', value: KEY });
  const said = await owner.post(`/accounts/${id}/reauth`, { mode: 'check' });
  assert.equal(said['status'], 'connected', JSON.stringify([said, d.lines.slice(-6)]));
  const job = work.last;
  assert.equal(vm.starts[0]?.copyFirst, true, 'there is a copy to go back to from before it came');
  assert.ok(job.asked.argv.includes('@garden/beans') && job.asked.talks === true);
  const folder = work.folder(job.asked.project);
  assert.match(String(folder.in.get('plug-in.tar')), /runner beans/);
  assert.ok(work.programs.has('node'));
  // Its key goes to the program alone: through its input, and through nothing that is kept or shown.
  assert.ok(job.heard?.includes(Buffer.from(KEY).toString('base64')));
  const kept = JSON.stringify([job.asked, d.rows('SELECT config FROM accounts'), d.lines]);
  assert.ok(!kept.includes(KEY) && !kept.includes(Buffer.from(KEY).toString('base64')));

  await owner.sign(id, (i) =>
    (i['key'] as string).endsWith(':kinds')
      ? { ...i, value: { ...(i['value'] as JsonObject), effect: 'read' } }
      : i,
  );
  assert.equal(
    await d.ask(await d.thread(), 'Which kinds are there?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.match(answersIn(d.script.seen.at(-1) ?? assert.fail()), /runner beans/);
  const jobs = join(d.root, 'workspaces', '.connectors', 'jobs');
  assert.deepEqual(existsSync(jobs) ? readdirSync(jobs) : [], [], 'nothing of it ran on this Mac');

  // Where it wanted to go and may not is shown, and the owner lets it go there by adding it once more.
  assert.equal(await asks(d, job, 'other.example:443'), 403);
  const { added } = (await servers(d))['beans'] ?? {};
  assert.deepEqual(added, {
    ...{ accountId: id, space: 'personal', older: false, hosts: ['beans.example', 'more.example'] },
    refused: ['other.example'],
  });
  const again = await owner.add({ plugIn, hosts: ['more.example', 'other.example'] });
  assert.equal((await owner.accounts()).length, 2, 'the one before works until the new one is signed');
  await owner.sign(again.id);
  await until(
    'the one before is gone',
    () => d.rows("SELECT 1 FROM accounts WHERE kind = 'mcp'").length === 1,
  );
  assert.equal((await servers(d))['beans']?.added?.accountId, again.id);
  await until('its program has ended', () => job.state !== 'running');

  await d.phone.change('DELETE', `/extensions/${report.id}`, {});
  await until(
    'its server went with the plug-in',
    () => d.rows("SELECT 1 FROM accounts WHERE kind = 'mcp'").length === 0,
  );
  await until(
    'nothing that was signed of it is left',
    () => d.rows("SELECT 1 FROM policy_items WHERE key LIKE 'mcp:%'").length === 0,
  );
});

test('shell.guest_servers_nowhere_else: without that Mac a server of a plug-in is not added, and nothing runs in its place', async (t) => {
  const { d, work, owner, report } = await garden(t, [], { isOpen: false });
  await assert.rejects(owner.add({ plugIn: { id: report.id, server: 'beans' } }));
  assert.deepEqual([work.jobs.size, d.rows("SELECT 1 FROM accounts WHERE kind = 'mcp'")], [0, []]);
});
