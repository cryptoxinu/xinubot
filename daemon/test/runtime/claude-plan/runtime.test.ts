/**
 * The Claude-plan runtime, driven end to end against the fake SDK seam (no SDK, no network). These prove the rulings:
 * one send is one persisted model step with a single owner-zero plan_turn (ruling 2); the daemon history is the one
 * truth — a fresh session is handed the conversation once as a record and a purged thread is never resumed (ruling 1);
 * a live session is reused within a run; admission, init checks, the plan limit and redaction hold.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorBody, JsonObject } from '@xinu/proto';
import type { Logger } from '../../../src/log.ts';
import type { ModelRef } from '../../../src/models/types.ts';
import type { Pictures } from '../../../src/pictures/types.ts';
import type { RedactPlace, Redactor } from '../../../src/ports.ts';
import type { AdmitDeps } from '../../../src/runtime/claude-plan/admission.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from '../../../src/runtime/claude-plan/runtime.ts';
import { mcpName } from '../../../src/runtime/claude-plan/tool-server.ts';
import type {
  SdkInitMessage,
  SdkMessage,
  SdkResultMessage,
} from '../../../src/runtime/claude-plan/transport.ts';
import { type Entry, part, userEntry } from '../../../src/runtime/history.ts';
import { fileLine } from '../../../src/runtime/pictures.ts';
import type { RuntimeEvent } from '../../../src/runtime/types.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { openEyes } from '../../support/open-eyes.ts';
import { FakeTransport, type TurnScript, defaultInit } from '../../support/fake-subscription-transport.ts';
import {
  FakeBudget,
  FakeExecutor,
  FakeLabels,
  FakeStepStore,
  HOME,
  MarkingRedactor,
  PRIVATE,
  drain,
  fakeAdmit,
  fakeRun,
  fakeRunContext,
  fakeSpec,
  fakeTurnInput,
  okCalled,
} from '../../support/fake-runtime-deps.ts';

const TOOLS = ['files', 'tool_search'];
const EXPECTED = TOOLS.map(mcpName);
const silentLog: Logger = { info: () => undefined, error: () => undefined };

const say = (text: string): SdkMessage => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
});
const resultOk = (o: Partial<SdkResultMessage> = {}): SdkResultMessage => ({
  type: 'result',
  subtype: 'success',
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
  total_cost_usd: 0.002,
  ...o,
});

interface Made {
  rt: ClaudePlanRuntime;
  transport: FakeTransport;
  executor: FakeExecutor;
  redactor: MarkingRedactor;
  contexts: FakeStepStore;
  labels: FakeLabels;
  clock: FakeClock;
}

function makeRuntime(o: {
  onTurn: TurnScript;
  init?: SdkInitMessage | null;
  preInit?: SdkMessage[];
  executor?: FakeExecutor;
  admit?: AdmitDeps;
  redactor?: MarkingRedactor;
  trains?: 'no' | 'yes' | 'unknown';
  log?: Logger;
  pictures?: Pictures;
}): Made {
  const transport = new FakeTransport({
    init: o.init === undefined ? defaultInit(EXPECTED) : o.init,
    ...(o.preInit === undefined ? {} : { preInit: o.preInit }),
    onTurn: o.onTurn,
  });
  const executor = o.executor ?? new FakeExecutor();
  const redactor = o.redactor ?? new MarkingRedactor();
  const contexts = new FakeStepStore();
  const labels = new FakeLabels();
  const clock = new FakeClock();
  const deps: RuntimeDeps = {
    transport,
    redactor,
    clock,
    log: o.log ?? silentLog,
    contexts,
    labels,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/x' },
    maxTurns: 10,
    admit: o.admit ?? fakeAdmit(),
    loginDir: (p) => `/login/${p}`,
    workDir: (t) => `/work/${t}`,
    trains: () => o.trains ?? 'no',
    pictures: () => o.pictures ?? null,
  };
  const rt = new ClaudePlanRuntime(deps);
  return { rt, transport, executor, redactor, contexts, labels, clock };
}

async function turn(
  m: Made,
  o: { history?: Entry[]; chain?: ModelRef[]; run?: Parameters<typeof fakeRun>[0]; input?: Entry[] } = {},
): Promise<{ events: RuntimeEvent[]; budget: FakeBudget; taken: boolean }> {
  const spec = fakeSpec({
    tools: m.executor,
    toolNames: TOOLS,
    ...(o.history === undefined ? {} : { history: o.history }),
    ...(o.chain === undefined ? {} : { chain: o.chain }),
  });
  await m.rt.start(spec);
  const { ctx, budget } = fakeRunContext(o.run === undefined ? {} : { run: fakeRun(o.run) });
  const wrapped = fakeTurnInput({ ctx, ...(o.input === undefined ? {} : { input: o.input }) });
  const events = (await drain(m.rt.send(wrapped.input))) as RuntimeEvent[];
  return { events, budget, taken: wrapped.taken() };
}

const types = (events: RuntimeEvent[]): string[] => events.map((e) => e.type);
const done = (events: RuntimeEvent[]): Extract<RuntimeEvent, { type: 'done' }> =>
  events.find((e) => e.type === 'done') as Extract<RuntimeEvent, { type: 'done' }>;
const pushedText = (m: Made, session = 0): string =>
  (m.transport.sessions[session]?.pushed[0]?.message.content ?? [])
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n');

// -- A plain turn (ruling 2)

test('a plain turn persists one model step and books one owner-zero plan turn', async () => {
  const m = makeRuntime({ onTurn: () => [say('Hi '), say('there'), resultOk()] });
  const { events, budget } = await turn(m);

  assert.deepEqual(types(events), ['text', 'text', 'usage', 'answer', 'done']);
  assert.equal(done(events).reason, 'end');

  // Exactly one reservation and one settlement, for one plan_turn at zero billed cost (owner-zero, R-117e).
  assert.equal(budget.reserved.length, 1);
  assert.equal(budget.reserved[0]?.amountMicro, 0);
  assert.equal(budget.settled.length, 1);
  const usage = budget.settled[0]?.usage;
  assert.ok(usage !== null && usage !== undefined);
  assert.equal(usage.units['plan_turn'], 1);
  assert.equal(usage.costMicro, 0);
  assert.equal(usage.estimated, true);

  // One model step, kept with the answer and the model that gave it.
  const step = m.contexts.last();
  assert.ok(step !== null);
  assert.equal(step.reason, 'end');
  assert.deepEqual(step.ref, { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'anthropic' });
  const text = step.output?.parts.flatMap((p) => (p.block.type === 'text' ? [p.block.text] : [])).join('');
  assert.equal(text, 'Hi there');
});

test('usage carries a zero cost even though the SDK reports a vendor total', async () => {
  const m = makeRuntime({ onTurn: () => [say('x'), resultOk({ total_cost_usd: 1.5 })] });
  const { events } = await turn(m);
  const u = events.find((e) => e.type === 'usage') as Extract<RuntimeEvent, { type: 'usage' }>;
  assert.equal(u.costMicro, 0);
});

// -- Pictures (L48b)

test('pictures.plan: a plan gets the copy of a picture that has to be seen, and the note of every other one', async () => {
  const said: string[] = [];
  const pictures = openEyes(
    { port: () => assert.fail('the bytes come from the copy') },
    {
      admit: (all) => Promise.resolve(new Set(all.map((p) => p.blob).filter((b) => b !== 'card'))),
      attachmentNote: (blob) => `[Picture, file ${blob}: a note]`,
      open: (blob) => Promise.resolve({ bytes: Buffer.from(`copy of ${blob}`), mediaType: 'image/jpeg' }),
      described: (blob, _, { state, text = '' }) => void said.push(`${blob} ${state} ${text}`),
    },
  );
  const sends = (blob: string) => [
    part('file', { type: 'text', text: fileLine({ mediaType: 'image/png', blob }) }, HOME),
    part('file', { type: 'image', blob, mediaType: 'image/png' }, HOME),
  ];
  const input = [
    userEntry(part('owner', { type: 'text', text: 'and this?' }, HOME), ...sends('board'), ...sends('card')),
  ];
  const m = makeRuntime({ onTurn: () => [say('A board.'), resultOk()], pictures });
  await turn(m, { input });
  const sent = JSON.stringify(m.transport.sessions[0]?.pushed);
  assert.equal(sent.split('"type":"image"').length, 2);
  assert.ok(sent.includes(Buffer.from('copy of board').toString('base64')));
  assert.ok(sent.includes('file card: a note') && !sent.includes('file board: a note'));
  assert.deepEqual(said, ['board shown A board.']);

  // More than one request may hold, and nobody there who reads pictures.
  const many = makeRuntime({ onTurn: () => [say('ok'), resultOk()], pictures });
  await turn(many, { input: [userEntry(...['a', 'b', 'c', 'd', 'e', 'f'].flatMap(sends))] });
  const six = JSON.stringify(many.transport.sessions[0]?.pushed);
  assert.equal(six.split('"type":"image"').length, 6);
  assert.ok(six.includes('file f: a note'));
  const off = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  await turn(off, { input });
  assert.ok(!JSON.stringify(off.transport.sessions[0]?.pushed).includes('"type":"image"'));
  assert.ok(pushedText(off).includes('nobody has seen this one'));
});

/** A picture that is read for a while, and what happens in that time. */
function readingWhile(happens: () => void): { pictures: Pictures; input: Entry[] } {
  const pictures = openEyes(
    { port: () => assert.fail('the bytes come from the copy') },
    {
      admit: async (all) => {
        await Promise.resolve();
        happens();
        return new Set(all.map((p) => p.blob));
      },
      open: () => Promise.resolve({ bytes: Buffer.from('pixels'), mediaType: 'image/jpeg' }),
    },
  );
  const image = part('file', { type: 'image', blob: 'board', mediaType: 'image/png' }, HOME);
  return { pictures, input: [userEntry(part('owner', { type: 'text', text: 'and this?' }, HOME), image)] };
}

