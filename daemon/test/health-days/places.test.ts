import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Effect } from '@xinu/proto';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { ALL_NUMBERS } from '../../src/health-days/kinds.ts';
import { PolicyFilter } from '../../src/models/policy-filter.ts';
import type { Profile } from '../../src/models/profiles.ts';
import { HOLD_MS } from '../../src/second-opinion/opinions.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { TOOL_CALL } from '../../src/tools/call.ts';
import { copyForTry } from '../../src/try/copy.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { SECOND } from '../support/codex-lab.ts';
import { everythingIn } from '../support/everything-in.ts';
import { HostMemory } from '../support/host-memory.ts';
import { until } from '../support/model-lab.ts';
import { ruleIds } from '../support/policy-table.ts';
import { samePhone } from '../support/same-phone.ts';
import { purges } from '../support/strangers.ts';
import { tempStore } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { HOME, atHome, botSaid, isIn, noCloudSawIt, walks, withSteps } from './support/lab.ts';

const ASKS = 'How many steps did I walk?';

/** What such a run may do beside looking: it speaks to its owner, and the runs that it begins have its label. */
const SPEAKS = ['ask_owner', 'ask_secret', 'consult_bot', 'send_card', 'spawn_task', 'vault_catch'];
/** What only looks on this host. Whoever adds a tool to it says why its words go nowhere. */
const LOOKS = [
  ...['doc', 'file_job', 'files', 'find_file', 'health_numbers', 'look', 'memory', 'schedule'],
  ...['session_search', 'sheet', 'skill', 'task', 'tool_search', 'tracker'],
];
/** Where a number would be kept, sent or read by another program: each of these is refused for this reason and no other. */
const REFUSED: readonly (readonly [tool: string, operation: string, effect: Effect])[] = [
  // What a bot builds, and what an automation, an alarm or a rule of the house says later.
  ...([
    ['system', 'try', 'internal_write'],
    ['system', 'run_step', 'internal_write'],
    ['schedule', 'remind', 'internal_write'],
    ['schedule', 'alarm_kind', 'internal_write'],
    ['house', 'save', 'internal_write'],
  ] as const),
  // What is kept in here.
  ...([
    ['doc', 'edit', 'internal_write'],
    ['doc', 'create', 'internal_write'],
    ['tracker', 'upsert', 'internal_write'],
    ['memory', 'save', 'internal_write'],
    ['skill', 'teach', 'internal_write'],
    ['skill_admin', 'learn', 'internal_write'],
    ['draft_message', 'draft', 'internal_write'],
    ['task', 'create', 'internal_write'],
  ] as const),
  // Words of a search, which somebody else reads.
  ...([
    ['mail', 'search', 'read'],
    ['slack', 'search', 'read'],
    ['calendar', 'list', 'read'],
    ['contacts', 'search', 'read'],
    ['web_search', 'search', 'read'],
    ['weather', 'forecast', 'read'],
    ['places', 'find', 'read'],
  ] as const),
  // Programs that somebody else has made, whatever they say of themselves.
  ...([
    ['mcp:tickets:find', 'call', 'read'],
    ['mcp:tickets:find', 'call', 'internal_write'],
  ] as const),
];

