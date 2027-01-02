/**
 * The Claude-plan runtime, driven end to end against the fake SDK seam (no SDK, no network). These prove the rulings:
 * one send is one persisted model step with a single owner-zero plan_turn (ruling 2); the daemon history is the one
 * truth — a fresh session is handed the conversation once as a record and a purged thread is never resumed (ruling 1);
 * a live session is reused within a run; admission, init checks, the plan limit and redaction hold.
 */
import '../../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { ErrorBody, Json, JsonObject, Labels } from '@xinu/proto';
import { localWhen } from '../../../src/engine/zone.ts';
import type { Logger } from '../../../src/log.ts';
import type { ModelRef } from '../../../src/models/types.ts';
import type { Pictures } from '../../../src/pictures/types.ts';
import type { RedactPlace, Redactor } from '../../../src/ports.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import type { AdmitDeps } from '../../../src/runtime/claude-plan/admission.ts';
import { accountDiffers } from '../../../src/runtime/claude-plan/billing.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from '../../../src/runtime/claude-plan/runtime.ts';
import { type SessionState, sameSession } from '../../../src/runtime/claude-plan/plan.ts';
import { mcpName } from '../../../src/runtime/claude-plan/tool-server.ts';
import { PlanLogins, signedOut } from '../../../src/runtime/plan-logins.ts';
import type { Called, Resumed } from '../../../src/tools/types.ts';
import type {
  SdkAccount,
  SdkInitMessage,
  SdkMessage,
  SdkResultMessage,
} from '../../../src/runtime/claude-plan/transport.ts';
import {
  type Entry,
  type Part,
  part,
  resultPart,
  textPart,
  userEntry,
} from '../../../src/runtime/history.ts';
import type { StoredStep } from '../../../src/runtime/context.ts';
import { fileLine } from '../../../src/runtime/pictures.ts';
import type { RuntimeEvent, SessionSpec } from '../../../src/runtime/types.ts';
import { FakeClock, settle } from '../../support/fake-clock.ts';
import { tempStore } from '../../support/temp-store.ts';
import { openEyes } from '../../support/open-eyes.ts';
import { FakeTransport, type TurnScript, defaultInit } from '../../support/fake-subscription-transport.ts';
import {
  FakeBudget,
  FakeExecutor,
  FakeLabels,
  FakeStepStore,
  HOME,
  LENIENT,
  MarkingRedactor,
  PRIVATE,
  drain,
  fakeAdmit,
  fakePrefix,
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

// A real, writable temp root for the login and work folders the runtime now makes (0700) and removes on close
// (LN-3, LN-16); cleaned up once when the file's tests finish.
const TMP_BASE = mkdtempSync(join(tmpdir(), 'xinu-plan-rt-'));
after(() => rmSync(TMP_BASE, { recursive: true, force: true }));

interface Made {
  rt: ClaudePlanRuntime;
  transport: FakeTransport;
  executor: FakeExecutor;
  redactor: Redactor & Pick<MarkingRedactor, 'places'>;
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
  redactor?: Redactor & Pick<MarkingRedactor, 'places'>;
  trains?: 'no' | 'yes' | 'unknown';
  log?: Logger;
  pictures?: Pictures;
  look?: RuntimeDeps['look'];
  /** Whether its model sees pictures, as it does without this. */
  sees?: boolean;
  reportLimit?: (p: { provider: string; profile: string }, resetsAt: number | undefined) => void;
  reportSignInLost?: (p: { provider: string; profile: string }, why: string) => void;
  reportBillingLapsed?: (p: { provider: string; profile: string }, why: string) => void;
  reportModelRefused?: (profile: string, model: string) => void;
  rememberAccount?: (profile: string, account: SdkAccount) => void;
  lastAccount?: (profile: string) => SdkAccount | null;
  planLimited?: (profile: string) => number | null;
  planLeaves?: RuntimeDeps['planLeaves'];
  begins?: RuntimeDeps['begins'];
  idleMs?: number;
  interruptGraceMs?: number;
  startupMs?: number;
  programVersion?: string;
  initHangs?: boolean;
  initFails?: boolean;
  endsAfterTurn?: boolean;
  throwsAfterTurn?: boolean;
  throwsBeforeInit?: boolean;
  accounts?: (SdkAccount | null)[];
  zone?: () => string;
}): Made {
  const transport = new FakeTransport({
    init: o.init === undefined ? defaultInit(EXPECTED) : o.init,
    ...(o.preInit === undefined ? {} : { preInit: o.preInit }),
    ...(o.initHangs === undefined ? {} : { initHangs: o.initHangs }),
    ...(o.initFails === undefined ? {} : { initFails: o.initFails }),
    ...(o.endsAfterTurn === undefined ? {} : { endsAfterTurn: o.endsAfterTurn }),
    ...(o.throwsAfterTurn === undefined ? {} : { throwsAfterTurn: o.throwsAfterTurn }),
    ...(o.throwsBeforeInit === undefined ? {} : { throwsBeforeInit: o.throwsBeforeInit }),
    ...(o.accounts === undefined ? {} : { accounts: o.accounts }),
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
    judging: LENIENT,
    baseEnv: { PATH: '/usr/bin', HOME: '/home/x' },
    maxTurns: 10,
    admit: o.admit ?? fakeAdmit(),
    loginDir: (p) => join(TMP_BASE, 'login', p),
    workDir: (t) => join(TMP_BASE, 'work', t),
    trains: () => o.trains ?? 'no',
    pictures: () => o.pictures ?? null,
    look: o.look ?? (() => assert.fail('nobody was chosen for pictures')),
    sees: () => o.sees ?? true,
    reportLimit: o.reportLimit ?? ((): void => undefined),
    reportSignInLost: o.reportSignInLost ?? ((): void => undefined),
    ...(o.reportBillingLapsed === undefined ? {} : { reportBillingLapsed: o.reportBillingLapsed }),
    ...(o.reportModelRefused === undefined ? {} : { reportModelRefused: o.reportModelRefused }),
    ...(o.rememberAccount === undefined ? {} : { rememberAccount: o.rememberAccount }),
    isOtherAccount: (profile, account) => {
      const last = o.lastAccount?.(profile) ?? null;
      return last !== null && accountDiffers(last, account);
    },
    ...(o.planLimited === undefined ? {} : { planLimited: o.planLimited }),
    ...(o.planLeaves === undefined ? {} : { planLeaves: o.planLeaves }),
    ...(o.begins === undefined ? {} : { begins: o.begins }),
    ...(o.idleMs === undefined ? {} : { idleMs: o.idleMs }),
    ...(o.interruptGraceMs === undefined ? {} : { interruptGraceMs: o.interruptGraceMs }),
    ...(o.startupMs === undefined ? {} : { startupMs: o.startupMs }),
    ...(o.programVersion === undefined ? {} : { programVersion: o.programVersion }),
    ...(o.zone === undefined ? {} : { zone: o.zone }),
  };
  const rt = new ClaudePlanRuntime(deps);
  return { rt, transport, executor, redactor, contexts, labels, clock };
}

async function turn(
  m: Made,
  o: { history?: Entry[]; chain?: ModelRef[]; run?: Parameters<typeof fakeRun>[0]; input?: Entry[] } = {},
  specOverride?: SessionSpec,
): Promise<{ events: RuntimeEvent[]; budget: FakeBudget; taken: boolean }> {
  const spec =
    specOverride ??
    fakeSpec({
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
  // BR8-3: the stored answer passes through the 'store' redactor (here the MarkingRedactor, which marks it).
  assert.equal(text, '[store]Hi there');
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
  assert.deepEqual(said, ['board shown [store]A board.'], 'as the answer is kept');

  // A whole Send goes in one request (BR8-38). More than that, and nobody there who reads pictures.
  const names = Array.from({ length: 31 }, (_, i) => `p${i + 1}`);
  const many = makeRuntime({ onTurn: () => [say('ok'), resultOk()], pictures });
  await turn(many, { input: [userEntry(...names.flatMap(sends))] });
  const all = JSON.stringify(many.transport.sessions[0]?.pushed);
  assert.equal(all.split('"type":"image"').length, 31);
  assert.ok(all.includes(Buffer.from('copy of p6').toString('base64')) && !all.includes('file p6: a note'));
  assert.ok(all.includes('file p31: a note'));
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

// R-637 point 6 / finding 6: the durable mark (`send`) is the LAST gate before the prompt leaves — it re-reads the
// leave and only then may the turn go out. So a leave taken back in the window after the turn reserved and before it
// sends (here while a picture is read, the documented slow gap) stops the send: nothing reaches the model. This gate
// lives in the shared runtime, so it holds for the Codex plan too (codex-plan reuses ClaudePlanRuntime with planLeaves
// wired); `codex-plan/whole-daemon` proves the wiring end to end on the Codex fake.
test('R-637.6: nothing is sent when the leave is taken back while a picture is read', async () => {
  let revoked = false;
  const planLeaves = {
    probe: () => true,
    ownerBusy: () => false,
    beginWait: () => 0,
    dropWait: () => undefined,
    reserve: () => ({ turn: { id: 'plt_x', leaveId: 'pll_x', work: 'all' } }),
    // The mark re-reads the leave: once it is taken back, the turn may not send.
    send: () => (revoked ? { refused: 'no_leave' } : { ok: true }),
    settle: () => undefined,
    release: () => undefined,
  } as unknown as NonNullable<RuntimeDeps['planLeaves']>;
  const { pictures, input } = readingWhile(() => (revoked = true));
  const m = makeRuntime({ onTurn: () => [say('A board.'), resultOk()], pictures, planLeaves });
  const { events, taken } = await turn(m, { run: { attended: false }, input });

  assert.deepEqual(
    m.transport.sessions.flatMap((s) => s.pushed),
    [],
    'the mark refused after the leave went, so the prompt never left',
  );
  assert.equal(done(events).error?.code, 'provider_not_allowed');
  assert.equal(taken, true, 'the owner message was taken: the turn ran, it was the send that was stopped');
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
    assert.deepEqual(d.error?.details, { leave: 'no_leave' });
    assert.ok(!taken, 'the input is left for the model that goes on (R-718)');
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

// EN-17 (security): the child always runs the chosen model, chain[0]. A context a contributing space allows only to
// ANOTHER sign-in or model of the same provider must not admit the turn — the plan's single login would otherwise see
// data meant for a different account. RED before the repair: admission filtered the WHOLE chain and admitted whenever
// any same-provider entry survived, so a chain whose chain[0] is forbidden but whose chain[1] is allowed ran chain[0]
// anyway and the owner's message reached it.
for (const kind of ['another model', 'another profile'] as const) {
  test(`EN-17: a context allowed only to ${kind} of this provider does not admit chain[0]`, async () => {
    const self: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6' };
    const other: ModelRef =
      kind === 'another model'
        ? { provider: 'anthropic', model: 'claude-opus-5-6' }
        : { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'other' };
    const m = makeRuntime({
      onTurn: () => [resultOk()],
      // The space policy drops the chosen model (chain[0]) but keeps the OTHER same-provider entry.
      admit: fakeAdmit({
        allowed: (chain) =>
          chain.filter((r) => r.model !== self.model || (r.profile ?? null) !== (self.profile ?? null)),
      }),
    });
    const { events, taken } = await turn(m, { chain: [self, other] });
    assert.equal(
      done(events).error?.code,
      'provider_not_allowed',
      'chain[0] is forbidden, so the turn is refused',
    );
    assert.equal(m.transport.sessions.length, 0, 'nothing of the owner message reached a child');
    assert.ok(taken, 'the input is marked read so the next model picks it up, not shown twice');
  });
}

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

// LN-12: the init frame reports the Claude Code program version, which is checked against the pinned one
// (not the SDK package version), and a second MCP server beside Xinu's ends the turn.
test('init is refused when the program version is not the pinned one', async () => {
  const m = makeRuntime({
    onTurn: () => [resultOk()],
    init: { ...defaultInit(EXPECTED), claude_code_version: '9.9.9' },
    programVersion: '2.1.358',
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'unsupported');
  assert.equal(m.transport.sessions.length, 1, 'the child opened, then the init frame closed it');
});

test('init is refused when a second MCP server stands beside Xinu’s', async () => {
  const m = makeRuntime({
    onTurn: () => [resultOk()],
    init: {
      ...defaultInit(EXPECTED),
      mcp_servers: [
        { name: 'xinu', status: 'connected' },
        { name: 'other', status: 'connected' },
      ],
    },
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'unsupported');
});

test('init passes when the program version matches the pinned one', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()], programVersion: '2.1.358' });
  const { events } = await turn(m);
  assert.equal(done(events).reason, 'end');
});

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

// LN-6: the reset time the owner reads is a clock in their zone, not a UTC ISO stamp. At this epoch a New York clock
// reads 03:xx while UTC reads 08:xx, so the owner-facing sentence must carry the local reading and no `...Z` ISO.
test('LN-6: the plan-limit reset time is shown in the owner’s zone, not UTC', async () => {
  const resetsAt = 1_800_000_100_000;
  const m = makeRuntime({
    zone: () => 'America/New_York',
    onTurn: () => [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ],
  });
  const d = done((await turn(m)).events);
  const msg = d.error?.message ?? '';
  assert.equal(d.error?.details?.['resetsAt'], resetsAt, 'the raw reset epoch is kept in details');
  assert.match(msg, /America\/New_York/, 'the owner’s zone is named');
  assert.doesNotMatch(msg, /\dZ\b|T\d\d:\d\d/, 'no UTC ISO stamp leaks to the owner');
  const expected = localWhen(resetsAt, 'America/New_York');
  assert.ok(msg.includes(expected), `expected the local reading "${expected}" in: ${msg}`);
});

test('a reached plan limit is reported to the breaker, keyed by this sign-in with the reset time (N9)', async () => {
  const limits: { p: { provider: string; profile: string }; resetsAt: number | undefined }[] = [];
  const resetsAt = 1_800_000_100_000;
  const m = makeRuntime({
    reportLimit: (p, r) => limits.push({ p, resetsAt: r }),
    onTurn: () => [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ],
  });
  await turn(m);
  assert.deepEqual(limits, [{ p: { provider: 'anthropic', profile: 'anthropic' }, resetsAt }]);
});

// LN-33: an HTTP 429 on the result — with no rate-limit frame at all — is a reached limit, not the native "credit used
// up" with no way forward. It holds the sign-in and hands on to the next model.
test('LN-33: an HTTP 429 result is a reached plan limit, held and handed on', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    onTurn: () => [resultOk({ is_error: true, api_error_status: 429 })],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', '429 is a limit');
  assert.equal(d.error?.details?.['ownText'], true, 'told as a plan limit, not the native line');
  assert.equal(limits.length, 1, 'the sign-in is held so the next model answers');
});

// LN-33: a `rate_limit` error carried on an assistant frame is a reached limit too, even when the result that follows
// reports no HTTP status.
test('LN-33: a rate_limit error on an assistant frame is a reached plan limit', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    onTurn: () => [{ type: 'assistant', message: { content: [] }, error: 'rate_limit' }, resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'a rate_limit error is a limit');
  assert.equal(d.error?.details?.['ownText'], true);
  assert.equal(limits.length, 1, 'the sign-in is held');
});

// LN-33: a "rejected" frame with no result ever following must not hang until the long idle deadline; after a short
// wait the turn ends as a limit so the next model answers promptly.
test('LN-33: a "rejected" frame with no result ends as a limit after the short wait', async () => {
  const limits: { resetsAt: number | undefined }[] = [];
  const resetsAt = 1_800_000_100_000;
  const m = makeRuntime({
    reportLimit: (_, r) => limits.push({ resetsAt: r }),
    onTurn: () => [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } }],
  });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await m.clock.advance(5_000);
  const events = (await ran) as RuntimeEvent[];
  await started.catch(() => undefined);
  const d = done(events);
  assert.equal(d.error?.code, 'provider_quota', 'the turn ends as a limit, not after the 90s idle');
  assert.equal(d.error?.details?.['resetsAt'], resetsAt, 'the frame’s reset is kept');
  assert.equal(limits.length, 1, 'the sign-in is held at the breaker');
});

