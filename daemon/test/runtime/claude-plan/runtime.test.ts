import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Logger } from '../../../src/log.ts';
import type {
  RuntimeEvent,
  SessionSpec,
  ToolOutcome,
  TurnInput,
} from '../../../src/runtime/claude-plan/contracts.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from '../../../src/runtime/claude-plan/runtime.ts';
import { mcpName } from '../../../src/runtime/claude-plan/tool-server.ts';
import type { SdkInitMessage, SdkMessage } from '../../../src/runtime/claude-plan/transport.ts';
import { FakeClock, settle } from '../../support/fake-clock.ts';
import { FakeTransport, type TurnScript, defaultInit } from '../../support/fake-subscription-transport.ts';
import {
  FakeExecutor,
  MarkingRedactor,
  fakePolicy,
  fakeRun,
  okText,
} from '../../support/fake-runtime-deps.ts';

const TOOLS = ['files', 'tool_search'];
const EXPECTED = TOOLS.map(mcpName);

const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  threadId: 'th-1',
  bot: 'assistant',
  space: 'home',
  model: 'claude-sonnet-5-6',
  systemPrompt: 'You are Xinu.',
  trains: 'no',
  labels: { spaces: ['home'], private: false, untrusted: false, privateSources: [] },
  loginDir: '/profiles/default',
  workDir: '/work/th-1',
  ...over,
});

const silentLog: Logger = { info: () => undefined, error: () => undefined };

function makeRuntime(o: {
  onTurn: TurnScript;
  init?: SdkInitMessage | null;
  preInit?: SdkMessage[];
  onCall?: (c: { tool: string }) => ToolOutcome;
  log?: Logger;
}): { rt: ClaudePlanRuntime; transport: FakeTransport; executor: FakeExecutor; clock: FakeClock } {
  const transport = new FakeTransport({
    init: o.init === undefined ? defaultInit(EXPECTED) : o.init,
    ...(o.preInit === undefined ? {} : { preInit: o.preInit }),
    onTurn: o.onTurn,
  });
  const executor = new FakeExecutor(TOOLS, o.onCall ?? (() => okText('x')));
  const clock = new FakeClock();
  const deps: RuntimeDeps = {
    transport,
    executor,
    policy: fakePolicy,
    redactor: new MarkingRedactor(),
    clock,
    log: o.log ?? silentLog,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/x' },
    maxTurns: 10,
    startupMs: 10_000,
  };
  return { rt: new ClaudePlanRuntime(deps), transport, executor, clock };
}

const text = (t: string): SdkMessage => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } },
});

const result = (over: Partial<Extract<SdkMessage, { type: 'result' }>> = {}): SdkMessage => ({
  type: 'result',
  subtype: 'success',
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 2,
    cache_creation_input_tokens: 3,
  },
  modelUsage: { 'claude-sonnet-5-6': { inputTokens: 10, outputTokens: 5, costUSD: 0.01 } },
  total_cost_usd: 0.01,
  ...over,
});

const rateLimit = (
  info: Extract<SdkMessage, { type: 'rate_limit_event' }>['rate_limit_info'],
): SdkMessage => ({ type: 'rate_limit_event', rate_limit_info: info });

/** The usage event the default `result()` produces, for asserting a turn's full event list. */
const usageEvent: RuntimeEvent = {
  kind: 'usage',
  usage: {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 3,
    estimatedCostUsd: 0.01,
    byModel: { 'claude-sonnet-5-6': { inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0.01 } },
  },
};

