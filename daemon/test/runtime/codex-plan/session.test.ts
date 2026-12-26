import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import type { Room } from '../../../src/runtime/codex-plan/limits.ts';
import { openSession } from '../../../src/runtime/codex-plan/session.ts';
import type {
  SdkMessage,
  SdkTool,
  SdkUserMessage,
  SubscriptionSession,
} from '../../../src/runtime/claude-plan/transport.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { FakeCodex, type FakeCodexOptions, type Play, VERSION, limitsAt } from '../../support/fake-codex.ts';

const SECRET = 'the words of the owner';
/** How a turn ends that has met the limit of the plan, however that showed. */
const LIMIT = ['system', 'rate_limit_event', 'assistant', 'result'];

interface Lab {
  codex: FakeCodex;
  session: SubscriptionSession;
  clock: FakeClock;
  /** The calls that reached a tool of ours. */
  ran: { name: string; args: JsonObject }[];
  /** The names that the gate was asked for. */
  asked: string[];
  rooms: Room[];
  /** Reads on until a result or the end. */
  turn(): Promise<SdkMessage[]>;
}

function lab(o: FakeCodexOptions = {}, more: { maxTurns?: number; denies?: string } = {}): Lab {
  const codex = new FakeCodex({ models: [{ id: 'gpt-test', window: 200_000 }], ...o });
  const clock = new FakeClock();
  const log = createLogger({ write: () => undefined, clock, redactor: new PatternRedactor() });
  const ran: Lab['ran'] = [];
  const asked: string[] = [];
  const rooms: Room[] = [];
  const tool = (name: string): SdkTool => ({
    ...{ name, description: `The ${name}.`, inputSchema: { type: 'object' } },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: (args) => {
      ran.push({ name, args });
      return Promise.resolve({ content: [{ type: 'text', text: `${name} says yes` }] });
    },
  });
  const session = openSession(
    { start: codex.start, clock, log, version: VERSION },
    {
      ...{ account: 'acc_1', model: 'gpt-test', systemPrompt: 'You are Xinu.', maxTurns: more.maxTurns ?? 5 },
      tools: [tool('desk'), tool('lamp')],
      canUseTool: (name) => {
        asked.push(name);
        return Promise.resolve(
          name === more.denies
            ? { behavior: 'deny', message: 'not now' }
            : { behavior: 'allow', updatedInput: {} },
        );
      },
      onRoom: (r) => rooms.push(r),
    },
  );
  const frames = session.messages()[Symbol.asyncIterator]();
  return {
    ...{ codex, session, clock, ran, asked, rooms },
    async turn() {
      const all: SdkMessage[] = [];
      for (;;) {
        const step = await frames.next();
        if (step.done === true) return all;
        all.push(step.value);
        if (step.value.type === 'result') return all;
      }
    },
  };
}
const words = (text: string): SdkUserMessage => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'text', text }] },
});
const saidIn = (all: SdkMessage[]): string =>
  all.flatMap((m) => (m.type === 'stream_event' ? [m.event.delta?.text ?? ''] : [])).join('');
const kinds = (all: SdkMessage[]): string[] =>
  all.filter((m) => !(m.type === 'system' && m.subtype === 'status')).map((m) => m.type);

test('codex.session: a talk with a tool, in the frames that the plan’s runtime reads', async () => {
  const play: Play = async (t) => {
    t.say('Let me look.', 'one');
    t.used(100, 10, 40);
    const r = await t.call('desk', { op: 'read' });
    t.say(JSON.stringify(r['contentItems']), 'two');
    t.used(150, 20, 100);
  };
  const x = lab({ plays: [play] });
  x.session.push(words(SECRET));
  assert.deepEqual((await x.session.initializationResult()).account, {
    ...{ email: 'owner@example.test', organization: 'Personal' },
  });
  const all = await x.turn();
  const init = all[0];
  assert.ok(init?.type === 'system' && init.subtype === 'init');
  assert.deepEqual(init.tools, ['mcp__xinu__desk', 'mcp__xinu__lamp']);
  assert.equal(init.apiKeySource, 'none');
  assert.equal(init.claude_code_version, VERSION);
  assert.equal(saidIn(all), 'Let me look.\n\n[{"type":"inputText","text":"desk says yes"}]');
  assert.deepEqual(x.ran, [{ name: 'desk', args: { op: 'read' } }]);
  assert.deepEqual(x.asked, ['mcp__xinu__desk'], 'the look at the tools runs none of them');
  const last = all.at(-1);
  assert.ok(last?.type === 'result');
  assert.equal(last.is_error, undefined);
  assert.deepEqual(last.usage, {
    ...{ input_tokens: 110, output_tokens: 30 },
    ...{ cache_read_input_tokens: 140, cache_creation_input_tokens: 0 },
  });
  await x.session.close();
  assert.ok(x.codex.starts.every((s) => s.isOver));
});