// EN-31: on the way back to a wait (an approved call resumes but asks for a sign-in, or a crash is recovered), nothing
// reached the model and no step holds the owner's follow-up. Consuming the input here would mark that follow-up read and
// clear stored inputs, and `told` would mark a still-waiting call as delivered -- together losing the follow-up
// silently. The turn must end as a wait having taken neither, so the engine sees the unread message and goes on at once.
// RED before the repair: the stillWaiting branch committed `input.take` and `told`.
test('EN-31: a resumed call that still waits takes neither the owner follow-up nor the call', async () => {
  let toldCalled = false;
  const stillWaiting: Resumed = {
    callId: 'call_1',
    late: false,
    told: () => {
      toldCalled = true;
    },
    result: {
      content: [],
      origin: 'owner',
      stepId: 'tool-1',
      wait: { needs: 'sign_in', card: 'crd_1', expiresAt: 1_800_000_100_000 },
    },
  };
  const m = makeRuntime({
    onTurn: () => [say('this must never reach the model'), resultOk()],
    executor: new FakeExecutor(undefined, () => [stillWaiting]),
  });
  const { events, taken } = await turn(m, {
    input: [userEntry(part('owner', { type: 'text', text: 'a follow-up while it still waits' }, HOME))],
  });

  assert.ok(
    events.some((e) => e.type === 'waiting'),
    `the turn ends as a wait; got ${types(events).join(',')}`,
  );
  assert.equal(m.transport.sessions.length, 0, 'no child session opened: nothing was pushed to the model');
  assert.equal(taken, false, 'the owner follow-up stays unread, so the engine picks it up at once');
  assert.equal(toldCalled, false, 'a call that still waits is not marked told');
});

// R-637 point 5: a run the owner did not start (here unattended, so not `isOwnersTurn`), whose work a leave would carry
// on the plan sign-in, must NOT draw on it while the owner is working or waiting on that very sign-in. It parks BEFORE the
// turn is begun -- taking neither the owner's message nor any reservation -- as a real wait with ref `plan_busy`, needs
// `limit`, no card. It goes on when the sign-in comes free or at its deadline (both the engine's to decide). RED before
// the gate: the run reserved and pushed to the model while the owner was mid-turn on his own plan.
test('R-637.5: an unattended run waits on `plan_busy` while the owner is on its sign-in, consuming nothing', async () => {
  const calls: string[] = [];
  const planLeaves = {
    probe: () => true,
    ownerBusy: () => true,
    beginWait: () => 1_800_000_000_000, // the first-wait time; well before its 15-minute deadline, so it waits
    dropWait: () => calls.push('dropWait'),
    reserve: () => (calls.push('reserve'), { refused: 'no_leave' }),
    send: () => ({ ok: true }),
    settle: () => undefined,
    release: () => undefined,
  } as unknown as NonNullable<RuntimeDeps['planLeaves']>;
  const m = makeRuntime({ onTurn: () => [say('this must never reach the model'), resultOk()], planLeaves });
  const { events, taken } = await turn(m, {
    run: { attended: false },
    input: [
      userEntry(part('owner', { type: 'text', text: 'run under the leave while the owner is busy' }, HOME)),
    ],
  });

  const wait = events.find((e): e is Extract<RuntimeEvent, { type: 'waiting' }> => e.type === 'waiting');
  assert.ok(wait !== undefined, `the turn ends as a wait; got ${types(events).join(',')}`);
  assert.equal(wait.needs, 'limit');
  assert.equal(wait.ref, 'plan_busy');
  assert.equal(m.transport.sessions.length, 0, 'nothing was pushed to the model');
  assert.equal(taken, false, 'the owner message stays unread, taken by nothing before the wait');
  assert.ok(!calls.includes('reserve'), 'it waits before it would reserve a turn');
  assert.ok(!calls.includes('dropWait'), 'before the deadline the wait mark stays');
});