test('pictures.plan: nothing is sent when the owner closes the provider while a picture is read', async () => {
  let isOpen = true;
  const { pictures, input } = readingWhile(() => (isOpen = false));
  const m = makeRuntime({
    ...{ onTurn: () => [say('A board.'), resultOk()], pictures },
    admit: fakeAdmit({ allowed: (chain) => (isOpen ? chain : []) }),
  });
  const { events, budget, taken } = await turn(m, { input });
  assert.deepEqual(
    m.transport.sessions.flatMap((s) => s.pushed),
    [],
  );
  const end = done(events);
  assert.equal(end.error?.code, 'provider_not_allowed');
  assert.equal(taken, true);
  assert.deepEqual(
    budget.settled.map((s) => s.usage),
    [null],
    'nothing is booked for it',
  );
  assert.equal(m.contexts.last()?.output, null);
});

test('pictures.plan: nothing is sent when the owner says stop while a picture is read', async () => {
  let isFirst = true;
  const { pictures, input } = readingWhile(() => {
    if (isFirst) m.rt.interrupt();
    isFirst = false;
  });
  const m = makeRuntime({ onTurn: () => [say('A board.'), resultOk()], pictures });
  const { events } = await turn(m, { input });
  assert.deepEqual(
    m.transport.sessions.flatMap((s) => s.pushed),
    [],
  );
  assert.deepEqual(
    events.map((e) => (e.type === 'done' ? e.reason : e.type)),
    ['interrupted'],
  );
});

