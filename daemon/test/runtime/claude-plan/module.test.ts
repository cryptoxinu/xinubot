/**
 * The claude-plan module: non-core, registers the `runtime` lane, is off (the lane maker refuses) with no transport,
 * ready with one, and strips any key that would bill a key from the child's environment (R-147).
 */
import '../../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Host } from '../../../src/host.ts';
import type { Logger } from '../../../src/log.ts';
import { emptyRegistries, registeringAs } from '../../../src/registry.ts';
import { planDoors } from '../../../src/models/plan-door.ts';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import { ClaudePlanRuntime } from '../../../src/runtime/claude-plan/runtime.ts';
import { mcpName } from '../../../src/runtime/claude-plan/tool-server.ts';
import { planLanes, runtimes } from '../../../src/runtime/runtimes.ts';
import type { AgentRuntime } from '../../../src/runtime/types.ts';
import { PLATFORM, fromRegistry, pinnedClaude } from '../../support/claude-program.ts';
import { until } from '../../support/engine-start.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { FakeTransport, defaultInit } from '../../support/fake-subscription-transport.ts';
import {
  FakeExecutor,
  FakeLabels,
  LENIENT,
  MarkingRedactor,
  drain,
  fakeRunContext,
  fakeSpec,
  fakeTurnInput,
} from '../../support/fake-runtime-deps.ts';

const EXPECTED = ['files', 'tool_search'].map(mcpName);
const silentLog: Logger = { info: () => undefined, error: () => undefined };

// A real, writable temp root so the runtime's login folder (made 0700 before open) stays out of the repo.
const TMP_BASE = mkdtempSync(join(tmpdir(), 'xinu-plan-mod-'));
after(() => rmSync(TMP_BASE, { recursive: true, force: true }));

/** A no-op blob store: `jsonBlob().put` is the only surface the runtime reaches, and it writes nothing here. */
function fakeBlobs(): unknown {
  return { putIn: () => undefined, addRef: () => undefined, dropRef: () => undefined };
}

function fakeHost(): Host {
  const ports = new Map<string, unknown>([
    ['redactor', new MarkingRedactor()],
    ['blobs', fakeBlobs()],
    ['labels', new FakeLabels()],
    ['judging', LENIENT],
    ['allowedChain', (c: unknown) => c],
  ]);
  // The account stands, or no turn may begin with its sign-in.
  const get = (sql: string) => () => (sql.startsWith('SELECT 1 FROM accounts') ? { 1: 1 } : undefined);
  const fakeTx = { prepare: (sql: string) => ({ run: () => ({}), get: get(sql), all: () => [] }) };
  return {
    clock: new FakeClock(),
    log: silentLog,
    store: {
      tx: (fn: (t: unknown) => unknown) => fn(fakeTx),
      readTx: (fn: (t: unknown) => unknown) => fn(fakeTx),
    },
    provide: (k: string, v: unknown) => void ports.set(k, v),
    port: (k: string) => {
      const v = ports.get(k);
      if (v === undefined) throw new Error(`no port ${k}`);
      return v as never;
    },
    optional: (k: string) => (ports.get(k) ?? null) as never,
  } as unknown as Host;
}

/** Wires the module in a clean, scoped registry, so each test registers the `runtime` lane afresh. */
function wire(m: ReturnType<typeof claudePlanModule>, host: Host): () => AgentRuntime {
  emptyRegistries();
  registeringAs('claude-plan', () => m.wire(host));
  const make = runtimes.get('runtime');
  if (make === undefined) throw new Error('the runtime lane was not registered');
  return make;
}

test('the module is non-core and needs the shared ports it reads', () => {
  const m = claudePlanModule();
  assert.equal(m.name, 'claude-plan');
  assert.equal(m.core, false);
  assert.deepEqual(m.requires, ['blobs', 'redactor', 'labels', 'judging']);
  // Which model may do what stands with the models, a part that may be out (CHANGES 1361).
  assert.deepEqual(m.wants, ['allowedChain']);
});

test('with no transport the lane maker refuses and the module is not ready', () => {
  const host = fakeHost();
  const make = wire(claudePlanModule(), host);
  assert.equal(planLanes.get('claude')?.ready(), false);
  assert.throws(() => make(), /not available/);
});