async function drain(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const out: RuntimeEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

const hi: TurnInput = { parts: [{ kind: 'text', text: 'hello' }] };

test('claude-plan.runtime: start refuses an API-key login — the turn must draw from the plan', async () => {
  const { rt } = makeRuntime({
    onTurn: () => [result()],
    init: { ...defaultInit(EXPECTED), apiKeySource: 'ANTHROPIC_API_KEY' },
  });
  rt.bind(fakeRun());
  await assert.rejects(() => rt.start(spec()), /subscription login, not an API key/);
});

test('claude-plan.runtime: start refuses a tool list that is not exactly Xinu’s', async () => {
  const extra = makeRuntime({ onTurn: () => [result()], init: defaultInit([...EXPECTED, 'Bash']) });
  extra.rt.bind(fakeRun());
  await assert.rejects(() => extra.rt.start(spec()), /tool list other than Xinu/);

  const missing = makeRuntime({ onTurn: () => [result()], init: defaultInit([mcpName('files')]) });
  missing.rt.bind(fakeRun());
  await assert.rejects(() => missing.rt.start(spec()), /tool list other than Xinu/);
});

test('claude-plan.runtime: start without a bound run is a programming error', async () => {
  const { rt } = makeRuntime({ onTurn: () => [result()] });
  await assert.rejects(() => rt.start(spec()), /no bound run/);
});

test('claude-plan.runtime: a refused init closes the session rather than leaving it open (A8)', async () => {
  const { rt, transport } = makeRuntime({
    onTurn: () => [result()],
    init: { ...defaultInit(EXPECTED), apiKeySource: 'ANTHROPIC_API_KEY' },
  });
  rt.bind(fakeRun());
  await assert.rejects(() => rt.start(spec()), /subscription login/);
  assert.equal(transport.sessions[0]!.closed, true, 'the refused session is closed');
});

test('claude-plan.runtime: start refuses when the Xinu tool server did not connect (A5)', async () => {
  const { rt } = makeRuntime({
    onTurn: () => [result()],
    init: { ...defaultInit(EXPECTED), mcp_servers: [{ name: 'xinu', status: 'pending' }] },
  });
  rt.bind(fakeRun());
  await assert.rejects(() => rt.start(spec()), /Xinu tool server did not connect/);
});

test('claude-plan.runtime: start refuses a model the runtime substituted for the requested one (A5)', async () => {
  const { rt } = makeRuntime({ onTurn: () => [result()], init: defaultInit(EXPECTED, 'claude-haiku-5-5') });
  rt.bind(fakeRun());
  await assert.rejects(() => rt.start(spec({ model: 'claude-sonnet-5-6' })), /not the requested claude-sonnet-5-6/);
});

test('claude-plan.runtime: a terminal frame before init is refused (A5)', async () => {
  const { rt, transport } = makeRuntime({ onTurn: () => [result()], preInit: [result()] });
  rt.bind(fakeRun());
  await assert.rejects(() => rt.start(spec()), /before it was ready/);
  assert.equal(transport.sessions[0]!.closed, true);
});

test('claude-plan.runtime: a session that never sends init is bounded and closed (A5)', async () => {
  const { rt, transport, clock } = makeRuntime({ onTurn: () => [], init: null });
  rt.bind(fakeRun());
  const started = rt.start(spec());
  const rejected = assert.rejects(started, /did not become ready in time/); // attach before advancing the clock
  await clock.advance(10_000);
  await rejected;
  assert.equal(transport.sessions[0]!.closed, true);
});

test('claude-plan.runtime: a turn streams text, then usage, then done:succeeded', async () => {
  const { rt, transport } = makeRuntime({ onTurn: () => [text('Hel'), text('lo'), result()] });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.deepEqual(events, [
    { kind: 'text', text: 'Hel' },
    { kind: 'text', text: 'lo' },
    {
      kind: 'usage',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 2,
        cacheWriteTokens: 3,
        estimatedCostUsd: 0.01,
        byModel: { 'claude-sonnet-5-6': { inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0.01 } },
      },
    },
    { kind: 'done', reason: 'succeeded' },
  ]);
  assert.equal(transport.sessions[0]!.pushed.length, 1, 'the user message was pushed once');
  await rt.stop();
});