// R-637 point 5, the deadline: when the whole wait span has passed and the owner is STILL on the sign-in, the run does
// not take the plan out from under him. It drops its mark and falls to its chain this turn -- the next model, or an end
// with the reason on an empty chain (`provider_not_allowed`, never `out_of_budget`) -- rather than reserving the plan
// beside the owner. RED before the fix: the deadline returned null, so the run reserved and pushed to the model while the
// owner was mid-turn on his own plan.
test('R-637.5: past the wait deadline with the owner still busy, the run falls to its chain, not a reservation', async () => {
  const calls: string[] = [];
  const planLeaves = {
    probe: () => true,
    ownerBusy: () => true,
    beginWait: () => 0, // a first-wait at time 0: the 15-minute deadline is long past the test clock, so the span is over
    dropWait: () => calls.push('dropWait'),
    reserve: () => (calls.push('reserve'), { turn: { id: 'plt_x', leaveId: 'pll_x', work: 'all' } }),
    send: () => ({ ok: true }),
    settle: () => undefined,
    release: () => undefined,
  } as unknown as NonNullable<RuntimeDeps['planLeaves']>;
  const m = makeRuntime({ onTurn: () => [say('this must never reach the model'), resultOk()], planLeaves });
  const { events, taken } = await turn(m, {
    run: { attended: false },
    input: [
      userEntry(
        part('owner', { type: 'text', text: 'run under the leave once the owner has waited out' }, HOME),
      ),
    ],
  });

  assert.equal(done(events).reason, 'error', `the turn ends down its chain; got ${types(events).join(',')}`);
  assert.equal(
    done(events).error?.code,
    'provider_not_allowed',
    'it hands the run to its next model, not out_of_budget',
  );
  assert.equal(m.transport.sessions.length, 0, 'nothing was pushed to the model beside the owner');
  assert.ok(calls.includes('dropWait'), 'the deadline drops the wait mark');
  assert.ok(!calls.includes('reserve'), 'it never reserves the plan beside the owner');
  assert.equal(taken, false, 'the owner message stays unread: the run moved on without consuming it');
});

// EN-18: a restart re-drives the run with nothing new and no resumed call. When this run's OWN last step ENDED cleanly
// (`reason === 'end'`), the answer is already stored and `screen.repair` re-delivers it on a crash, so the turn must
// finish without opening a child or asking again -- the owner must not be answered twice. The test is the step's
// `reason`, not its `output`: an ended step is the one to finish on. RED before the resume handling: the plan lane
// re-asked the model, opening a child and producing a second answer.
// A refusal that was judged and kept is an answer too (L42e): the model is not asked a second time for it.
for (const reason of ['end', 'refused'] as const)
  test(`EN-18: a last step of this run that ended cleanly (${reason}) finishes without asking again`, async () => {
    const m = makeRuntime({ onTurn: () => [say('this must never reach the model'), resultOk()] });
    m.contexts.tailResult = {
      runId: 'run-1',
      stopped: false,
      step: {
        v: 2,
        sessionId: 'sess-1',
        ref: { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'anthropic' },
        input: [],
        through: 0,
        output: {
          role: 'assistant',
          parts: [part('bot', { type: 'text', text: 'Answered before the restart.' }, HOME)],
          at: 0,
          run: 'run-1',
        },
        reason,
      },
      tools: [],
    };
    const { events } = await turn(m, { input: [] });
    assert.equal(done(events).reason, 'end', 'the run finishes cleanly, no error');
    assert.equal(m.transport.sessions.length, 0, 'no child opened: the stored answer is not asked for again');
  });

// EN-18: when this run's own last step never ended (a crash after the owner's message was stored, before any answer),
// the owner's message would otherwise sit in the handover record marked "do not act on it". The turn must carry the
// owner's words OUT of the record and into the live prompt once, so the model answers the real question. The
// continuation step stores NO re-copied owner input, so a crash before the answer promotes the same step again, never a
// second copy (promote once). RED before the resume handling: the owner words stayed a dead record and nothing answered.
test('EN-18: an unfinished last step is re-asked with the owner words as the live question, stored once', async () => {
  const ask = {
    ...userEntry(part('owner', { type: 'text', text: 'Please finish the report' }, HOME)),
    run: 'run-1',
  };
  const m = makeRuntime({ onTurn: () => [say('On it.'), resultOk()] });
  m.contexts.tailResult = {
    runId: 'run-1',
    stopped: false,
    step: { v: 2, sessionId: 'sess-1', ref: null, input: [], through: 0, output: null },
    tools: [],
  };
  const { events } = await turn(m, { input: [], history: [ask] });
  assert.equal(done(events).reason, 'end', 'the model answers the promoted question');
  assert.equal(m.transport.sessions.length, 1, 'one child opened to answer the owner');
  assert.match(pushedText(m), /Please finish the report/, 'the owner words are pushed as the live question');
  assert.deepEqual(
    m.contexts.last()?.input,
    [],
    'the continuation step stores no re-copied owner input, so a crash re-promotes the same step, never a second copy',
  );
});

// EN-18 (the fault OWN-1 fixes): `#persistProgress` writes the tool calls of an UNFINISHED turn into the step's `output`
// with `ref: null` and no reason. So a crash after the first tool call leaves a non-null `output` on a step that never
// answered. Ending the run on `output !== null` would wrongly finish it and leave the owner with no answer; the check
// must be whether the step ENDED (`reason === 'end'`), which this step did not. On resume the tool stays in the handover
// record while the owner's words move to the live question, appearing exactly once. RED before the fix: the step's
// non-null `output` made the lane finish the run as done, so NO child opened and the owner was never answered.
test('EN-18: a crash with a tool call in the step output (no reason) resumes, it does not finish as done', async () => {
  const ask = { ...userEntry(part('owner', { type: 'text', text: 'Build it please' }, HOME)), run: 'run-1' };
  const toolRan = {
    ...userEntry(
      resultPart('call_1', { content: [{ type: 'text', text: 'BUILD-OUTPUT-XYZ' }], isError: false }),
    ),
    run: 'run-1',
  };
  const m = makeRuntime({ onTurn: () => [say('Done.'), resultOk()] });
  m.contexts.tailResult = {
    runId: 'run-1',
    stopped: false,
    // What `#persistProgress` leaves after a tool runs but before the turn answers: the tool call and its result in
    // `output`, `ref` still null, and NO reason -- the real code never writes `output: null` for a tool that ran.
    step: {
      v: 2,
      sessionId: 'sess-1',
      ref: null,
      input: [],
      through: 0,
      output: {
        role: 'assistant',
        parts: [
          part('bot', { type: 'tool_call', id: 'call_1', name: 'lookup', args: {} }, HOME),
          resultPart('call_1', { content: [{ type: 'text', text: 'BUILD-OUTPUT-XYZ' }], isError: false }),
        ],
        at: 0,
        run: 'run-1',
      },
    },
    tools: [],
  };
  const { events } = await turn(m, { input: [], history: [ask, toolRan] });
  assert.equal(done(events).reason, 'end', 'the model answers the promoted question, not a wrong "done"');
  assert.equal(
    m.transport.sessions.length,
    1,
    'a child opened: a non-null output on an unfinished step still resumes',
  );
  const pushed = pushedText(m);
  assert.match(pushed, /BUILD-OUTPUT-XYZ/, 'the tool result stays in the record');
  assert.equal(
    [...pushed.matchAll(/Build it please/g)].length,
    1,
    'the owner words are the live question only, not duplicated in the record',
  );
});

// CHANGES 1032: a message that comes while the child of a resumed run is opened is taken by the step that is kept then. It
// was marked as read and never sent, as only the old question went out.
test('restart.unanswered: words that come while the turn begins go out behind the old question', async () => {
  const words = (text: string): Part => part('owner', { type: 'text', text }, HOME);
  const m = makeRuntime({ onTurn: () => [say('Both.'), resultOk()] });
  m.contexts.tailResult = {
    ...{ runId: 'run-1', stopped: false, tools: [] },
    step: { v: 2, sessionId: 'sess-1', ref: null, input: [], through: 0, output: null },
  };
  const history = [{ ...userEntry(words('Finish the report.')), run: 'run-1' }];
  await m.rt.start(fakeSpec({ tools: m.executor, toolNames: TOOLS, history }));
  const { input } = fakeTurnInput({ ctx: fakeRunContext().ctx, input: [] });
  const take = (): void => m.rt.steer([words('And water the plants.')]);
  await drain(m.rt.send({ ...input, take }));
  assert.match(pushedText(m), /Finish the report\.[\s\S]*And water the plants\./);
  assert.equal(m.contexts.last()?.input.length, 1, 'only what is new is kept with the new step');
});

// What code has answered already stands with the answer, as it did the first time.
test('restart.unanswered: a question is asked anew with the notes that stood beside it', async () => {
  const m = makeRuntime({ onTurn: () => [say('Rain.'), resultOk()] });
  m.contexts.tailResult = {
    ...{ runId: 'run-1', stopped: false, tools: [] },
    step: { v: 2, sessionId: 'sess-1', ref: null, input: [], through: 0, output: null },
  };
  const asked = userEntry(
    part('owner', { type: 'text', text: 'Set a timer.' }, HOME),
    part('answered', { type: 'text', text: 'Code has set it.' }, HOME),
    part('owner', { type: 'text', text: 'How is the weather?' }, HOME),
  );
  await turn(m, { input: [], history: [{ ...asked, run: 'run-1' }] });
  assert.match(
    pushedText(m).split('——————————').at(-1) ?? '',
    /Set a timer\.[\s\S]*Code has set it\.[\s\S]*How is the weather\?/,
  );
});

// LN-33: a reached-limit frame that arrives BEFORE the first `init` frame must be kept, not dropped by readInit; it
// ends the turn as a held limit so the next model answers.
test('LN-33: a limit frame before init is kept, not dropped', async () => {
  const limits: { resetsAt: number | undefined }[] = [];
  const resetsAt = 1_800_000_100_000;
  const m = makeRuntime({
    reportLimit: (_, r) => limits.push({ resetsAt: r }),
    preInit: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } }],
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'the pre-init limit is honoured');
  assert.equal(d.error?.details?.['ownText'], true);
  assert.equal(d.error?.details?.['resetsAt'], resetsAt, 'the reset time from the pre-init frame is kept');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

// BR8-5: a raw error thrown reading the stream BEFORE the first `init` frame (the child dies at start-up, the transport
// breaks) is a failed start, not a bare provider_error: like a hung start it ends as a held plan limit, so the sign-in
// is held briefly and the owner's next model answers, rather than dead-ending the message on a start failure.
test('BR8-5: a raw throw before init is a failed start, held and handed on', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    throwsBeforeInit: true,
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.reason, 'error');
  assert.equal(
    d.error?.code,
    'provider_quota',
    'a start failure before init is a held limit, not provider_error',
  );
  assert.equal(d.error?.details?.['ownText'], true, 'the held-plan sentence is the runtime’s own');
  assert.equal(limits.length, 1, 'the sign-in is held so the next model answers');
});