test('an injected transport makes it ready and the lane maker builds a runtime', () => {
  const transport = new FakeTransport({ init: defaultInit(EXPECTED), onTurn: () => [] });
  const host = fakeHost();
  const make = wire(claudePlanModule({ transport, baseEnv: { PATH: '/usr/bin', HOME: '/home/x' } }), host);
  assert.equal(planLanes.get('claude')?.ready(), true);
  assert.ok(make() instanceof ClaudePlanRuntime);
});

test('when a turn finds that the files of the program are gone, an installation puts them back without a new start (OP-16)', async (t) => {
  const dataDir = join(TMP_BASE, 'gone');
  const pins = await pinnedClaude(t);
  const module = claudePlanModule({
    ...{ dataDir, pins, platform: PLATFORM, fetchTarball: fromRegistry },
    billing: () => ({ planOnly: true, overageEnabled: false }),
    workDir: (thread) => join(TMP_BASE, 'work', thread),
  });
  const make = wire(module, fakeHost());
  const door = planDoors.get('claude') ?? assert.fail('it has no door');
  const isReady = (): boolean => planLanes.get('claude')?.ready() === true && door.program().step === 'ready';
  door.install();
  await until('it is installed', isReady);

  rmSync(join(dataDir, 'runtimes'), { recursive: true });
  const rt = make();
  await rt.start(fakeSpec({ tools: new FakeExecutor(), toolNames: ['files', 'tool_search'] }));
  await drain(rt.send(fakeTurnInput({ ctx: fakeRunContext({}).ctx }).input)).catch((e: unknown) =>
    assert.match(String(e), /not installed/),
  );
  await rt.stop();
  assert.equal(planLanes.get('claude')?.ready(), false, 'the next model answers');
  assert.deepEqual(door.program(), { step: 'not_installed' });
  door.install();
  await until('it is installed again', isReady);
});

test('a key that would bill a key is stripped from the child environment (R-147)', async () => {
  const transport = new FakeTransport({
    init: defaultInit(EXPECTED),
    onTurn: () => [{ type: 'result', subtype: 'success', total_cost_usd: 0 }],
  });
  const host = fakeHost();
  const make = wire(
    claudePlanModule({
      transport,
      baseEnv: { PATH: '/usr/bin', HOME: '/home/x', ANTHROPIC_API_KEY: 'sk-should-be-dropped' },
      billing: () => ({ planOnly: true, overageEnabled: false }),
      dataDir: TMP_BASE,
      // Keep the child's work folder inside the managed temp root, not the default system-temp `xinu-*` (hygiene).
      workDir: (thread: string) => join(TMP_BASE, 'work', thread),
    }),
    host,
  );
  const executor = new FakeExecutor();
  const rt = make();
  await rt.start(fakeSpec({ tools: executor, toolNames: ['files', 'tool_search'] }));
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  await drain(rt.send(w.input));
  assert.equal(transport.lastOptions?.env['ANTHROPIC_API_KEY'], undefined, 'the key never reached the child');
  assert.equal(transport.lastOptions?.env['PATH'], '/usr/bin');
  await rt.stop();
});

test('the default billing refuses, so an unproven login never opens a session (N1)', async () => {
  const transport = new FakeTransport({
    init: defaultInit(EXPECTED),
    onTurn: () => [{ type: 'result', subtype: 'success', total_cost_usd: 0 }],
  });
  const host = fakeHost();
  // No billing reader given: the lane cannot prove plan-only with overage off, so it must refuse.
  const make = wire(claudePlanModule({ transport, baseEnv: { PATH: '/usr/bin' } }), host);
  const rt = make();
  await rt.start(fakeSpec({ tools: new FakeExecutor(), toolNames: ['files', 'tool_search'] }));
  const { ctx } = fakeRunContext({});
  const events = await drain(rt.send(fakeTurnInput({ ctx }).input));
  const done = events.find((e) => (e as { type: string }).type === 'done') as {
    reason: string;
    error?: { code: string };
  };
  assert.equal(done.reason, 'error');
  assert.equal(done.error?.code, 'provider_not_allowed');
  assert.equal(transport.lastOptions, null, 'no child session was ever opened');
  await rt.stop();
});