// -- The one truth: handover and no disk resume (ruling 1)

test('a fresh thread is sent no handover record', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  await turn(m, { history: [] });
  assert.ok(!pushedText(m).includes('record of this conversation'));
});

test('a thread with history is handed the conversation over once, as a record', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  const history: Entry[] = [
    userEntry(part('owner', { type: 'text', text: 'what is my name' }, HOME)),
    { role: 'assistant', parts: [part('bot', { type: 'text', text: 'Sam' }, HOME)], at: 0, run: 'r0' },
  ];
  await turn(m, { history });
  const sent = pushedText(m);
  assert.ok(sent.includes('record of this conversation'), 'the handover head is present');
  assert.ok(sent.includes('what is my name'), 'the earlier owner words are in the record');
});

test('a purged thread is never resumed: the SDK options carry no resume handle', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  await turn(m, { history: [userEntry(part('owner', { type: 'text', text: 'earlier' }, HOME))] });
  const opts = m.transport.lastOptions as unknown as Record<string, unknown>;
  assert.ok(!('resume' in opts), 'no resume field');
  assert.ok(!('continue' in opts), 'no continue field');
  assert.ok(!('resumeSessionAt' in opts), 'no resume-at field');
  // The conversation is rebuilt from the daemon history as a record, not from any on-disk session.
  assert.ok(pushedText(m).includes('record of this conversation'));
});