test('health.every_tool: a run with a number looks on this host and speaks to its owner, and every other tool is closed to it', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  await withSteps(d);
  const [withOne, without] = [await d.thread(), await d.thread()];
  await d.ask(withOne, ASKS);
  await d.ask(without, 'Something else.');
  for (const part of ['bots', 'delegation', 'house', 'skills', 'trackers', 'systems'])
    assert.equal(await d.host.need(part), 'ready', part);

  const policy = d.host.port('policy');
  const judged = async (threadId: string, tool: string, operation: string, effect: Effect) => {
    const [at] = d.rows(
      'SELECT s.run_id, s.id FROM steps s JOIN runs r ON r.id = s.run_id WHERE r.thread_id = ? LIMIT 1',
      threadId,
    );
    assert.ok(at !== undefined);
    return policy.evaluate({
      ...{ runId: String(at['run_id']), stepId: String(at['id']), tool, operation, effect },
      ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
      payload: new TextEncoder().encode('{}'),
    });
  };
  for (const [tool, operation, effect] of REFUSED) {
    assert.deepEqual(ruleIds(await judged(withOne, tool, operation, effect)), ['health.stays'], tool);
    assert.ok(!ruleIds(await judged(without, tool, operation, effect)).includes('health.stays'), tool);
  }

  // It is judged as the tool that it names, and never by itself.
  const tools = d.host
    .port('toolRegistry')
    .all()
    .filter((x) => x.name !== TOOL_CALL);
  assert.ok(tools.length > 25, String(tools.length));
  const open = new Map<string, Set<Effect>>();
  for (const { name, operations } of tools)
    for (const [operation, { effect }] of Object.entries(operations)) {
      const may: Effect[] =
        typeof effect === 'string' ? [effect] : ['read', 'internal_write', 'external_effect'];
      for (const one of may)
        if ((await judged(withOne, name, operation, one)).answer !== 'block')
          open.set(name, (open.get(name) ?? new Set()).add(one));
    }
  t.diagnostic([...open].map(([name, may]) => `${name}: ${[...may].join(' ')}`).join(', '));
  const others = [...open].filter(([name]) => !SPEAKS.includes(name));
  assert.deepEqual(
    others.filter(([name, may]) => !LOOKS.includes(name) || [...may].some((e) => e !== 'read')),
    [],
    'say in policy/steps.ts and here why nothing of it leaves this host',
  );
});

/** The same model by every way to reach one. `null`: nobody knows it. */
const PLACES: readonly [what: string, profile: object | null, model: string, isHere: boolean][] = [
  ['its own socket', { socket: '/private/own/model.sock' }, 'own', true],
  ['a Claude proxy', { wire: 'anthropic', socket: '/private/own/model.sock' }, 'own', false],
  ['its own socket, by a longer name', { socket: '/private/own/model.sock' }, 'cloudberry:7b', true],
  // A server on this host that passes the model on says so in its name.
  ['a name with a cloud', { socket: '/private/own/model.sock' }, 'large:120b-cloud', false],
  ['a cloud as its tag', { socket: '/private/own/model.sock' }, 'large:cloud', false],
  ['a cloud in the middle', { socket: '/private/own/model.sock' }, 'large-Cloud-preview', false],
  // Any account can take a port, and what leads here today can lead elsewhere tomorrow.
  ['a port', { baseUrl: 'http://127.0.0.1:11434/v1' }, 'own', false],
  ['a port by name', { baseUrl: 'http://localhost:11434/v1' }, 'own', false],
  ['a name in the house', { baseUrl: 'https://studio.example.local/v1' }, 'own', false],
  ['an address in the house', { baseUrl: 'https://192.0.2.7/v1' }, 'own', false],
  ['a vendor', { baseUrl: 'https://models.example/v1' }, 'local', false],
  ['a plan', { kind: 'plan_login', runtime: 'claude_code' }, 'local', false],
  ['nobody knows', null, 'own', false],
];

test('health.this_host: only a model on the socket of this installation counts, whatever its name says', (t) => {
  const { store } = tempStore(t);
  const with_ = { spaces: ['personal'], dataClass: 'personal' as const, private: true, health: true };
  for (const [what, profile, model, isHere] of PLACES) {
    const found =
      profile === null
        ? null
        : ({
            ...{ kind: 'endpoint', provider: 'one', profile: 'acc_1' },
            ...{ wire: 'openai_compatible', baseUrl: 'http://model.invalid/v1' },
            ...profile,
          } as unknown as Profile);
    const reasons = (isOn: boolean, health: boolean): string[] =>
      new PolicyFilter(
        () => store,
        { find: () => found },
        () => true,
        undefined,
        undefined,
        undefined,
        () => isOn,
      ).reasons([{ provider: 'one', model }], { ...with_, health });
    const saysNo = (all: string[]): boolean => /numbers from Apple Health/.test(all.join());
    assert.equal(saysNo(reasons(true, true)), !isHere, what);
    // It is still held to the entry of the owner, and while the switch is off nobody gets one.
    assert.equal(reasons(true, true).length, 1, what);
    assert.ok(saysNo(reasons(false, true)), what);
    assert.ok(!saysNo(reasons(true, false)), what);
  }
});