// LN-21: a `credits_required` frame carries status `allowed`, not `rejected`, so only the dedicated branch ends the
// turn. Without it the frame is ignored and the turn ends as a plain answer (RED). It must end as a plan limit, held
// at the breaker, and told honestly as needing bought credits (LN-20), not the native "credit used up".
test('a credits_required frame ends the turn as a plan limit, told as bought credits (LN-20)', async () => {
  const resetsAt = 1_800_000_100_000;
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    onTurn: () => [
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', errorCode: 'credits_required', resetsAt },
      },
      resultOk(),
    ],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_quota');
  assert.equal(
    d.error?.details?.['ownText'],
    true,
    'the plan sentence is the runtime’s own, not the generic one',
  );
  assert.match(String(d.error?.message), /bought credits/);
  assert.equal(limits.length, 1, 'the sign-in is held at the breaker, not sent to a fresh child');
});

// LN-33 (fifth look): a limit sign followed by the child exiting or the stream breaking must still end the turn as a
// limit — not as an incomplete answer or a generic "the stream failed" — so the sign-in is held and the next model
// answers rather than the message going unanswered and repeating.
test('LN-33: a rejected frame then the child exits ends as a held limit', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const resetsAt = 1_800_000_100_000;
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    endsAfterTurn: true,
    onTurn: () => [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } }],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'the exit after a limit is read as the limit');
  assert.equal(d.error?.details?.['resetsAt'], resetsAt, 'the reset from the frame is kept');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

test('LN-33: a rate_limit error then the stream breaks ends as a held limit, not "the stream failed"', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    throwsAfterTurn: true,
    onTurn: () => [{ type: 'assistant', message: { content: [] }, error: 'rate_limit' }],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'a broken stream after a limit is the limit');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

// LN-33 (fifth look): `credits_required` and a `rate_limit` error must arm the short wait like a "rejected" frame, so
// that if the stream then goes silent the turn ends promptly as a limit, not after the 90-second idle deadline.
test('LN-33: a credits_required frame with no result ends as a limit after the short wait', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    onTurn: () => [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', errorCode: 'credits_required' } },
    ],
  });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await m.clock.advance(5_000);
  const events = (await ran) as RuntimeEvent[];
  await started.catch(() => undefined);
  const d = done(events);
  assert.equal(d.error?.code, 'provider_quota', 'the turn ends as a limit, not after the 90s idle');
  assert.match(String(d.error?.message), /bought credits/);
  assert.equal(limits.length, 1, 'the sign-in is held');
});

test('LN-33: a rate_limit error with no result ends as a limit after the short wait', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    onTurn: () => [{ type: 'assistant', message: { content: [] }, error: 'rate_limit' }],
  });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await m.clock.advance(5_000);
  const events = (await ran) as RuntimeEvent[];
  await started.catch(() => undefined);
  const d = done(events);
  assert.equal(d.error?.code, 'provider_quota', 'the turn ends as a limit, not after the 90s idle');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

// LN-33 (fifth look): before the first `init` frame, a 429 result and a `rate_limit` assistant frame are reached
// limits too; they must hold the sign-in and hand on, not give a plain error that repeats the same child every message.
test('LN-33: a 429 result before init is a held limit, not a plain error', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    preInit: [resultOk({ is_error: true, api_error_status: 429 })],
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'a 429 before init holds the plan and hands on');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

test('LN-33: a rate_limit assistant frame before init is a held limit', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    preInit: [{ type: 'assistant', message: { content: [] }, error: 'rate_limit' }],
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'a rate_limit before init holds the plan');
  assert.equal(limits.length, 1, 'the sign-in is held');
});

// LN-33 (fifth look): a start that fails outright — the child exits before `init`, or the login will not even
// initialise — is held briefly and handed to the next model, like a hung start, not dead-ended with no next model.
test('LN-33: the child exiting before init holds the start briefly and hands on', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    init: null,
    endsAfterTurn: true,
    onTurn: () => [],
  });
  const d = done((await turn(m)).events);
  assert.equal(
    d.error?.code,
    'provider_quota',
    'a bare start failure falls to the next model, not a dead end',
  );
  assert.equal(limits.length, 1, 'the sign-in is held briefly');
});

test('LN-33: a login that will not initialise holds the start briefly and hands on', async () => {
  const limits: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportLimit: (p) => limits.push(p),
    initFails: true,
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'initializationResult refusing is treated like a hung start');
  assert.equal(limits.length, 1, 'the sign-in is held briefly');
});

// LN-23: the lane reacted only to `allowed_warning` + `overageEnabled`; the published types also carry `isUsingOverage`
// and `overageInUse`, which say paid overage is ALREADY running, at any status. Without reading them the turn (and its
// next tool call) goes on spending real dollars (RED). Either field, at any status, must end the turn and lapse billing.
for (const field of ['isUsingOverage', 'overageInUse'] as const) {
  test(`a frame that reports ${field} ends the turn and lapses billing, at any status (LN-23)`, async () => {
    const lapses: { provider: string; profile: string }[] = [];
    const m = makeRuntime({
      reportBillingLapsed: (p) => lapses.push(p),
      onTurn: () => [
        { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', [field]: true } },
        say('should not be shown'),
        resultOk(),
      ],
    });
    const d = done((await turn(m)).events);
    assert.equal(d.reason, 'error');
    assert.equal(d.error?.code, 'provider_not_allowed', 'the turn ends rather than spending real dollars');
    assert.deepEqual(
      lapses,
      [{ provider: 'anthropic', profile: 'anthropic' }],
      'the plan-only billing is lapsed once',
    );
  });
}

// LN-4: identity is the owner's email and organization, not a uuid the published account lacks. A fresh session that
// reports a different email is a swapped login, so the signed plan billing is lapsed and the next turn re-checks it.
test('LN-4: a login swap between turns lapses the plan billing', async () => {
  const lapses: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: (p) => lapses.push(p),
    accounts: [
      { email: 'owner@example.test', organization: 'Acme' },
      { email: 'intruder@example.test', organization: 'Acme' },
    ],
  });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  assert.deepEqual(lapses, [], 'the first sign-in is not itself a change');
  // A model change forces a fresh session, which reports a different email — a swapped login.
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-opus-5-6' }] });
  assert.equal(m.transport.sessions.length, 2, 'the model change opened a fresh session');
  assert.deepEqual(
    lapses,
    [{ provider: 'anthropic', profile: 'anthropic' }],
    'the swap lapsed the plan billing once',
  );
});

// R-637 point 14 (desk 2026-12-27): a swap is the owner's own act in the app, which the thrown answer already reports,
// so ending the leave posts NO notice. The runtime ends it by the sign-in with no cause — the engine's silent end.
test('LN-4: a login swap ends the leave silently (by the sign-in, no cause)', async () => {
  const ends: [string, string, unknown, unknown][] = [];
  const planLeaves = {
    probe: () => false,
    reserve: () => ({ refused: 'no_leave' }),
    send: () => ({ refused: 'no_leave' }),
    settle: () => undefined,
    release: () => undefined,
    end: (account: string, by: string, work?: unknown, cause?: unknown) =>
      ends.push([account, by, work, cause]),
  } as unknown as NonNullable<RuntimeDeps['planLeaves']>;
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    planLeaves,
    accounts: [
      { email: 'owner@example.test', organization: 'Acme' },
      { email: 'intruder@example.test', organization: 'Acme' },
    ],
  });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-opus-5-6' }] });
  assert.deepEqual(
    ends,
    [['anthropic', 'sign_in', undefined, undefined]],
    'the swap ends the leave once, by the sign-in, with no cause (so no notice)',
  );
});

// LN-4 (rest): a changed login must not fail the turn — it hands on to the owner's next model like a limit, and the
// owner's message is left for that model to answer, not lost until the message after it.
test('LN-4: a changed account hands the turn to the next model, not a hard failure', async () => {
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    accounts: [
      { email: 'owner@example.test', organization: 'Acme' },
      { email: 'intruder@example.test', organization: 'Acme' },
    ],
  });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  const { events, taken } = await turn(m, {
    chain: [{ provider: 'anthropic', model: 'claude-opus-5-6' }],
  });
  const d = done(events);
  assert.equal(d.error?.code, 'provider_auth', 'a changed account requires a new billing decision');
  assert.equal(d.error?.details?.['ownText'], true, 'the plan-specific sentence is shown');
  assert.ok(!taken, 'the owner message is left for the next model to pick up');
});

test('LN-4: the same login across turns does not lapse billing', async () => {
  const lapses: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: (p) => lapses.push(p),
    accounts: [
      { email: 'owner@example.test', organization: 'Acme' },
      { email: 'owner@example.test', organization: 'Acme' },
    ],
  });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-opus-5-6' }] });
  assert.equal(m.transport.sessions.length, 2, 'a fresh session opened, same owner');
  assert.deepEqual(lapses, [], 'the same email and organization is not a swap');
});

// LN-4 (rest): each run is driven by a fresh runtime object, so the in-memory account is null at its first open. A
// swap is caught across runs only because the last identity is persisted and read back; without that, a login swapped
// between runs (not within one) would never lapse the plan billing.
test('LN-4: a login swap across runs, each a fresh runtime, still lapses the plan billing', async () => {
  const kept = new Map<string, SdkAccount>();
  const remember = (profile: string, account: SdkAccount): void => void kept.set(profile, account);
  const last = (profile: string): SdkAccount | null => kept.get(profile) ?? null;

  const runA = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: () => assert.fail('the first run is not itself a change'),
    rememberAccount: remember,
    lastAccount: last,
    accounts: [{ email: 'owner@example.test', organization: 'Acme' }],
  });
  await turn(runA, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  assert.ok(last('anthropic') !== null, 'the first run remembered the account it saw');

  const lapses: { provider: string; profile: string }[] = [];
  const runB = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: (p) => lapses.push(p),
    rememberAccount: remember,
    lastAccount: last,
    accounts: [{ email: 'intruder@example.test', organization: 'Acme' }],
  });
  await turn(runB, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  assert.deepEqual(
    lapses,
    [{ provider: 'anthropic', profile: 'anthropic' }],
    'a different account on a later run lapsed the plan billing, though the runtime was fresh',
  );
});

