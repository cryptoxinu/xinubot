import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ApprovalBody, ApprovalCard } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { type Host, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { modules } from '../../src/modules.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { Mutations, mount } from '../../src/routes.ts';
import type { DeltaSink } from '../../src/runtime/screen.ts';
import { TOOL_CALL } from '../../src/tools/call.ts';
import type { Tools } from '../../src/tools/registry.ts';
import type { Tool } from '../../src/tools/types.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import type { OpenedStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { listFacts, registerFacts } from '../../src/policy/registries.ts';
import { signed } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { until } from '../support/model-lab.ts';
import { quickStore } from '../support/quick-store.ts';
import { ScriptedProvider, type Turn } from '../support/scripted-provider/script.ts';
import { wireServer } from '../support/scripted-provider/wire-server.ts';
import { enrol, newNonce, newSigner } from '../support/signer.ts';
import { DEVICE, NO_LABELS, tempRoot, typed } from '../support/temp-store.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { messagesIn, refusalOf } from '../support/wire-check.ts';

const THREAD = 'thr_00000000000000000000000000';
const ACCOUNT = 'acc_00000000000000000000000000';
const ROUTE = 'POST /threads/{id}/messages';

/**
 * The list of parts that the program itself starts, on a folder of its own, with its real clock, and a provider on
 * loopback that speaks a vendor's format. What L02 brings is a small part here: the route and the live text.
 */
async function daemon(t: TestContext, turns: Turn[], tools: Tool[] = []) {
  const root = tempRoot(t);
  const dir = dataDir(root);
  const redactor = new PatternRedactor();
  const lines: string[] = [];
  const clock = systemClock;
  const log = createLogger({ write: (l) => lines.push(l), clock, redactor });
  const script = new ScriptedProvider(
    {
      models: [
        {
          ...{ provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 },
          capabilities: ['cache'],
        },
      ],
      turns,
    },
    clock,
  );
  const server = await wireServer(t, { script, clock, provider: { anthropic: 'fake' } });
  const keys = join(dirname(root), 'keys.json');
  writeFileSync(keys, JSON.stringify({ [`provider.fake.${ACCOUNT}`]: 'a-key-of-the-test' }), { mode: 0o600 });

  let store!: OpenedStore;
  let host!: Host;
  /** Each with the newest event at that moment. */
  const deltas: (Parameters<DeltaSink['push']>[0] & { seq: number })[] = [];
  const gateway = fakeModule('gateway-of-the-test', {
    core: true,
    wire(h) {
      host = h;
      h.provide('deltas', { push: (d) => void deltas.push({ ...d, seq: store.head().seq }) });
      h.extend('toolRegistry', (r) => {
        for (const tool of tools) {
          r.register(tool);
          registerFacts(tool.name, '*', []);
        }
      });
      mount<{ text: string }, { runId: string }>(ROUTE, {
        handle(tx, { text }) {
          const { runId } = tx.acceptOwnerMessage({
            ...{ deviceId: DEVICE, clientOpId: 'op', threadId: THREAD, blocks: typed(text) },
          });
          return { status: 202, response: { runId } };
        },
      });
    },
  });
  const running = await start({
    ...{ clock, log },
    entries: [...modules({ dir, redactor, keys }), { module: gateway }],
    steps: {
      guard: () => void openDataDir(dir.root),
      helper: () => undefined,
      restore: () => {
        const lock = takeWriterLock(dir);
        return () => lock.release();
      },
      store: () => (store = quickStore({ dir, clock, redactor, log })),
      serve: () => undefined,
    },
  });
  t.after(() => running.stop());

  const phone = newSigner(DEVICE);
  store.tx((tx) => {
    tx.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'personal', 'A thread', 1, ?, '[]', ?)`,
    ).run([THREAD, JSON.stringify(NO_LABELS), clock.now()]);
    const provider = {
      ...{ slug: 'fake', wire: 'anthropic', baseUrl: server.baseUrl('anthropic') },
      models: [
        {
          ...{ id: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 },
          ...{ capabilities: ['cache'], efforts: [] },
        },
      ],
    };
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'A key', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([ACCOUNT, JSON.stringify({ provider })]);
    enrol(tx, phone, { at: clock.now(), kind: 'phone' });
    const entry = {
      ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
      ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [ACCOUNT]: true } },
    };
    const at = clock.now();
    signed(tx, { kind: 'provider_entry', key: 'personal/fake', value: entry, at });
    for (const key of ['day', 'month'])
      signed(tx, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at });
    new PriceBook(() => store, clock).put(tx, {
      ...NO_PRICE,
      ...{ provider: 'fake', model: 'main', source: 'owner', validFrom: 0 },
      ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
    });
  });

  const rows = (sql: string): Record<string, unknown>[] => store.readTx((r) => r.prepare(sql).all([]));
  return {
    ...{ script, server, deltas, lines, rows, host, phone, store },
    /** Waits until a run has ended, or waits for the owner. */
    async settled(runId: string, but = 'queued'): Promise<string> {
      const state = (): string => String(rows(`SELECT state FROM runs WHERE id = '${runId}'`)[0]?.['state']);
      await until('the run rests', () => !['queued', 'running', but].includes(state()));
      return state();
    },
    /** Sends a message as a device does, and waits until its run rests. */
    async ask(text: string): Promise<string> {
      const op = { deviceId: DEVICE, clientOpId: 'op', route: ROUTE, bodyDigest: 'd' } as const;
      const who = { deviceId: DEVICE, kind: 'phone', epoch: 1 } as const;
      const mutations = new Mutations({ store, clock, need: (m) => running.need(m) });
      const { response } = await mutations.answer(op, { text }, who);
      const { runId } = response as { runId: string };
      host.port('engine').notify(THREAD);
      return this.settled(runId);
    },
  };
}

const TRAINS: Turn[] = [
  {
    events: [
      { text: 'I look for it.' },
      { tool_call: { name: 'tool_search', args: { op: 'search', query: 'trains' } } },
      { stop: 'tool_calls' },
    ],
  },
  { events: [{ text: 'There is no tool for trains yet.', chunks: 6 }, { stop: 'end' }] },
];

test('the started daemon answers a message in pieces, with one tool call, over a vendor’s format', async (t) => {
  const d = await daemon(t, TRAINS);
  assert.equal(await d.ask('Is there a tool for trains?'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();

  const tools = d.rows("SELECT tool, operation, status FROM steps WHERE kind = 'tool'");
  assert.deepEqual(
    tools.map((s) => [s['tool'], s['operation'], s['status']]),
    [['tool_search', 'search', 'done']],
  );
  // Each answer of the model is a message of its own.
  const said = d.rows("SELECT id, blocks FROM messages WHERE role = 'bot' ORDER BY id");
  assert.deepEqual(
    said.map((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((b) => b.text)),
    [['I look for it.'], ['There is no tool for trains yet.']],
  );
  // Live: the pieces came before the blocks that hold them.
  const last = d.deltas.filter((x) => x.messageId === said[1]?.['id']);
  assert.ok(last.length > 1);
  assert.equal(last.map((x) => x.text).join(''), 'There is no tool for trains yet.');
  const blocks = d.rows("SELECT seq FROM events WHERE type = 'message.block' ORDER BY seq");
  assert.ok((last[0]?.seq ?? Infinity) < Number(blocks[1]?.['seq']));

  const requests = d.server.calls().filter((r) => r.method === 'POST');
  assert.equal(requests.length, 2);
  for (const r of requests) assert.equal(refusalOf(messagesIn(r)), null);
  assert.equal(d.rows('SELECT id FROM usage').length, 2);
  assert.doesNotMatch(d.lines.join(''), /trains|I look for it|a-key-of-the-test/);
});

test('the started daemon asks before an effect outside, and does it once after the signed yes of the owner', async (t) => {
  const payload = new TextEncoder().encode('See you at noon');
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload })) },
  );
  const turns: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'It is sent.' }, { stop: 'end' }] },
  ];
  const d = await daemon(t, turns, [post]);
  assert.equal(await d.ask('Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 0);
  const [card] = d.rows(
    "SELECT action_id, run_id, body FROM cards WHERE kind = 'approval' AND state = 'open'",
  );
  const shown = JSON.parse(String(card?.['body'])) as ApprovalCard;
  assert.equal(shown.payload, 'See you at noon');

  const [actionId, a] = [String(card?.['action_id']), d.rows('SELECT digest FROM actions')[0]];
  const body: ApprovalBody = {
    ...{ v: 1, kind: 'approval', actionId, digest: String(a?.['digest']), decision: 'once' },
    ...{ expiresAt: shown.expiresAt, epoch: shown.epoch, policyVersion: shown.policyVersion },
    ...{ deviceId: DEVICE, nonce: newNonce() },
  };
  const authority = d.phone.authority('approval', body);
  d.store.tx((tx) =>
    d.host.port('decision').decide(tx, { deviceId: DEVICE, actionId, decision: 'once', authority }),
  );
  const ended = await d.settled(String(card?.['run_id']), 'needs_owner');
  assert.equal(ended, 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.equal(post.ran.length, 1);
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((r) => r['state']),
    ['confirmed'],
  );
  const kinds = d.rows('SELECT kind FROM audit_log ORDER BY n').map((r) => r['kind']);
  for (const kind of ['decision', 'approval', 'dispatch', 'receipt'])
    assert.ok(kinds.includes(kind), `${kind} of ${kinds.join()}`);
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
});

test('registry.list: every operation that the daemon ships with says which facts it states', async (t) => {
  const d = await daemon(t, []);
  const described = listFacts();
  // It is judged as the tool that it names, and never by itself.
  const tools = (d.host.port('toolRegistry') as Tools).all().filter((x) => x.name !== TOOL_CALL);
  assert.ok(tools.length > 0);
  for (const { name, operations } of tools)
    for (const operation of Object.keys(operations))
      assert.ok(
        described.some((f) => f.tool === name && (f.operation === '*' || f.operation === operation)),
        `${name}.${operation}`,
      );
});