test('codex.session: the use of a second turn is its own', async () => {
  const x = lab({ plays: [(t) => (t.used(100, 10), t.say('One.')), (t) => (t.used(7, 3), t.say('Two.'))] });
  x.session.push(words('a'));
  await x.turn();
  x.session.push(words('b'));
  const last = (await x.turn()).at(-1);
  assert.ok(last?.type === 'result');
  assert.deepEqual([last.usage?.input_tokens, last.usage?.output_tokens], [7, 3]);
  await x.session.close();
});

test('codex.order: before the first frame is taken, nothing of the owner has gone out', async () => {
  const x = lab();
  x.session.push(words(SECRET));
  await x.session.initializationResult();
  const frames = x.session.messages()[Symbol.asyncIterator]();
  const first = await frames.next();
  assert.ok(first.done !== true && first.value.type === 'system');
  await x.clock.advance(1000);
  assert.ok(!JSON.stringify(x.codex.told).includes(SECRET), 'the words wait for the check of the runtime');
  await frames.next();
  assert.ok(x.codex.heard.includes(SECRET));
  await x.session.close();
});

const extra = { type: 'function', name: 'exec_command', description: '', parameters: {} };
/** Every way to lie about the tools. In each the owner's words must not have left. */
const LIES: Record<string, [FakeCodexOptions, RegExp]> = {
  'says yes and still offers one': [{ offers: (tools) => [...tools, extra] }, /tool list other/],
  'offers one of the vendor': [{ offers: (tools) => [...tools, { type: 'web_search' }] }, /tool list other/],
  'adds one later': [
    { offers: (tools, round) => (round === 1 ? tools : [...tools, extra]) },
    /tool list other/,
  ],
  'leaves one of ours out': [{ offers: (tools) => tools.slice(1) }, /tool list other/],
  'offers one of ours twice': [{ offers: (tools) => [...tools, ...tools.slice(1)] }, /tool list other/],
  'offers one as an entry of the talk': [
    { models: [{ id: 'gpt-test', asEntry: true }], offers: (tools) => [...tools, extra] },
    /tool list other/,
  ],
  'offers a second group beside ours': [
    {
      models: [{ id: 'gpt-test', asEntry: true }],
      offers: (tools) => [...tools, { type: 'namespace', name: 'collaboration', tools: [extra] }],
    },
    /tool list other/,
  ],
  'does not confirm': [{ says: (a) => ({ ...a, isolatedDynamicTools: false }) }, /did not confirm/],
  'does not know the switch': [
    { says: (a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'isolatedDynamicTools')) },
    /did not confirm/,
  ],
  'confirms the test alone': [
    { says: (a, p) => (p['modelProvider'] === 'openai' ? { ...a, isolatedDynamicTools: false } : a) },
    /did not confirm/,
  ],
  'read a file of instructions': [
    { says: (a) => ({ ...a, instructionSources: ['/x/AGENTS.md'] }) },
    /from a file/,
  ],
  'chose another model': [{ says: (a) => ({ ...a, model: 'gpt-other' }) }, /chose gpt-other/],
  'sends its sign-in along': [{ headers: { authorization: 'Bearer x' } }, /sent its sign-in/],
  'runs a command by itself': [
    {
      aside: (tell, threadId) =>
        tell('item/started', { threadId, item: { type: 'commandExecution', id: 'c', command: 'ls' } }),
    },
    /could not be checked: it did something of its own \(commandExecution\)/,
  ],
  'is another version': [{ version: '0.181.0' }, /not the pinned/],
};
for (const [what, [lie, why]] of Object.entries(LIES))
  test(`codex.liar: a program that ${what} never gets the owner's words`, async () => {
    const x = lab(lie);
    x.session.push(words(SECRET));
    await assert.rejects(x.turn(), why);
    await x.session.close();
    assert.ok(!JSON.stringify(x.codex.told).includes(SECRET));
    assert.deepEqual(x.ran, []);
    assert.ok(x.codex.starts.every((s) => s.isOver));
  });