test('a new runtime instance for the same thread opens a fresh session and re-hands over', async () => {
  const history = [userEntry(part('owner', { type: 'text', text: 'earlier' }, HOME))];
  const first = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  await turn(first, { history });
  const second = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  await turn(second, { history });
  assert.equal(second.transport.sessions.length, 1, 'a brand-new session, not a resumed one');
  assert.ok(pushedText(second).includes('record of this conversation'));
});

test('within a run a live session is reused and the next turn sends only the new input', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  await m.rt.start(spec);

  for (const text of ['first', 'second']) {
    const { ctx } = fakeRunContext({});
    const w = fakeTurnInput({ ctx, input: [userEntry(part('owner', { type: 'text', text }, HOME))] });
    await drain(m.rt.send(w.input));
  }
  assert.equal(m.transport.sessions.length, 1, 'one session for both turns');
  const session = m.transport.sessions[0];
  assert.equal(session?.pushed.length, 2, 'two user messages, one per turn');
  const secondSent = (session?.pushed[1]?.message.content ?? [])
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n');
  assert.ok(secondSent.includes('second'));
  assert.ok(!secondSent.includes('record of this conversation'), 'no second handover on reuse');
});

// -- Admission (A4, A7)

for (const c of [
  { name: 'unattended', run: { attended: false } },
  { name: 'a child turn', run: { parentId: 'parent-1' } },
]) {
  test(`admission refuses ${c.name} and never opens a session`, async () => {
    const m = makeRuntime({ onTurn: () => [resultOk()] });
    const { events, taken } = await turn(m, { run: c.run });
    const d = done(events);
    assert.equal(d.reason, 'error');
    assert.equal(d.error?.code, 'provider_not_allowed');
    assert.equal(m.transport.sessions.length, 0, 'nothing was sent to a child session');
    assert.ok(taken, 'the input is still marked read so it is not shown twice');
  });
}

test('admission refuses when paid overage is on', async () => {
  const m = makeRuntime({ onTurn: () => [resultOk()], admit: fakeAdmit({}, { overageEnabled: true }) });
  const { events } = await turn(m);
  assert.equal(done(events).error?.code, 'provider_not_allowed');
  assert.equal(m.transport.sessions.length, 0);
});

test('admission refuses a turn whose provider this lane does not serve', async () => {
  const m = makeRuntime({ onTurn: () => [resultOk()] });
  const { events } = await turn(m, { chain: [{ provider: 'openai', model: 'gpt-x' }] });
  assert.equal(done(events).error?.code, 'provider_not_allowed');
  assert.equal(m.transport.sessions.length, 0);
});

// -- Init checks (A5, A6, R-147)

const initCases: { name: string; init: SdkInitMessage; code: ErrorBody['code'] }[] = [
  {
    name: 'an API-key login',
    init: { ...defaultInit(EXPECTED), apiKeySource: 'environment' },
    code: 'unsupported',
  },
  { name: 'a wrong model', init: { ...defaultInit(EXPECTED), model: 'some-other' }, code: 'unsupported' },
  {
    name: 'the xinu server not connected',
    init: { ...defaultInit(EXPECTED), mcp_servers: [{ name: 'xinu', status: 'failed' }] },
    code: 'unsupported',
  },
  { name: 'a tool list that is not Xinu’s', init: defaultInit([...EXPECTED, 'Bash']), code: 'tool_failed' },
];
for (const c of initCases) {
  test(`init is refused for ${c.name}`, async () => {
    const m = makeRuntime({ onTurn: () => [resultOk()], init: c.init });
    const { events } = await turn(m);
    const d = done(events);
    assert.equal(d.reason, 'error');
    assert.equal(d.error?.code, c.code);
  });
}

// -- The plan limit ends the turn, never a second login (standing ruling)

test('a rejected plan limit ends the turn with provider_quota', async () => {
  const m = makeRuntime({
    onTurn: () => [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_100_000 } },
      resultOk(),
    ],
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_quota');
  assert.equal(m.transport.sessions.length, 1, 'no second session was opened to get past the limit');
});

// -- A failed request ends with a provider error, not success

test('a failed request (is_error with success subtype) ends with a provider error', async () => {
  const m = makeRuntime({ onTurn: () => [resultOk({ is_error: true, api_error_status: 503 })] });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_capacity');
});

// -- Tools go through the one executor; results are redacted and private ones withheld