// BR8-2: the lapse and the remember are two separate store transactions. On a login swap the lapse must be recorded
// FIRST, so a power cut between the two cannot leave the new login stored as the plan-only one the owner signed while
// the billing yes still stands. RED before the repair: the new identity was remembered before the lapse.
test('BR8-2: a changed login lapses the billing before it remembers the new identity', async () => {
  const order: string[] = [];
  const kept = new Map<string, SdkAccount>();
  const remember = (profile: string, account: SdkAccount): void => {
    order.push('remember');
    kept.set(profile, account);
  };
  const last = (profile: string): SdkAccount | null => kept.get(profile) ?? null;

  const runA = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    rememberAccount: remember,
    lastAccount: last,
    accounts: [{ email: 'owner@example.test', organization: 'Acme' }],
  });
  await turn(runA, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  order.length = 0; // only the swap run's order matters

  const runB = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: () => order.push('lapse'),
    rememberAccount: remember,
    lastAccount: last,
    accounts: [{ email: 'intruder@example.test', organization: 'Acme' }],
  });
  await turn(runB, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  assert.deepEqual(order, ['lapse', 'remember'], 'the lapse is recorded before the new identity');
});

test('LN-4: the same login across runs, each a fresh runtime, does not lapse billing', async () => {
  const kept = new Map<string, SdkAccount>();
  const remember = (profile: string, account: SdkAccount): void => void kept.set(profile, account);
  const last = (profile: string): SdkAccount | null => kept.get(profile) ?? null;
  const acc: SdkAccount = { email: 'owner@example.test', organization: 'Acme' };

  const runA = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    rememberAccount: remember,
    lastAccount: last,
    accounts: [acc],
  });
  await turn(runA, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });

  const lapses: { provider: string; profile: string }[] = [];
  const runB = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    reportBillingLapsed: (p) => lapses.push(p),
    rememberAccount: remember,
    lastAccount: last,
    accounts: [acc],
  });
  await turn(runB, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  assert.deepEqual(lapses, [], 'the same account on a later run is not a swap');
});

// LN-31: a reached plan limit holds the sign-in at the breaker. A continued run keeps its lane, so without a pre-start
// check the next turn would ask the held plan again; instead the turn ends as the plan limit, with no child opened and
// nothing pushed, so the worker hands it to the owner's next model. The hold is not reported again — it already stands.
test('LN-31: a turn on a sign-in already held by a plan limit opens no child and ends as the limit', async () => {
  const reports: unknown[] = [];
  const held = 2_000_000_000_000;
  const m = makeRuntime({
    onTurn: () => assert.fail('the held plan must not be asked'),
    reportLimit: (p, r) => reports.push({ p, r }),
    planLimited: () => held,
    zone: () => 'UTC',
  });
  const { events, taken } = await turn(m, { chain: [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }] });
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_quota', 'the turn ends as the plan limit');
  assert.equal(
    d.error?.details?.['ownText'],
    true,
    'with the lane’s own wording, so the worker falls to the next model',
  );
  assert.equal(d.error?.details?.['resetsAt'], held, 'and carries the hold’s reset time');
  assert.equal(m.transport.sessions.length, 0, 'no child was opened for the held plan');
  assert.ok(!taken, 'the owner message is left unconsumed, so the native lane shows it once');
  assert.deepEqual(reports, [], 'the hold already stands, so it is not reported a second time');
});

test('LN-31: a turn on a sign-in with no hold runs normally', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()], planLimited: () => null });
  const { events } = await turn(m);
  assert.equal(done(events).reason, 'end');
  assert.equal(m.transport.sessions.length, 1, 'a clean sign-in opens its child and answers');
});

// LN-21: a call the owner approved that has now run must be MARKED told in the same transaction that keeps the step,
// so a later turn does not find it still pending and dispatch it again. Drop the `told` mark in #begin and the
// resumed call is never told (RED).
test('an approved call that has run is marked told in the step-keeping transaction (N2)', async () => {
  let told = 0;
  let asked = 0;
  const executor = new FakeExecutor();
  // The runtime asks `resume` at the turn's start (the approved call that has run) and again before it ends (calls
  // still waiting — none here). Return the ran call only to the first ask, as the real executor does.
  executor.resume = (): Promise<Resumed[]> =>
    Promise.resolve(
      (asked += 1) === 1
        ? [
            {
              callId: 'c1',
              result: okCalled('s1', 'approved and done'),
              late: false,
              told: () => void (told += 1),
            },
          ]
        : [],
    );
  const m = makeRuntime({ executor, onTurn: () => [say('ok'), resultOk()] });
  await turn(m);
  assert.equal(told, 1, 'the resumed call was marked told once, so it will not be dispatched again');
});

// -- An owner stop aborts a turn in flight, and a stalled child is force-closed (N8, ruling 7)

/** Drives one send() in the background so the clock can be advanced while the turn is still in flight. */
async function inFlight(m: Made): Promise<{ events: RuntimeEvent[]; done: Promise<void> }> {
  await m.rt.start(fakeSpec({ tools: m.executor, toolNames: TOOLS }));
  const { ctx } = fakeRunContext({});
  const wrapped = fakeTurnInput({ ctx });
  const events: RuntimeEvent[] = [];
  const pump = (async () => {
    for await (const e of m.rt.send(wrapped.input)) events.push(e);
  })();
  await settle();
  return { events, done: pump };
}

test('a child that sends no frame for the idle window fails the turn as stalled (N8)', async () => {
  const m = makeRuntime({ onTurn: () => new Promise<SdkMessage[]>(() => undefined), idleMs: 90_000 });
  const { events, done: pump } = await inFlight(m);
  assert.equal(events.length, 0, 'nothing has come from the silent child yet');
  await m.clock.advance(90_000);
  await pump;
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_error');
  assert.equal(d.error?.details?.['reason'], 'idle');
  assert.ok((m.transport.sessions[0]?.interrupts ?? 0) >= 1, 'the stalled child was interrupted');
});

test('plan-runtime.cut_off: a program is looked at before the words of a turn that broke off are kept', async () => {
  const words = 'The lamp is green. '.repeat(50);
  for (const isOurs of [true, false]) {
    const m = makeRuntime({ onTurn: () => [say(words)], idleMs: 90_000 });
    const { events, done: pump } = await inFlight(m);
    assert.deepEqual(types(events), ['text'], 'it is long enough to be shown at once');
    const session = m.transport.sessions[0] ?? assert.fail('there is no session');
    session.cutOff = () => void (isOurs || m.transport.lastOptions?.canUseTool('WebSearch', {}));
    await m.clock.advance(90_000);
    await pump;
    assert.equal(done(events).reason, 'error');
    // Taken back, and no `answer`, by which the worker would keep it.
    assert.deepEqual(types(events), isOurs ? ['text', 'done'] : ['text', 'restart', 'done']);
  }
});

test('an owner stop interrupts at once and force-closes a child that lingers past the grace window (N8)', async () => {
  const m = makeRuntime({
    onTurn: () => new Promise<SdkMessage[]>(() => undefined),
    interruptGraceMs: 5_000,
  });
  const { events, done: pump } = await inFlight(m);
  m.rt.interrupt();
  await pump;
  assert.equal(
    done(events).reason,
    'interrupted',
    'the owner stop ends the turn without waiting for a frame',
  );
  const session = m.transport.sessions[0];
  assert.ok((session?.interrupts ?? 0) >= 1, 'the child is interrupted at once');
  assert.equal(session?.closed, false, 'but not yet closed, inside the grace window');
  await m.clock.advance(5_000);
  assert.equal(
    session?.closed,
    true,
    'a child that did not stop on its own is force-closed after the grace window',
  );
});

// LN-11: while a tool call is in flight the child is legitimately quiet — a build or a search can run for minutes —
// so the idle deadline is PAUSED for the call's duration and re-armed only when the last one returns. Drop the pause
// (no `#clearIdle` on start / no `openTools` guard in `#armIdle`) and the live timer fires mid-call, failing a healthy
// turn as stalled (RED). Here the call outlives the idle window, yet the turn still answers once the call returns.
test('LN-11: a tool call in flight pauses the idle deadline, so a long call does not stall the turn', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const executor = new FakeExecutor();
  executor.call = async (c): Promise<Called> => {
    executor.calls.push(c);
    await held;
    return okCalled('s1', 'built');
  };
  const m = makeRuntime({
    executor,
    idleMs: 90_000,
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'build', args: {} });
      return [say('All built.'), resultOk()];
    },
  });
  const { events, done: pump } = await inFlight(m);
  // The call is in flight; move well past the idle window. The paused deadline must not fire.
  await m.clock.advance(90_000 * 3);
  assert.equal(
    events.find((e) => e.type === 'done'),
    undefined,
    'the turn is still in flight: the in-flight tool paused the idle deadline',
  );
  release();
  await pump;
  const d = done(events);
  assert.equal(d.reason, 'end', 'once the long call returns the turn answers normally');
  assert.notEqual(d.error?.details?.['reason'], 'idle', 'the healthy long call was never treated as a stall');
});

// LN-18 leftover: a tool waits for the owner, the child then goes quiet and is force-closed after the grace window, so
// the stream ends with no result frame while a wait is pending. The tail used to fail the turn (no_result), which
// withdrew the approval card (RED). It must end as waiting, so the card stands and the run waits for the owner.
test('LN-18: the stream ending with a wait pending ends the turn as waiting, not failed', async () => {
  const executor = new FakeExecutor((_, stepId) => ({
    ...okCalled(stepId, 'may I send it?'),
    wait: { needs: 'approval', expiresAt: 1_900_000_000_000 },
  }));
  const m = makeRuntime({
    executor,
    interruptGraceMs: 5_000,
    // The child calls a tool that waits for the owner, then stays quiet (sends no result frame of its own).
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'send', args: {} });
      return [];
    },
  });
  const { events, done: pump } = await inFlight(m);
  await m.clock.advance(5_000); // the grace window passes; the lingering child is force-closed and the stream ends
  await pump;
  const last = events.at(-1);
  assert.equal(
    last?.type,
    'waiting',
    'the run waits for the owner rather than failing and withdrawing the card',
  );
});