/** What it could do later, in the middle of a talk that began well. Each ends the session at once and runs nothing. */
const BREACHES: Record<string, Play> = {
  'calls a tool that was never offered': async (t) => void (await t.call('exec_command', { cmd: 'ls' })),
  'calls one of ours under another roof': async (t) => void (await t.call('desk', {}, { namespace: 'own' })),
  'calls for a turn that is not': async (t) => void (await t.call('desk', {}, { turnId: 'turn-0' })),
  'runs a command': (t) =>
    t.tell('item/started', { item: { type: 'commandExecution', id: 'c', command: 'ls' } }),
  'changes a file': (t) => t.tell('item/completed', { item: { type: 'fileChange', id: 'f', changes: [] } }),
  'searches the web': (t) => t.tell('item/started', { item: { type: 'webSearch', id: 'w', query: 'x' } }),
  'uses a connector': (t) => t.tell('item/started', { item: { type: 'mcpToolCall', id: 'm', server: 's' } }),
  'does what nobody knows yet': (t) => t.tell('item/started', { item: { type: 'somethingNew', id: 'n' } }),
  'asks for leave to run a command': async (t) =>
    void (await t.ask('item/commandExecution/requestApproval', { command: 'ls' })),
  'asks for a sign-in': async (t) => void (await t.ask('account/chatgptAuthTokens/refresh', {})),
};
for (const [what, play] of Object.entries(BREACHES))
  test(`codex.breach: one that ${what} is ended at once`, async () => {
    const x = lab({ plays: [play] });
    x.session.push(words('Hello'));
    const all = await x.turn();
    const breach = all.at(-1);
    assert.ok(breach?.type === 'assistant', JSON.stringify(kinds(all)));
    assert.match(JSON.stringify(breach.message), /"name":"codex /);
    assert.deepEqual(x.ran, [], 'nothing of it ran');
    assert.equal(x.asked.length, 1);
    assert.ok(
      !x.asked[0]?.startsWith('mcp__xinu__'),
      'the gate of the runtime hears a name that is none of ours',
    );
    assert.deepEqual(await x.turn(), [], 'nothing more comes');
    await x.session.close();
    assert.ok(x.codex.starts.every((s) => s.isOver));
  });

test('codex.breach: one call that comes twice runs once', async () => {
  const x = lab({
    plays: [
      async (t) => {
        await t.call('desk', {}, { callId: 'same' });
        await t.call('desk', {}, { callId: 'same' });
      },
    ],
  });
  x.session.push(words('Hello'));
  assert.equal((await x.turn()).at(-1)?.type, 'assistant');
  assert.equal(x.ran.length, 1);
  await x.session.close();
});

test('codex.gate: what the gate denies does not run, and the model hears why', async () => {
  let heard: Json = null;
  const x = lab(
    { plays: [async (t) => void (heard = await t.call('desk', {}))] },
    { denies: 'mcp__xinu__desk' },
  );
  x.session.push(words('Hello'));
  await x.turn();
  assert.deepEqual(x.ran, []);
  assert.deepEqual(heard, { contentItems: [{ type: 'inputText', text: 'not now' }], success: false });
  await x.session.close();
});

test('codex.limit: a plan that is used up is told before anything is asked of it', async () => {
  const x = lab({ limits: limitsAt(100) });
  x.session.push(words(SECRET));
  const all = await x.turn();
  assert.deepEqual(kinds(all), ['rate_limit_event']);
  const [m] = all;
  assert.ok(m?.type === 'rate_limit_event' && m.rate_limit_info.status === 'rejected');
  assert.ok((m.rate_limit_info.resetsAt ?? 0) > x.clock.now(), 'with the time at which it goes on');
  assert.ok(!x.codex.told.some((c) => c.method === 'thread/start'));
  await x.session.close();
});

test('codex.limit: bought credits are never touched, also when the plan runs out in the middle', async () => {
  let answered = false;
  const x = lab({
    plays: [
      async (t) => {
        t.used(10, 1);
        t.tell(
          'account/rateLimits/updated',
          limitsAt(100, { credits: { hasCredits: true, unlimited: false } }),
        );
        void t.call('desk', {}).then(() => (answered = true));
        await t.stopped;
        t.end('interrupted');
      },
    ],
  });
  x.session.push(words('Hello'));
  const all = await x.turn();
  assert.deepEqual(kinds(all), LIMIT);
  assert.deepEqual([x.ran, answered], [[], false], 'its call has no answer, so the model is not asked again');
  assert.ok(x.codex.told.some((c) => c.method === 'turn/interrupt'));
  assert.equal(x.rooms.at(-1)?.isSpent, true);
  await x.session.close();
});

test('codex.limit: the refusal of the vendor is a limit too, and a lost sign-in is a lost sign-in', async () => {
  const x = lab({
    plays: [(t) => t.end('failed', 'usageLimitExceeded'), (t) => t.end('failed', 'unauthorized')],
  });
  x.session.push(words('a'));
  assert.deepEqual(kinds(await x.turn()), ['system', 'rate_limit_event', 'assistant', 'result']);
  x.session.push(words('b'));
  const [failed, end] = (await x.turn()).filter((m) => m.type !== 'system');
  assert.ok(failed?.type === 'assistant' && failed.error === 'authentication_failed');
  assert.ok(end?.type === 'result' && end.api_error_status === 401);
  await x.session.close();
});

/** What the program tells of a failure ahead of the end of the turn, or while it tries again by itself. */
const failing = (info: Json, willRetry: boolean): JsonObject => ({
  error: { message: 'it failed', codexErrorInfo: info },
  willRetry,
});
const never = (): Promise<void> => new Promise(() => undefined);

test('codex.limit: a limit ends the turn at its first sign, and what comes late is not of the next turn', async () => {
  const x = lab({
    plays: [
      async (t) => {
        t.tell('error', failing('usageLimitExceeded', false));
        await t.stopped;
        t.end('failed', 'usageLimitExceeded');
      },
      (t) => t.say('Here again.'),
    ],
  });
  x.session.push(words('a'));
  assert.deepEqual(kinds(await x.turn()), LIMIT);
  x.session.push(words('b'));
  const next = await x.turn();
  assert.deepEqual(kinds(next), ['stream_event', 'result']);
  assert.equal(saidIn(next), 'Here again.');
  await x.session.close();
});

test('codex.limit: "too many", and then the program goes or says nothing more, is a limit all the same', async () => {
  const gone = lab({
    plays: [
      (t) => {
        t.tell('error', failing('rateLimitExceeded', true));
        t.die();
      },
    ],
  });
  gone.session.push(words('a'));
  assert.deepEqual(kinds(await gone.turn()), LIMIT);
  await gone.session.close();

  const silent = lab({
    plays: [
      (t) => {
        t.tell('error', failing('rateLimitExceeded', true));
        return never();
      },
    ],
  });
  silent.session.push(words('a'));
  const all = silent.turn();
  for (let n = 0; n < 200 && silent.codex.heard === '[]'; n++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 50));
  await silent.clock.advance(61_000);
  assert.deepEqual(kinds(await all), LIMIT);
  await silent.session.close();
});

