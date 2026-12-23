import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { type Host, type ModuleEntry, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { modules } from '../../src/modules.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { Mutations, mount } from '../../src/routes.ts';
import type { DeltaSink } from '../../src/runtime/screen.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import type { OpenedStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { DevAuditSink } from '../support/dev-audit.ts';
import { FakeGate } from '../support/fake-gate.ts';
import { FakePolicy } from '../support/fake-policy.ts';
import { fakeModule } from '../support/fake-start.ts';
import { until } from '../support/model-lab.ts';
import { quickStore } from '../support/quick-store.ts';
import { ScriptedProvider } from '../support/scripted-provider/script.ts';
import { wireServer } from '../support/scripted-provider/wire-server.ts';
import { DEVICE, NO_LABELS, tempRoot, typed } from '../support/temp-store.ts';
import { messagesIn, refusalOf } from '../support/wire-check.ts';

const THREAD = 'thr_00000000000000000000000000';
const ACCOUNT = 'acc_00000000000000000000000000';
const ROUTE = 'POST /threads/{id}/messages';

/**
 * The list of parts that the program itself starts, on a folder of its own, with its real clock, and a provider on
 * loopback that speaks a vendor's format. What L02 brings is a small part here: the route and the live text.
 */
async function daemon(
  t: TestContext,
  change: (all: ModuleEntry[], store: () => OpenedStore) => ModuleEntry[],
) {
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
      turns: [
        {
          events: [
            { text: 'I look for it.' },
            { tool_call: { name: 'tool_search', args: { op: 'search', query: 'trains' } } },
            { stop: 'tool_calls' },
          ],
        },
        { events: [{ text: 'There is no tool for trains yet.', chunks: 6 }, { stop: 'end' }] },
      ],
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
    entries: [...change(modules({ dir, redactor, keys }), () => store), { module: gateway }],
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
    const item = tx.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
       VALUES (?, ?, ?, ?, 'in_force', 'dev', 'sig', ?)`,
    );
    const entry = {
      ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
      ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [ACCOUNT]: true } },
    };
    item.run(['entry', 'provider_entry', 'personal/fake', JSON.stringify(entry), clock.now()]);
    for (const key of ['day', 'month'])
      item.run([`limit-${key}`, 'limit', key, '{"ceilingMicro":100000000}', clock.now()]);
    new PriceBook(() => store, clock).put(tx, {
      ...NO_PRICE,
      ...{ provider: 'fake', model: 'main', source: 'owner', validFrom: 0 },
      ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
    });
  });

  const rows = (sql: string): Record<string, unknown>[] => store.readTx((r) => r.prepare(sql).all([]));
  return {
    ...{ script, server, deltas, lines, rows },
    /** Sends a message as a device does, and waits for the end of its run. */
    async ask(text: string): Promise<string> {
      const op = { deviceId: DEVICE, clientOpId: 'op', route: ROUTE, bodyDigest: 'd' } as const;
      const who = { deviceId: DEVICE, kind: 'phone', epoch: 1 } as const;
      const mutations = new Mutations({ store, clock, need: (m) => running.need(m) });
      const { response } = await mutations.answer(op, { text }, who);
      const { runId } = response as { runId: string };
      host.port('engine').notify(THREAD);
      const state = (): string => String(rows(`SELECT state FROM runs WHERE id = '${runId}'`)[0]?.['state']);
      await until('the run ends', () => !['queued', 'running'].includes(state()));
      return state();
    },
  };
}

function shown(d: Awaited<ReturnType<typeof daemon>>): JsonObject[] {
  return d
    .rows("SELECT seq, type, payload FROM events WHERE type LIKE 'message.%' ORDER BY seq")
    .map((e) => ({ ...(JSON.parse(String(e['payload'])) as JsonObject), type: String(e['type']) }));
}

test('the started daemon answers a message in pieces, with one tool call, over a vendor’s format', async (t) => {
  const d = await daemon(t, (all, store) => {
    // Both stand-ins refuse everything until L06 is here; this judge allows the one tool that is asked for.
    const gate = new FakeGate(store);
    const policy = new FakePolicy(() => gate);
    policy.allow('tool_search.search');
    const judge = fakeModule('policy-of-the-test', {
      core: true,
      wire(h) {
        h.provide('gate', gate);
        h.provide('audit', new DevAuditSink());
        h.provide('policy', policy);
      },
    });
    return all.flatMap((e) => {
      if (e.module.name === 'stand-ins') return [{ module: judge }];
      return e.module.name === 'policy-stand-in' ? [] : [e];
    });
  });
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

test('the daemon as it ships today answers too, and its stand-in for the policy blocks the tool', async (t) => {
  const d = await daemon(t, (all) => all);
  assert.equal(await d.ask('Is there a tool for trains?'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  const [step] = d.rows("SELECT status FROM steps WHERE kind = 'tool'");
  assert.equal(step?.['status'], 'failed');
  const result = messagesIn(d.server.calls().at(-1) ?? { body: '' }).at(-1);
  assert.match(JSON.stringify(result), /policy_blocked/);
  assert.equal(shown(d).at(-1)?.['type'], 'message.created');
});
