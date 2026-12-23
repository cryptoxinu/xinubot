import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Host } from '../../../src/host.ts';
import type { Logger } from '../../../src/log.ts';
import type { Redactor } from '../../../src/ports.ts';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import { ClaudePlanRuntime } from '../../../src/runtime/claude-plan/runtime.ts';
import { mcpName } from '../../../src/runtime/claude-plan/tool-server.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { FakeTransport, defaultInit } from '../../support/fake-subscription-transport.ts';
import {
  FakeExecutor,
  MarkingRedactor,
  fakePolicy,
  fakeRun,
  okText,
} from '../../support/fake-runtime-deps.ts';

const EXPECTED = ['files', 'tool_search'].map(mcpName);
const silentLog: Logger = { info: () => undefined, error: () => undefined };

/** A fake Host with just the surface `claudePlanModule` uses: provide, port, clock, log. */
function fakeHost(redactor: Redactor): Host {
  const ports = new Map<string, unknown>([['redactor', redactor]]);
  return {
    clock: new FakeClock(),
    log: silentLog,
    provide: (k: string, v: unknown) => void ports.set(k, v),
    port: (k: string) => {
      const v = ports.get(k);
      if (v === undefined) throw new Error(`no port ${k}`);
      return v as never;
    },
    optional: (k: string) => (ports.get(k) ?? null) as never,
  } as unknown as Host;
}

test('claude-plan.module: its metadata is a non-core module that needs only the redactor', () => {
  const m = claudePlanModule();
  assert.equal(m.name, 'claude-plan');
  assert.equal(m.core, false);
  assert.deepEqual(m.requires, ['redactor']);
});

test('claude-plan.module: with no transport it is not ready and refuses to make a runtime', () => {
  const m = claudePlanModule();
  const host = fakeHost(new MarkingRedactor());
  m.wire(host);
  const provider = host.port('claudePlan');
  assert.equal(provider.ready(), false);
  assert.throws(
    () => provider.runtime(fakeRun(), new FakeExecutor([], () => okText('x')), fakePolicy),
    /not available/,
  );
});

test('claude-plan.module: an injected transport makes it ready and builds a bound runtime', () => {
  const transport = new FakeTransport({ init: defaultInit(EXPECTED), onTurn: () => [] });
  const m = claudePlanModule({ transport, baseEnv: { PATH: '/usr/bin', HOME: '/home/x' } });
  const host = fakeHost(new MarkingRedactor());
  m.wire(host);
  const provider = host.port('claudePlan');
  assert.equal(provider.ready(), true);
  const rt = provider.runtime(
    fakeRun(),
    new FakeExecutor(['files', 'tool_search'], () => okText('x')),
    fakePolicy,
  );
  assert.ok(rt instanceof ClaudePlanRuntime);
});

test('claude-plan.module: a key in the base env is stripped before any child could draw from it (R-147)', async () => {
  const transport = new FakeTransport({
    init: defaultInit(EXPECTED),
    onTurn: () => [{ type: 'result', subtype: 'success' }],
  });
  const m = claudePlanModule({
    transport,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/x', ANTHROPIC_API_KEY: 'sk-should-be-dropped' },
  });
  const host = fakeHost(new MarkingRedactor());
  m.wire(host);
  const provider = host.port('claudePlan');
  const rt = provider.runtime(
    fakeRun(),
    new FakeExecutor(['files', 'tool_search'], () => okText('x')),
    fakePolicy,
  );
  // start() runs lockdown, which throws if a forbidden key reached it; a clean start proves cleanEnv stripped it.
  await rt.start({
    threadId: 'th-1',
    bot: 'assistant',
    space: 'home',
    model: 'claude-sonnet-5-6',
    systemPrompt: 'You are Xinu.',
    trains: 'no',
    labels: { spaces: ['home'], private: false, untrusted: false, privateSources: [] },
    loginDir: '/profiles/default',
    workDir: '/work/th-1',
  });
  assert.equal(transport.lastOptions!.env['ANTHROPIC_API_KEY'], undefined);
  await rt.stop();
});