test('codex.limit: a program that dies when the plan is used up has met the limit', async () => {
  const x = lab({
    plays: [
      (t) => {
        t.tell('account/rateLimits/updated', limitsAt(100));
        t.die();
      },
    ],
  });
  x.session.push(words('a'));
  assert.deepEqual(kinds(await x.turn()), LIMIT);
  await x.session.close();
});

test('codex.limit: "too many" that passes by itself holds nothing back', async () => {
  const x = lab({
    plays: [
      (t) => {
        t.tell('error', failing('rateLimitExceeded', true));
        t.say('It went on.');
      },
    ],
  });
  x.session.push(words('a'));
  const all = await x.turn();
  assert.deepEqual(kinds(all), ['system', 'stream_event', 'result']);
  await x.session.close();
});

test('codex.signed_out: nobody is signed in, and the owner’s words stay here', async () => {
  const x = lab({ account: null });
  x.session.push(words(SECRET));
  assert.equal((await x.session.initializationResult()).account, null);
  const all = await x.turn();
  assert.ok(all.some((m) => m.type === 'assistant' && m.error === 'authentication_failed'));
  assert.ok(!JSON.stringify(x.codex.told).includes(SECRET));
  await x.session.close();
});

test('codex.key: a sign-in that is no plan would be billed, so it is refused', async () => {
  const x = lab({ account: { type: 'apiKey' } });
  x.session.push(words(SECRET));
  await assert.rejects(x.turn(), /not with a ChatGPT plan/);
  assert.ok(!JSON.stringify(x.codex.told).includes(SECRET));
  await x.session.close();
});

test('codex.turns: a talk that would go on without end is ended at a call', async () => {
  const x = lab(
    {
      plays: [
        async (t) => {
          for (let n = 0; n < 9; n++) {
            t.used(1, 1);
            await Promise.race([t.call('desk', { n }), t.stopped.then(() => t.end('interrupted'))]);
          }
        },
      ],
    },
    { maxTurns: 3 },
  );
  x.session.push(words('Hello'));
  const last = (await x.turn()).at(-1);
  assert.ok(last?.type === 'result' && last.subtype === 'error_max_turns');
  assert.equal(x.ran.length, 2);
  await x.session.close();
});

test('codex.reroute: another model than the owner’s is told as a new start, which the runtime refuses', async () => {
  const x = lab({
    plays: [(t) => t.tell('model/rerouted', { fromModel: 'gpt-test', toModel: 'gpt-small' })],
  });
  x.session.push(words('Hello'));
  const models = (await x.turn()).flatMap((m) =>
    m.type === 'system' && m.subtype === 'init' ? [m.model] : [],
  );
  assert.deepEqual(models, ['gpt-test', 'gpt-small']);
  await x.session.close();
});

test('codex.close: closing while it starts leaves nothing running', async () => {
  const x = lab();
  await x.session.close();
  assert.ok(x.codex.starts.every((s) => s.isOver));
});