// LN-13: the child ends the turn cleanly, but a call the owner was asked to approve is still open — the executor's
// end-of-turn `resume({ ending: true })` reports it still waiting. The turn must end as waiting (tool_calls), keeping
// the approval card up, not as a plain `end` that would withdraw it. Skip the end-of-turn ask and the open approval is
// dropped on a clean finish (RED).
test('LN-13: an approval still open at a clean finish keeps the turn waiting, not ended', async () => {
  let endingAsks = 0;
  const executor = new FakeExecutor(undefined, (ending) => {
    if (!ending) return [];
    endingAsks += 1;
    return [
      {
        callId: 'c1',
        late: false,
        told: () => undefined,
        result: {
          ...okCalled('s1', 'may I send it?'),
          wait: { needs: 'approval', expiresAt: 1_900_000_000_000 },
        },
      },
    ];
  });
  const m = makeRuntime({ executor, onTurn: () => [say('On it.'), resultOk()] });
  const { events } = await turn(m);
  assert.equal(endingAsks, 1, 'the executor was asked at the clean finish whether a call still waits');
  const last = events.at(-1);
  assert.equal(last?.type, 'waiting', 'a still-open approval keeps the run waiting for the owner');
  assert.equal(
    (last as { needs?: string }).needs,
    'approval',
    'the waiting terminal carries what the call needs',
  );
  assert.equal(done(events), undefined, 'the turn did not end — the approval it left open stands');
});

// -- A failed request ends with a provider error, not success

test('a failed request (is_error with success subtype) ends with a provider error', async () => {
  const m = makeRuntime({ onTurn: () => [resultOk({ is_error: true, api_error_status: 503 })] });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_capacity');
});

// The run of an error that a later try may mend waits for its model (R-707). Any other would be sent again without end.
for (const [what, frames, code, isMended] of [
  ['the line broke', [resultOk({ is_error: true })], 'provider_error', true],
  ['the turn broke off', [resultOk({ subtype: 'error_during_execution' })], 'provider_error', true],
  ['the vendor has a fault', [resultOk({ is_error: true, api_error_status: 500 })], 'provider_error', true],
  ['the vendor is full', [resultOk({ is_error: true, api_error_status: 529 })], 'provider_capacity', true],
  ['the request is wrong', [resultOk({ is_error: true, api_error_status: 400 })], 'provider_error', false],
  ['it has used all its turns', [resultOk({ subtype: 'error_max_turns' })], 'provider_error', false],
  // As the program really sends them: an error, and no status with it.
  [
    'it has used all its turns, as an error',
    [resultOk({ subtype: 'error_max_turns', is_error: true })],
    'provider_error',
    false,
  ],
  [
    'it has used all its money, as an error',
    [resultOk({ subtype: 'error_max_budget_usd', is_error: true })],
    'provider_error',
    false,
  ],
  [
    'its answer never had the form, as an error',
    [resultOk({ subtype: 'error_max_structured_output_retries', is_error: true })],
    'provider_error',
    false,
  ],
  [
    'the turn broke off, as an error',
    [resultOk({ subtype: 'error_during_execution', is_error: true })],
    'provider_error',
    true,
  ],
  [
    'the request is wrong, and only the frame before the result says so',
    [{ type: 'assistant', message: { content: [] }, error: 'invalid_request' }, resultOk({ is_error: true })],
    'provider_error',
    false,
  ],
  ['the answer is empty', [resultOk()], 'provider_error', false],
  [
    'it asks for a tool that is not ours',
    [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
      resultOk(),
    ],
    'provider_error',
    false,
  ],
] as [string, SdkMessage[], string, boolean][])
  test(`only what a later try may mend is told as that: ${what}`, async () => {
    const { error } = done((await turn(makeRuntime({ onTurn: () => frames }))).events);
    assert.deepEqual([error?.code, error?.retryable], [code, isMended]);
  });