test('health.try_out: the copy for a try-out has the number nowhere, and none of the tables of health has a row', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  await withSteps(d);
  await d.ask(await d.thread(), ASKS);
  assert.equal(await d.host.need('bots'), 'ready');
  assert.ok(isIn(everythingIn(d.root)), 'the host itself has it');
  const folder = await tryCopy(d);
  t.after(() => folder.remove());
  assert.ok(!isIn(everythingIn(folder.data('0a1b2c3d'))), 'the copy has it nowhere');
  assert.ok(everythingIn(folder.data('0a1b2c3d')).includes(ASKS));
});

async function tryCopy(d: WholeDaemon): Promise<TryFolder> {
  const { host, store, root } = d;
  const folder = new TryFolder(root);
  const worker = new WorkerLink();
  try {
    await copyForTry({
      ...{ folder, id: '0a1b2c3d', blobs: dataDir(root).blobs, store, worker, now: 1, model: true },
      ...{ version: '1.0.0', by: '1.0.0', goesOn: () => true, room: () => Promise.resolve() },
      history: (commit) => host.port('homeRepo').exportAt(commit),
      edits: () => host.port('homeRepo').outsideEdits(),
      missing: () => Promise.resolve('lost'),
    });
  } finally {
    await worker.end();
  }
  return folder;
}

test('health.second_opinion: no other company is asked about an answer with a number, nor told of it later in the talk', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME, SECOND] });
  await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  assert.ok(isIn(botSaid(d, thread)), 'there is an answer with it');
  const before = d.script.seen.length;
  await d.ask(thread, 'Get a second opinion');
  assert.equal(await d.host.need('second-opinion'), 'ready');
  await d.waited(HOLD_MS);
  assert.equal(d.script.seen.length, before, 'nobody was asked');
  // Of the next answer another company may hear, and finds no number in what was said before it.
  await d.ask(thread, 'Something else.');
  const then = d.script.seen.length;
  await d.ask(thread, 'Get a second opinion');
  await d.waited(HOLD_MS);
  await until('the other company is asked', () => d.script.seen.length > then);
  assert.equal(d.script.seen.at(-1)?.provider, SECOND.slug);
  noCloudSawIt(d);
  assert.ok(!isIn(d.rows("SELECT body FROM cards WHERE kind = 'notice'")));
});

test('health.without_part: in a start without the part of health a number still goes to no cloud, and nothing is said to be gone', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  assert.ok(isIn(botSaid(d, thread)), 'there is an answer with it');
  await d.phone.sync();
  await d.stop();
  d.phone.cursor = Number(d.rows('SELECT max(seq) AS n FROM events')[0]?.['n']);

  const next = await wholeDaemon(t, walks(), {
    again: {
      ...{ root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
      mac: { memory: HostMemory.from(d.mac.memory.kept()), vault: d.mac.vault },
    },
    missing: 'health-days',
  });
  samePhone(d.phone, next.phone);
  assert.deepEqual(next.host.without(), ['health-days']);
  await next.ask(thread, 'Something else.');
  await next.ask(thread, ASKS);
  assert.ok(
    next.script.seen.some((s) => s.provider !== HOME.slug),
    'a cloud was asked',
  );
  noCloudSawIt(next);
  await assert.rejects(next.phone.call('GET', `/memory/search?places=1&refs=${ALL_NUMBERS}`), {
    code: 'unsupported',
  });
  await purges(next.phone, ALL_NUMBERS).catch(() => undefined);
  assert.deepEqual(next.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'"), []);
  assert.ok(next.rows('SELECT 1 FROM health_days').length > 0, 'it waits for a start with every part');
});