test('claude-plan.runtime: the lockdown options the transport received switch Claude Code off', async () => {
  const { rt, transport } = makeRuntime({
    onTurn: () => [result()],
    init: defaultInit(EXPECTED, 'claude-opus-5-6'),
  });
  rt.bind(fakeRun());
  await rt.start(spec({ loginDir: '/profiles/work', model: 'claude-opus-5-6' }));
  const o = transport.lastOptions!;
  assert.equal(o.model, 'claude-opus-5-6', 'the bot’s chosen model reaches the session');
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.env['CLAUDE_CONFIG_DIR'], '/profiles/work');
  assert.equal(o.env['ANTHROPIC_API_KEY'], undefined);
  assert.deepEqual(Object.keys(o.mcpServers), ['xinu']);
  await rt.stop();
});

test('claude-plan.runtime: a rejected rate-limit event ends the turn as provider_quota with a reset notice', async () => {
  // The documented shape: a rate_limit_event (rejected, credits_required) then a result; is_error is set too.
  const { rt } = makeRuntime({
    onTurn: () => [
      rateLimit({ status: 'rejected', errorCode: 'credits_required', resetsAt: 1_000 }),
      result({ is_error: true, api_error_status: 429 }),
    ],
  });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.deepEqual(events.at(-2), {
    kind: 'notice',
    code: 'claude_plan_limit',
    text: `plan limit reached; resets ${new Date(1_000).toISOString()}`,
  });
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'provider_quota' });
  await rt.stop();
});

test('claude-plan.runtime: a plan-limit warning surfaces a notice but the turn still succeeds', async () => {
  const { rt } = makeRuntime({
    onTurn: () => [rateLimit({ status: 'allowed_warning', overageEnabled: false }), text('ok'), result()],
  });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.ok(
    events.some((e) => e.kind === 'notice' && e.code === 'claude_plan_limit_warning'),
    'the warning is shown',
  );
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'succeeded' });
  await rt.stop();
});

test('claude-plan.runtime: an is_error result is read as its API status, not as a success (A6)', async () => {
  // A failed API request ends the turn with subtype 'success' and is_error true; the status says which failure.
  const cases: { status: number; reason: string }[] = [
    { status: 401, reason: 'needs_sign_in' },
    { status: 429, reason: 'provider_quota' },
    { status: 529, reason: 'provider_capacity' },
    { status: 500, reason: 'provider_error' },
  ];
  for (const c of cases) {
    const { rt } = makeRuntime({
      onTurn: () => [result({ subtype: 'success', is_error: true, api_error_status: c.status })],
    });
    rt.bind(fakeRun());
    await rt.start(spec());
    const events = await drain(rt.send(hi));
    assert.deepEqual(events.at(-1), { kind: 'done', reason: c.reason }, `status ${c.status}`);
    await rt.stop();
  }
});

test('claude-plan.runtime: an error subtype with no API status is a provider_error', async () => {
  const { rt } = makeRuntime({ onTurn: () => [result({ subtype: 'error_max_turns' })] });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'provider_error' });
  await rt.stop();
});

test('claude-plan.runtime: a non-init system frame is not mistaken for a tool-list change (A6)', async () => {
  const statusFrame: SdkMessage = { type: 'system', subtype: 'status', tools: [mcpName('files')] };
  const { rt } = makeRuntime({ onTurn: () => [statusFrame, text('ok'), result()] });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.ok(
    !events.some((e) => e.kind === 'notice' && e.code === 'claude_plan_toollist'),
    'a status frame does not look like a changed tool list',
  );
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'succeeded' });
  await rt.stop();
});

test('claude-plan.runtime: events do not leak across turns, and a stream with no frames is not stranded (A9)', async () => {
  let turn = 0;
  const { rt } = makeRuntime({
    onTurn: () => {
      turn += 1;
      return turn === 1 ? [text('first'), result()] : []; // the second turn produces no frames at all
    },
  });
  rt.bind(fakeRun());
  await rt.start(spec());
  const one = await drain(rt.send(hi));
  assert.deepEqual(one, [
    { kind: 'text', text: 'first' },
    usageEvent,
    { kind: 'done', reason: 'succeeded' },
  ]);
  // The second turn never yields a terminal frame; stop() must let its drain return rather than hang.
  const second = rt.send(hi);
  await rt.stop();
  const two = await drain(second);
  assert.deepEqual(two, [], 'the stranded turn ends empty once the session stops, with no first-turn leftovers');
});