test('a tool call runs through the executor and its result is redacted at the provider boundary', async () => {
  const executor = new FakeExecutor((_, stepId) => okCalled(stepId, 'secret-free text'));
  const m = makeRuntime({
    executor,
    onTurn: async () => {
      const tool = toolHandler(m, 'files');
      const r = await tool({ operation: 'read', args: { path: 'a' } });
      assert.equal(r.isError ?? false, false);
      assert.equal(r.content[0]?.text, '[provider]secret-free text', 'redacted at provider');
      return [resultOk()];
    },
  });
  const { events } = await turn(m);
  assert.equal(done(events).reason, 'end');
  assert.equal(executor.calls.length, 1);
  assert.equal(executor.calls[0]?.name, 'files');
  // The operation rides inside args as `op` (targetOf/fieldsOf), last so the model cannot shadow it.
  assert.deepEqual(executor.calls[0]?.args, { path: 'a', op: 'read' });
  assert.ok(m.redactor.places.includes('provider'));
  const tool = events.filter((e) => e.type === 'tool');
  assert.deepEqual(
    tool.map((e) => (e as { phase: string }).phase),
    ['started', 'finished'],
  );
});

test('a private result is withheld from a provider that may train (R-114)', async () => {
  const executor = new FakeExecutor((_, stepId) => okCalled(stepId, 'top secret', PRIVATE));
  const m = makeRuntime({
    executor,
    trains: 'yes',
    onTurn: async () => {
      const r = await toolHandler(m, 'files')({ operation: 'read', args: {} });
      assert.equal(r.isError, true);
      assert.ok(!r.content[0]?.text.includes('top secret'), 'the secret never reached the provider');
      return [resultOk()];
    },
  });
  const { events } = await turn(m);
  // The turn itself ends; the withhold shows in the terminal as provider_not_allowed.
  assert.equal(done(events).error?.code, 'provider_not_allowed');
});

// -- A tool wait ends the turn and the run waits for the owner (rule 9)

test('a tool that waits for the owner ends the turn with a waiting event', async () => {
  const expiresAt = 1_800_000_050_000;
  const executor = new FakeExecutor((_, stepId) => ({
    content: [],
    origin: 'owner',
    stepId,
    wait: { needs: 'approval', expiresAt },
  }));
  const m = makeRuntime({
    executor,
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'delete', args: {} });
      return [resultOk()];
    },
  });
  const { events } = await turn(m);
  const waiting = events.find((e) => e.type === 'waiting') as Extract<RuntimeEvent, { type: 'waiting' }>;
  assert.ok(waiting !== undefined, 'the turn ends with a waiting event');
  assert.equal(waiting.needs, 'approval');
  assert.equal(waiting.expiresAt, expiresAt);
  assert.equal(m.transport.sessions[0]?.interrupts, 1, 'the child turn was ended at the wait');
});

// -- A tool that is not Xinu’s breaks the lockdown (rule 8, R-147)

test('a non-Xinu tool name trips the gate and breaks the session', async () => {
  const m = makeRuntime({
    onTurn: async () => {
      const d = await m.transport.lastOptions?.canUseTool('Bash', {});
      assert.equal(d?.behavior, 'deny');
      return [resultOk()];
    },
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_error');
});

// -- Budget refusal ends the turn out of budget, before any prompt leaves

test('a budget refusal ends the turn out_of_budget and sends nothing', async () => {
  const m = makeRuntime({ onTurn: () => [resultOk()] });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  await m.rt.start(spec);
  const budget = new FakeBudget();
  budget.refuse = { ok: false, limit: 'day', spent: 10, ceiling: 10 };
  const { ctx } = fakeRunContext({ budget });
  const w = fakeTurnInput({ ctx });
  const events = (await drain(m.rt.send(w.input))) as RuntimeEvent[];
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'out_of_budget');
  assert.equal(d.error?.details?.['limit'], 'day');
  const session = m.transport.sessions[0];
  assert.equal(session?.pushed.length ?? 0, 0, 'no user message was pushed');
});

/** The handler the SDK would call for a Xinu tool, reached through the lockdown options the runtime built. */
function toolHandler(
  m: Made,
  tool: string,
): (args: JsonObject) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  const server = m.transport.lastOptions?.mcpServers['xinu'];
  const def = server?.tools.find((t) => t.name === tool);
  if (def === undefined) throw new Error(`no tool ${tool}`);
  return (args) => def.handler(args);
}

export type { RedactPlace, Redactor };