test('a 401/403 failure is reported to the breaker so the owner gets a sign-in card (N17)', async () => {
  const lost: { p: { provider: string; profile: string }; why: string }[] = [];
  const m = makeRuntime({
    reportSignInLost: (p, why) => lost.push({ p, why }),
    onTurn: () => [resultOk({ is_error: true, api_error_status: 401 })],
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_auth');
  assert.equal(lost.length, 1, 'the lost sign-in was reported exactly once');
  assert.deepEqual(lost[0]?.p, { provider: 'anthropic', profile: 'anthropic' });
});

// The two forms in which the published types can say it. No real plan has been seen to refuse a model.
for (const [form, frames] of [
  [
    'model_not_found on the assistant frame',
    [{ type: 'assistant', message: { content: [] }, error: 'model_not_found' }, resultOk({ is_error: true })],
  ],
  ['a result with 404', [resultOk({ is_error: true, api_error_status: 404 })]],
] as [string, SdkMessage[]][])
  test(`a model that the plan does not hold is told as that, and hands the message on (${form})`, async () => {
    const refused: string[] = [];
    const m = makeRuntime({
      reportModelRefused: (profile, model) => refused.push(`${profile}/${model}`),
      reportSignInLost: () => assert.fail('the sign-in is good'),
      reportLimit: () => assert.fail('the other models of the plan answer'),
      onTurn: () => frames,
    });
    const { error } = done((await turn(m)).events);
    // The form of a limit, on which the worker asks the next model at once.
    assert.deepEqual([error?.code, error?.details], ['provider_quota', { ownText: true }]);
    assert.match(error?.message ?? '', /is not in your plan, so it is passed over for now$/);
    assert.equal(refused.length, 1);
    assert.match(refused[0] ?? '', /^anthropic\/claude-/);
  });

test('LN-7: authentication_failed on the assistant frame ends as a lost sign-in even with no HTTP status', async () => {
  const lost: { p: { provider: string; profile: string }; why: string }[] = [];
  const m = makeRuntime({
    reportSignInLost: (p, why) => lost.push({ p, why }),
    // What the real program does: a sign-in error on the assistant frame and a result with is_error and NO status.
    onTurn: () => [
      { type: 'assistant', message: { content: [] }, error: 'authentication_failed' },
      resultOk({ is_error: true }),
    ],
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_auth', 'a frame-borne auth error is a lost sign-in, status or not');
  assert.equal(lost.length, 1, 'reported exactly once, from the frame (not again from the result)');
});

// LN-7 leftover: `verification_required` was missing from the sign-in-error set, so a frame carrying it gave no card
// and no breaker trip (RED). It means the login needs re-verification, so it is a lost sign-in like the others.
test('LN-7: verification_required on the assistant frame is a lost sign-in', async () => {
  const lost: { p: { provider: string; profile: string }; why: string }[] = [];
  const m = makeRuntime({
    reportSignInLost: (p, why) => lost.push({ p, why }),
    onTurn: () => [
      { type: 'assistant', message: { content: [] }, error: 'verification_required' },
      resultOk({ is_error: true }),
    ],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_auth', 'a verification_required frame is a lost sign-in');
  assert.equal(lost.length, 1, 'the sign-in is reported lost so the owner gets a card');
});

test('an ordinary (non-auth) failure does not report a lost sign-in (N17)', async () => {
  const lost: unknown[] = [];
  const m = makeRuntime({
    reportSignInLost: (p, why) => lost.push({ p, why }),
    onTurn: () => [resultOk({ is_error: true, api_error_status: 503 })],
  });
  await turn(m);
  assert.equal(lost.length, 0, 'a capacity error is not a lost sign-in');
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

// BR8-3: the model's own output on the plan lane -- its answer text and the arguments of a tool it calls -- is stored
// through the 'store' redactor, so a secret it writes never reaches a saved step (what goes to the program is redacted
// on the way out, and tool results are cleaned where they are recorded). RED before the repair: the answer and args
// were stored as given. The marker is split across two deltas to prove the whole answer is redacted, not each delta.
test('BR8-3: the plan lane stores the answer and tool arguments with a secret removed', async () => {
  const MARK = 'ZZSECRETZZ';
  const strip = (s: string): string => s.split(MARK).join('');
  const places: RedactPlace[] = [];
  // Shaped as a MarkingRedactor (the type makeRuntime takes), but strips the marker at the 'store' place instead of
  // marking, so the test proves a secret in the model's output never reaches a stored step.
  const redactor: MarkingRedactor = {
    places,
    redact(text, place) {
      places.push(place);
      return { text: place === 'store' ? strip(text) : text, hits: [], edits: [] };
    },
    redactJson(v, place) {
      places.push(place);
      return { value: place === 'store' ? (JSON.parse(strip(JSON.stringify(v))) as Json) : v, hits: [] };
    },
    stopsInside: () => false,
    keep: () => () => undefined,
    isKept: () => false,
    withhold: () => () => undefined,
    withoutWithheld: (value) => value,
  };
  const m = makeRuntime({
    redactor,
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'read', args: { path: `p-${MARK}` } });
      return [say('the token is ZZSEC'), say('RETZZ now'), resultOk()];
    },
  });
  const { events } = await turn(m);
  assert.equal(done(events).reason, 'end');
  assert.ok(places.includes('store'), 'the store redactor was applied to the plan output');
  for (const w of m.contexts.written) {
    assert.ok(
      !JSON.stringify(w.step.output).includes(MARK),
      `no secret marker in a stored step: ${JSON.stringify(w.step.output)}`,
    );
  }
});

test('requests.of_a_talk: the plan lane stores the answer and the words of a call as the vault left the conversation', async () => {
  const { threadId } = fakeRun();
  for (const [from, stands] of [
    [threadId, '[vault: Know]'],
    ['another', 'summer'],
  ] as const) {
    const redactor = Object.assign(new PatternRedactor(), { places: [] as RedactPlace[] });
    redactor.withhold({
      threads: [from],
      swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
    });
    const m = makeRuntime({
      redactor,
      onTurn: async () => {
        // A tool names its fields as it likes: `pattern` is no field that a record of ours has.
        await toolHandler(m, 'files')({ operation: 'read', args: { path: 'a summer', pattern: 'summer' } });
        return [say('They know you as sum'), say('mer.'), resultOk()];
      },
    });
    await turn(m);
    const said = (m.contexts.last()?.output?.parts ?? []).map((p) => p.block);
    const call = said.find((b) => b.type === 'tool_call');
    assert.deepEqual(call?.args, { op: 'read', path: `a ${stands}`, pattern: stands }, from);
    const text = said.find((b) => b.type === 'text');
    assert.equal(text?.text, `They know you as ${stands}.`, from);
  }
});

test('LN-8: a finished tool call is written into the open step before the turn ends', async () => {
  const executor = new FakeExecutor((_, stepId) => okCalled(stepId, 'done'));
  const m = makeRuntime({
    executor,
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'read', args: { path: 'a' } });
      return [say('All set.'), resultOk()];
    },
  });
  await turn(m);
  const blockTypes = (s: StoredStep): string[] => (s.output?.parts ?? []).map((p) => p.block.type);
  // The interim write (LN-8): a step holding the tool call and its result but not yet the closing words. Without
  // per-call persistence the only write with a tool call would be the final close, which also holds the text.
  const interim = m.contexts.written.find(
    (w) => blockTypes(w.step).includes('tool_call') && !blockTypes(w.step).includes('text'),
  );
  assert.ok(interim, 'the finished call was written into the open step before the turn closed');
  // And the final step holds the call and the words together.
  const last = m.contexts.last();
  assert.ok(last !== null && blockTypes(last).includes('tool_call') && blockTypes(last).includes('text'));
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

// LN-21: the real `maySee` — not the one a tool-server test injects — decides a result by its own labels. A result
// that a contributing space forbids this provider must be withheld. Break maySee to always allow and the secret
// reaches the provider and the turn ends normally (RED).
test('a result a contributing space forbids this provider is withheld by the real maySee (N6)', async () => {
  const VAULT: Labels = { spaces: ['vault'], private: false, untrusted: false, privateSources: [] };
  const executor = new FakeExecutor((_, stepId) => okCalled(stepId, 'top secret', VAULT));
  const m = makeRuntime({
    executor,
    // The turn admits (the thread's own space is `home`); the result's own labels put it in `vault`, which the
    // policy forbids this provider — so the real maySee, built on this same filter, must withhold it.
    admit: fakeAdmit({ allowed: (chain, policy) => (policy.spaces.includes('vault') ? [] : chain) }),
    onTurn: async () => {
      const r = await toolHandler(m, 'files')({ operation: 'read', args: {} });
      assert.equal(r.isError, true);
      assert.ok(
        !r.content[0]?.text.includes('top secret'),
        'the forbidden-space result never reached the provider',
      );
      return [resultOk()];
    },
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.error?.code, 'provider_not_allowed');
  assert.match(
    String(d.error?.message),
    /space/,
    'the withhold is named as a space forbid, not a training one',
  );
});

// LN-21: the new words of a turn carry their own labels; a message that widens the context to a space this provider
// may not see must be refused by the second admission check, after the input is folded in, before any prompt leaves.
// Drop that re-check and the prompt reaches the child (RED).
test('a new message whose space forbids this provider is refused before any prompt leaves (N6)', async () => {
  const VAULT: Labels = { spaces: ['vault'], private: false, untrusted: false, privateSources: [] };
  const m = makeRuntime({
    admit: fakeAdmit({ allowed: (chain, policy) => (policy.spaces.includes('vault') ? [] : chain) }),
    onTurn: () => [say('leaked'), resultOk()],
  });
  const input = [userEntry(part('owner', { type: 'text', text: 'from the vault' }, VAULT))];
  const { events } = await turn(m, { input });
  assert.equal(done(events).error?.code, 'provider_not_allowed');
  assert.equal(m.transport.sessions[0]?.pushed.length ?? 0, 0, 'no prompt reached the child');
});

// LN-10/LN-16: the child's work folder is made when a session opens and removed when the runtime stops — the normal
// end of a run is `stop()` (the worker's `finally`), so leaving the cleanup only on a mid-run close leaks scratch on
// disk after every finished turn. Skip the stop-cleanup and the folder lingers (RED).
test('the child work folder is made on open and removed when the runtime stops (LN-10/LN-16)', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  const workDir = join(TMP_BASE, 'work', 'th-1');
  await turn(m);
  assert.ok(existsSync(workDir), 'the work folder was made for the child');
  await m.rt.stop();
  assert.ok(!existsSync(workDir), 'the work folder is gone once the runtime stops');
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

// -- The rules §5 found green when broken, each now with a test that bites

test('§5.3: the system prompt is passed through the provider-outbound filter before it reaches the child', async () => {
  // The marking redactor records that the prompt went through the provider boundary; the whole-daemon N6 test proves
  // the real PatternRedactor removes a key-shaped secret there, so a secret in the bot's instructions never leaves.
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  const prefix = fakePrefix(TOOLS, {
    system: [{ text: 'You are Xinu.' }, { text: '' }, { text: '' }, { text: '' }],
  });
  await turn(m, {}, fakeSpec({ tools: m.executor, toolNames: TOOLS, prefix }));
  const prompt = m.transport.lastOptions?.systemPrompt ?? '';
  assert.match(
    prompt,
    /^\[provider\]/,
    'the system prompt is redacted at the provider boundary, as native does',
  );
  assert.ok(m.redactor.places.includes('provider'));
});

test('requests.of_a_talk: the system prompt and the tools go to the program as the vault left the conversation', async () => {
  const redactor = Object.assign(new PatternRedactor(), { places: [] as RedactPlace[] });
  redactor.withhold({
    threads: [fakeRun().threadId],
    swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
  });
  const m = makeRuntime({ redactor, onTurn: () => [say('ok'), resultOk()] });
  const prefix = fakePrefix(TOOLS, {
    system: [{ text: 'They know me as summer.' }, { text: '' }, { text: '' }, { text: '' }],
    tools: TOOLS.map((name) => ({ name, description: 'Ask for summer.', parameters: { type: 'object' } })),
  });
  await turn(m, {}, fakeSpec({ tools: m.executor, toolNames: TOOLS, prefix }));
  const { systemPrompt, mcpServers } = m.transport.lastOptions ?? {};
  assert.match(systemPrompt ?? '', /They know me as \[vault: Know\]\./);
  const tools = JSON.stringify(mcpServers);
  assert.ok(tools.includes('Ask for [vault: Know].') && !tools.includes('summer'), tools);
});

test('§5.6: a later frame that changes the tool list breaks the session', async () => {
  const m = makeRuntime({
    onTurn: () => [
      {
        type: 'system',
        subtype: 'init',
        apiKeySource: 'none',
        model: 'claude-sonnet-5-6',
        tools: ['mcp__xinu__files'],
        mcp_servers: [{ name: 'xinu', status: 'connected' }],
      },
      resultOk(),
    ],
  });
  const { events } = await turn(m);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.match(
    d.error?.message ?? '',
    /lockdown/,
    'a mid-session tool-list change is treated as a broken lockdown',
  );
});

test('LN-33: a session that never becomes ready holds the sign-in briefly and hands on to the next model', async () => {
  // No init frame ever arrives (init: null) and the child emits nothing at all. A hung start must NOT end `unsupported`
  // and be retried on the same silent child every start; it ends as a held plan limit, so the next model answers (LN-33).
  const limits: { resetsAt: number | undefined }[] = [];
  const m = makeRuntime({
    onTurn: () => new Promise<SdkMessage[]>(() => undefined),
    init: null,
    startupMs: 10_000,
    reportLimit: (_, resetsAt) => limits.push({ resetsAt }),
  });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await m.clock.advance(10_000);
  const events = (await ran) as RuntimeEvent[];
  await started.catch(() => undefined);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_quota', 'a hung start is a held limit, not an unsupported build');
  assert.equal(
    d.error?.details?.['ownText'],
    true,
    'the plan-specific sentence is shown, not the native one',
  );
  assert.equal(limits.length, 1, 'the sign-in is held at the breaker');
  assert.equal(
    limits[0]?.resetsAt,
    undefined,
    'a plain hung start reports no fixed reset, so the breaker hold backs off on a repeat instead of staying a fixed minute that costs 60 silent seconds again and again (fifth look, point 7)',
  );
});

test('LN-24/33: an initializationResult that never settles holds the sign-in and hands on, closing the child', async () => {
  // The login neither answers nor errors: initializationResult() hangs. The start-up deadline ends it as a held plan
  // limit (LN-33), the child is closed, and the owner message is left for the next model to pick up.
  const limits: { resetsAt: number | undefined }[] = [];
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    initHangs: true,
    startupMs: 10_000,
    reportLimit: (_, resetsAt) => limits.push({ resetsAt }),
  });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await m.clock.advance(10_000);
  const events = (await ran) as RuntimeEvent[];
  await started.catch(() => undefined);
  const d = done(events);
  assert.equal(d.reason, 'error');
  assert.equal(d.error?.code, 'provider_quota');
  assert.equal(d.error?.details?.['ownText'], true);
  assert.equal(limits.length, 1, 'the sign-in is held so the next model answers');
  assert.equal(m.transport.sessions[0]?.closed, true, 'the hanging child was closed');
  assert.ok(!w.taken(), 'the owner message is not consumed, so it resurfaces next turn');
});

test('LN-24: an owner stop during initializationResult ends the turn at once', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()], initHangs: true, startupMs: 60_000 });
  const spec = fakeSpec({ tools: m.executor, toolNames: TOOLS });
  const started = m.rt.start(spec);
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const events: RuntimeEvent[] = [];
  const pump = (async () => {
    for await (const e of m.rt.send(w.input)) events.push(e);
  })();
  await settle();
  m.rt.interrupt();
  await pump;
  await started.catch(() => undefined);
  assert.equal(done(events).reason, 'interrupted', 'the stop unblocks the init wait without the deadline');
  assert.equal(m.transport.sessions[0]?.closed, true, 'the child was closed on the stop');
});