test('claude-plan.runtime: a tool list that changes mid-session stops the turn and closes the session (A8)', async () => {
  const changed: SdkMessage = { ...defaultInit([mcpName('files')]) };
  const { rt, transport } = makeRuntime({ onTurn: () => [text('working'), changed, result()] });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = await drain(rt.send(hi));
  assert.deepEqual(events, [
    { kind: 'text', text: 'working' },
    { kind: 'notice', code: 'claude_plan_toollist', text: 'tool list changed mid-session' },
    { kind: 'done', reason: 'provider_error' },
  ]);
  await settle();
  assert.equal(transport.sessions[0]!.closed, true, 'the untrustworthy session is closed');
  // A later send cannot reuse the broken session (it would otherwise consume the stale next result).
  assert.throws(() => rt.send(hi), /send before start/);
  await rt.stop();
});

test('claude-plan.runtime: a tool outside Xinu’s set is a bypass and ends the turn as provider_error', async () => {
  const transportRef: { t?: FakeTransport } = {};
  const made = makeRuntime({
    onTurn: async () => {
      // The model tries a built-in; the gate denies it and flags the bypass before the result arrives.
      await transportRef.t!.lastOptions!.canUseTool('Bash', {});
      return [result()];
    },
  });
  transportRef.t = made.transport;
  made.rt.bind(fakeRun());
  await made.rt.start(spec());
  const events = await drain(made.rt.send(hi));
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'provider_error' });
  await made.rt.stop();
});

test('claude-plan.runtime: a private result withheld from a training provider ends as provider_not_allowed', async () => {
  const transportRef: { t?: FakeTransport } = {};
  const made = makeRuntime({
    onCall: () => ({
      status: 'ok',
      result: {
        text: 'secret',
        origin: 'owner',
        labels: { spaces: ['home'], private: true, untrusted: false, privateSources: ['notes'] },
      },
    }),
    onTurn: async () => {
      const handler = transportRef.t!.lastOptions!.mcpServers['xinu']!.tools[0]!.handler;
      await handler({ operation: 'read', args: {} });
      return [result()];
    },
  });
  transportRef.t = made.transport;
  made.rt.bind(fakeRun());
  await made.rt.start(spec({ trains: 'yes' }));
  const events = await drain(made.rt.send(hi));
  const toolEvents = events.filter((e) => e.kind === 'tool');
  assert.deepEqual(toolEvents, [{ kind: 'tool', tool: 'files', status: 'denied' }]);
  assert.deepEqual(events.at(-1), { kind: 'done', reason: 'provider_not_allowed' });
  await made.rt.stop();
});

test('claude-plan.runtime: an interrupted turn ends as cancelled and interrupts the session', async () => {
  const { rt, transport } = makeRuntime({ onTurn: () => [result()] });
  rt.bind(fakeRun());
  await rt.start(spec());
  const events = rt.send(hi);
  rt.interrupt();
  const collected = await drain(events);
  assert.deepEqual(collected.at(-1), { kind: 'done', reason: 'cancelled' });
  assert.equal(transport.sessions[0]!.interrupts, 1);
  await rt.stop();
});

test('claude-plan.runtime: each new turn resets the per-turn flags', async () => {
  const transportRef: { t?: FakeTransport } = {};
  let first = true;
  const made = makeRuntime({
    onTurn: async () => {
      if (first) {
        first = false;
        await transportRef.t!.lastOptions!.canUseTool('Bash', {});
      }
      return [result()];
    },
  });
  transportRef.t = made.transport;
  made.rt.bind(fakeRun());
  await made.rt.start(spec());
  const one = await drain(made.rt.send(hi));
  assert.deepEqual(one.at(-1), { kind: 'done', reason: 'provider_error' }, 'first turn saw the bypass');
  const two = await drain(made.rt.send(hi));
  assert.deepEqual(two.at(-1), { kind: 'done', reason: 'succeeded' }, 'the bypass flag did not carry over');
  await made.rt.stop();
});