test('LN-42: sign-out joins a timed-out Claude close and retries only after failure', async (t) => {
  const s = tempStore(t);
  const account = 'acc_00000000000000000000000001';
  s.store.tx((x) => {
    x.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'A plan', 'ok', 0, 1, 1, 1, '{}', 0)`,
    ).run([account]);
  });
  let told = 0;
  const logins = new PlanLogins({
    runtime: 'claude',
    root: join(s.dir.root, 'logins'),
    store: () => s.store,
    clock: s.clock,
    log: () => s.log,
    letGo: () => undefined,
    tell: () => Promise.resolve(void (told += 1)),
  });
  mkdirSync(logins.folder(account), { recursive: true });
  const m = makeRuntime({
    onTurn: () => [resultOk()],
    begins: (_, end) => logins.begins(account, end),
  });
  await turn(m);
  const session = m.transport.sessions[0];
  assert.ok(session);
  const close = session.close.bind(session);
  const held = Promise.withResolvers<void>();
  let attempts = 0;
  session.close = () => (++attempts === 1 ? held.promise : close());

  const timeout = assert.rejects(logins.signOut(account), { code: 'timeout' });
  await settle();
  await s.clock.advance(15_000);
  await timeout;
  const retry = assert.rejects(logins.signOut(account), /close failed/);
  const stop = assert.rejects(m.rt.stop(), /close failed/);
  await settle();
  assert.equal(attempts, 1);
  held.reject(new Error('close failed'));
  await Promise.all([retry, stop]);
  assert.equal(told, 0);
  assert.ok(logins.isLeaving(account));
  assert.ok(existsSync(logins.folder(account)));

  await logins.signOut(account);
  assert.equal(attempts, 2);
  assert.equal(told, 1);
  assert.ok(session.closed);
  assert.ok(!logins.isLeaving(account));
  assert.ok(!existsSync(logins.folder(account)));
  await m.rt.stop();
});

/** A turn whose sign-in the owner takes away while the child is where `at` keeps it. */
async function takenAway(at: Partial<Parameters<typeof makeRuntime>[0]>): Promise<{
  events: RuntimeEvent[];
  taken: boolean;
  m: Made;
  reports: string[];
}> {
  const reports: string[] = [];
  let end = (): Promise<void> => assert.fail('nobody said that the sign-in is in use');
  let isOver = false;
  const m = makeRuntime({
    onTurn: () => new Promise(() => undefined),
    begins: (_, e) => {
      end = e;
      return () => (isOver = true);
    },
    reportLimit: () => reports.push('limit'),
    reportSignInLost: () => reports.push('sign_in'),
    reportBillingLapsed: () => reports.push('billing'),
    ...at,
  });
  await m.rt.start(fakeSpec({ tools: m.executor, toolNames: TOOLS }));
  const { ctx } = fakeRunContext({});
  const w = fakeTurnInput({ ctx });
  const ran = drain(m.rt.send(w.input));
  await settle();
  await end();
  assert.equal(m.transport.sessions.at(-1)?.closed ?? true, true, 'it comes back when the child is gone');
  const events = (await ran) as RuntimeEvent[];
  assert.equal(isOver, false);
  await m.rt.stop();
  assert.equal(isOver, true, 'and says that it is over');
  return { events, taken: w.taken(), m, reports };
}

test('LN-42: a sign-in that is taken away ends its turn wherever that is, and the next model goes on', async () => {
  const limited: SdkMessage = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } };
  const places = {
    'while it opens': { initHangs: true },
    'before it is ready': { init: null },
    'in the middle of an answer': { onTurn: () => [say('Half of')] },
    // The hold of that limit would stand against a sign-in that is gone.
    'after a limit that waits for its result': { onTurn: () => [limited] },
  };
  for (const [place, at] of Object.entries(places)) {
    const { events, taken, reports } = await takenAway(at);
    const d = done(events);
    assert.deepEqual([d.reason, d.error?.code], ['error', 'provider_auth'], place);
    assert.equal(d.error?.details?.['reason'], 'plan_signed_out');
    assert.equal(d.error?.details?.['ownText'], true, 'only this form hands the message on');
    assert.deepEqual(reports, [], `${place}: nothing is held against a sign-in that is gone`);
    assert.equal(taken, place !== 'while it opens', place);
  }
});

test('LN-42: a sign-in on its way out opens no child, and the message is left for the next model', async () => {
  const m = makeRuntime({
    onTurn: () => [say('ok'), resultOk()],
    begins: () => {
      throw signedOut();
    },
    // What was signed of its bill went with it. As a refusal the message would end here.
    admit: { ...fakeAdmit(), billing: () => ({ planOnly: false, overageEnabled: false }) },
  });
  const { events, taken } = await turn(m);
  assert.equal(done(events).error?.code, 'provider_auth');
  assert.match(done(events).error?.message ?? '', /signed out/);
  assert.deepEqual([m.transport.sessions.length, taken], [0, false]);
});

test('§5.8: words steered in while a turn is under way are carried to the child, not dropped', async () => {
  const m = makeRuntime({ onTurn: () => [say('ok'), resultOk()] });
  m.rt.steer([textPart('owner', 'also check the weather', HOME)]);
  await turn(m, { input: [userEntry(part('owner', { type: 'text', text: 'hello' }, HOME))] });
  const sent = pushedText(m);
  assert.match(sent, /hello/);
  assert.match(sent, /also check the weather/, 'the steered words are in the message to the child');
});

test('§5.10: an old session is not kept after a model change — the identity differs', () => {
  const base: SessionState = {
    threadId: 't',
    lastStepTold: null,
    prefixDigest: 'p',
    model: 'claude-sonnet-5-6',
    profile: 'anthropic',
    tools: ['mcp__xinu__files'],
  };
  assert.equal(sameSession(base, { ...base }), true, 'the same identity is reused');
  assert.equal(sameSession({ ...base, effort: 'low' }, { ...base, effort: 'max' }), false);
  assert.equal(sameSession({ ...base, effort: 'high' }, base), false);
  assert.equal(
    sameSession(base, { ...base, model: 'claude-opus-5-6' }),
    false,
    'a model change makes a new session, so no stale cache is kept',
  );
});

// LN-44: a reached limit is reported to the breaker exactly once per turn. A turn can build its terminal twice -- the
// result frame ends it, then the child exits and `#readLoop` ends it again -- and a second report with no stated reset
// would double the breaker's hold at once (1 to 2 minutes). RED before the guard: reportLimit fires twice.
test('LN-44: a reached limit with no reset is reported to the breaker once per turn, not twice', async () => {
  const limits: { resetsAt: number | undefined }[] = [];
  const m = makeRuntime({
    endsAfterTurn: true, // the child exits after the turn's frames, so `#readLoop` ends the turn a second time
    reportLimit: (_, r) => limits.push({ resetsAt: r }),
    onTurn: () => [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }, resultOk()],
  });
  await turn(m);
  assert.equal(limits.length, 1, 'the limit is reported exactly once, not again when the child then exits');
});

// Fifth look, point 7: a plain start failure before `init` reports NO fixed reset time to the breaker, so the breaker's
// own hold backs off on a start that keeps hanging (1 min, 2, up to 15) instead of a fixed minute that never grows and
// costs 60 silent seconds again and again. RED before: it reported a stated time (now + 60s), which the breaker never
// doubles.
test('fifth look, point 7: a start that fails before init reports no fixed reset, so the hold can back off', async () => {
  const limits: { resetsAt: number | undefined }[] = [];
  const m = makeRuntime({
    init: null,
    endsAfterTurn: true,
    reportLimit: (_, r) => limits.push({ resetsAt: r }),
    onTurn: () => [],
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota', 'a bare start failure still falls to the next model');
  assert.equal(limits.length, 1, 'the sign-in is held');
  assert.equal(
    limits[0]?.resetsAt,
    undefined,
    'no fixed reset is reported, so the breaker backs off on a repeat',
  );
});

// LN-35: an approved send that already ran this turn, before a limit ended the turn, is finished work; the owner is told
// so rather than reading only "the plan limit is reached" and asking for it a second time. RED before: the note is absent.
test('LN-35: an approved action that ran this turn is named when a limit then ends the turn', async () => {
  const m = makeRuntime({
    onTurn: async () => {
      await toolHandler(m, 'files')({ operation: 'send', args: {} });
      return [
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_100_000 } },
        resultOk(),
      ];
    },
  });
  const d = done((await turn(m)).events);
  assert.equal(d.error?.code, 'provider_quota');
  assert.match(d.error?.message ?? '', /What you approved was done\./, 'the approved send is named as done');
});

// LN-35, the other way: with no approved action this turn, the limit line is unchanged (no stray note).
test('LN-35: with nothing approved this turn the limit line carries no "approved" note', async () => {
  const m = makeRuntime({
    onTurn: () => [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_100_000 } },
      resultOk(),
    ],
  });
  const d = done((await turn(m)).events);
  assert.doesNotMatch(d.error?.message ?? '', /What you approved/, 'nothing ran, so nothing is claimed done');
});

// Fifth look, point 9: a reached limit arming the 5-second wait must not cut off a tool in flight, as the idle deadline
// does not (LN-11). The wait is held while a tool runs and re-armed when the last one returns, so the turn still ends as
// the limit. RED before: the wait fires at 5s and ends the turn while the tool is still running.
test('fifth look, point 9: a reached limit while a tool runs waits for the tool, then ends as the limit', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const executor = new FakeExecutor();
  executor.call = async (c): Promise<Called> => {
    executor.calls.push(c);
    await held;
    return okCalled('s1', 'sent');
  };
  const m = makeRuntime({
    executor,
    onTurn: async () => {
      void toolHandler(m, 'files')({ operation: 'send', args: {} });
      await settle(); // the tool is dispatched and in flight (#openTools > 0) before the limit frame is read
      return [
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_100_000 } },
      ];
    },
  });
  const { events, done: pump } = await inFlight(m);
  await m.clock.advance(5_000); // past the 5-second limit-wait, but the tool is still running
  assert.equal(
    events.find((e) => e.type === 'done'),
    undefined,
    'the limit-wait did not cut off the running tool',
  );
  release();
  await m.clock.advance(5_000); // the wait, re-armed when the tool returned, now fires
  await pump;
  const d = done(events);
  assert.equal(d.error?.code, 'provider_quota', 'once the tool returns the turn ends as the limit');
});

// LN-45: a frame before `init` that reports paid overage is not dropped: it lapses the signed plan-only billing, so the
// plan is paused and the next turn uses the owner's next model, as the post-init overage path does. RED before: the
// pre-init frame was ignored and nothing lapsed.
test('LN-45: paid overage reported before init lapses the plan billing', async () => {
  const lapses: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportBillingLapsed: (p) => lapses.push(p),
    preInit: [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true } }],
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(
    d.error?.code,
    'provider_not_allowed',
    'the turn ends rather than spending real dollars at the start',
  );
  assert.deepEqual(
    lapses,
    [{ provider: 'anthropic', profile: 'anthropic' }],
    'the plan billing is lapsed once',
  );
});

// LN-45: a bought-credits requirement before `init` is paid use too: it pauses the plan (lapses billing), not merely a
// brief hold, so it is not retried until the owner answers the plan question anew. RED before: it held but did not lapse.
test('LN-45: credits_required before init pauses the plan, not just a brief hold', async () => {
  const lapses: { provider: string; profile: string }[] = [];
  const m = makeRuntime({
    reportBillingLapsed: (p) => lapses.push(p),
    preInit: [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', errorCode: 'credits_required' } },
    ],
    onTurn: () => [resultOk()],
  });
  const d = done((await turn(m)).events);
  assert.equal(
    d.error?.code,
    'provider_quota',
    'the owner reads a plan limit, told as needing bought credits',
  );
  assert.match(d.error?.message ?? '', /bought credits/, 'worded as a credits requirement');
  assert.deepEqual(
    lapses,
    [{ provider: 'anthropic', profile: 'anthropic' }],
    'the plan is paused, not retried',
  );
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
