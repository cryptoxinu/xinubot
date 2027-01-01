import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../../src/errors.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import { failureOf } from '../../../src/runtime/antigravity-plan/errors.ts';
import { openSession } from '../../../src/runtime/antigravity-plan/session.ts';
import type {
  SdkMessage,
  SdkTool,
  SdkUserMessage,
  SubscriptionSession,
} from '../../../src/runtime/claude-plan/transport.ts';
import { type FakeOptions, FakeAntigravity, VERSION, hanging } from '../../support/fake-antigravity.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { tempRoot } from '../../support/temp-store.ts';

const SECRET = 'the words of the owner';

interface Lab {
  program: FakeAntigravity;
  session: SubscriptionSession;
  clock: FakeClock;
  ran: { name: string; args: JsonObject }[];
  asked: string[];
  unfit: string[];
  /** Reads on until a result or the end. */
  turn(): Promise<SdkMessage[]>;
}
function lab(
  t: TestContext,
  o: FakeOptions = {},
  more: { maxTurns?: number; denies?: string; during?: () => Promise<void> } = {},
): Lab {
  const program = new FakeAntigravity(tempRoot(t), o);
  const clock = new FakeClock();
  const log = createLogger({ write: () => undefined, clock, redactor: new PatternRedactor() });
  const [ran, asked, unfit]: [Lab['ran'], string[], string[]] = [[], [], []];
  const tool = (name: string): SdkTool => ({
    ...{ name, description: `The ${name}.`, inputSchema: { type: 'object' } },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: async (args) => {
      ran.push({ name, args });
      await more.during?.();
      return { content: [{ type: 'text', text: `${name} says yes` }] };
    },
  });
  const session = openSession(
    { start: program.start, clock, log, version: VERSION },
    {
      ...{
        account: 'acc_1',
        model: 'gemini-test',
        variant: 'gemini-test-high',
        systemPrompt: 'You are Xinu.',
        maxTurns: more.maxTurns ?? 5,
      },
      tools: [tool('desk'), tool('lamp')],
      canUseTool: (name) => {
        asked.push(name);
        return Promise.resolve(
          name === more.denies ? { behavior: 'deny', message: 'not now' } : { behavior: 'allow' },
        );
      },
      onUnfit: (why) => unfit.push(why),
    },
  );
  t.after(() => session.close());
  const frames = session.messages()[Symbol.asyncIterator]();
  return {
    ...{ program, session, clock, ran, asked, unfit },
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
const lastOf = (all: SdkMessage[]): Extract<SdkMessage, { type: 'result' }> => {
  const last = all.at(-1);
  assert.ok(last?.type === 'result');
  return last;
};
const isHeldStart = (e: unknown): boolean => e instanceof XinuError && e.details?.['startTimeout'] === true;

test('antigravity.session: a talk with a tool, in the frames that the plan’s runtime reads', async (t) => {
  const x = lab(t, {
    plays: [
      async (a) => {
        a.answer('Let me ', 'look.');
        const r = await a.call('desk', { op: 'read' });
        a.use(100, 10, 40);
        a.answer(JSON.stringify(r?.['content']));
      },
      (a) => (a.use(7, 3), a.answer('Two.')),
    ],
  });
  x.session.push(words(SECRET));
  const all = await x.turn();
  const init = all[0];
  assert.ok(init?.type === 'system' && init.subtype === 'init');
  assert.deepEqual(init.tools, ['mcp__xinu__desk', 'mcp__xinu__lamp']);
  assert.equal(init.model, 'gemini-test');
  assert.equal(saidIn(all), 'Let me look.\n\n[{"type":"text","text":"desk says yes"}]');
  assert.deepEqual(x.ran, [{ name: 'desk', args: { op: 'read' } }]);
  assert.deepEqual(x.asked, ['mcp__xinu__desk']);
  // The test of ours used 10 and 5 of the plan, which the first turn is charged with.
  assert.deepEqual(lastOf(all).usage, {
    ...{ input_tokens: 70, output_tokens: 15 },
    ...{ cache_read_input_tokens: 40, cache_creation_input_tokens: 0 },
  });
  x.session.push(words('again'));
  const two = await x.turn();
  assert.equal(saidIn(two), 'Two.');
  assert.deepEqual([lastOf(two).usage?.input_tokens, lastOf(two).usage?.output_tokens], [7, 3]);
  assert.match(x.program.heard[1] ?? '', /^<xinu_instructions>\nYou are Xinu\.\n<\/xinu_instructions>\n\n/);
  assert.equal(x.program.heard[2], 'again', 'the instructions go in once');
  await x.session.close();
  assert.equal(x.program.ends > 0, true);
});

test('antigravity.lock: nothing of the owner or the bot goes out before the tools were read', async (t) => {
  const x = lab(t, { extra: ['run_command'], plays: [(a) => a.answer('no')] });
  x.session.push(words(SECRET));
  await assert.rejects(x.turn(), isHeldStart);
  assert.equal(x.program.heard.length, 1);
  assert.doesNotMatch(x.program.heard.join(), /words of the owner|You are Xinu/);
  assert.match(x.unfit[0] ?? '', /run_command/);
});

test('antigravity.lock: without a record, with another model or another agent no talk begins', async (t) => {
  for (const o of [
    { look: (a) => (a.offer(null), a.answer('ready')) },
    { init: { model: 'gemini-other' } },
    { init: { agent: 'default' } },
  ] satisfies FakeOptions[]) {
    const x = lab(t, o);
    x.session.push(words(SECRET));
    await assert.rejects(x.turn(), isHeldStart);
    assert.equal(x.unfit.length, 1);
    assert.doesNotMatch(x.program.heard.join(), /words of the owner/);
  }
});

test('antigravity.lock: a tool that comes later ends the talk before the next word', async (t) => {
  const x = lab(t, {
    plays: [(a) => (a.offer(['mcp_xinu_desk', 'mcp_xinu_lamp', 'search_web']), a.answer('Done.'))],
  });
  x.session.push(words(SECRET));
  const all = await x.turn();
  // The runtime's own gate ends the turn on this, as on any act of the program's own. It hears of no good end.
  assert.ok(!all.some((m) => m.type === 'result'));
  assert.equal(all.at(-1)?.type, 'assistant');
  assert.match(x.asked.at(-1) ?? '', /^antigravity /);
  assert.equal(x.unfit.length, 1);
  assert.match(x.unfit[0] ?? '', /search_web/);
  x.session.push(words('more'));
  assert.deepEqual(await x.turn(), []);
  assert.equal(x.program.heard.length, 2);
});

const OTHER_LIST = ['mcp_xinu_desk', 'mcp_xinu_lamp', 'search_web'];

test('antigravity.lock: a turn that fails with another tool list ends the plan too', async (t) => {
  for (const status of [503, 429, 401]) {
    const x = lab(t, {
      plays: [(a) => (a.offer(OTHER_LIST), a.answer(''), a.end('ERROR', `Error ${String(status)}`))],
    });
    x.session.push(words(SECRET));
    assert.equal(lastOf(await x.turn()).api_error_status, status, 'it is told as what it was');
    assert.equal(x.unfit.length, 1);
    assert.match(x.unfit[0] ?? '', /search_web/);
    x.session.push(words('more'));
    assert.deepEqual(await x.turn(), []);
    assert.equal(x.program.heard.length, 2);
  }
  // When something was said, the runtime has to take it back, so it hears of a breach and not of a failure.
  const spoke = lab(t, {
    plays: [(a) => (a.offer(OTHER_LIST), a.answer('Half'), a.end('ERROR', 'Error 503'))],
  });
  spoke.session.push(words(SECRET));
  const all = await spoke.turn();
  assert.ok(!all.some((m) => m.type === 'result'));
  assert.equal(all.at(-1)?.type, 'assistant');
  assert.match(spoke.asked.at(-1) ?? '', /^antigravity /);
  assert.equal(spoke.unfit.length, 1);
  // With our list a failure says nothing against the program.
  const x = lab(t, { plays: [(a) => (a.answer('Half'), a.end('ERROR', 'Error 503'))] });
  x.session.push(words(SECRET));
  assert.equal(lastOf(await x.turn()).api_error_status, 503);
  assert.deepEqual(x.unfit, []);
});

test('antigravity.lock: a turn that is cut off with another tool list ends the plan too', async (t) => {
  const gone = lab(t, { plays: [hanging((a) => (a.offer(OTHER_LIST), a.answer('Half'), a.die()))] });
  gone.session.push(words(SECRET));
  await assert.rejects(gone.turn(), /has ended/);
  assert.match(gone.unfit.join(), /search_web/);
  for (const how of ['interrupt', 'close', 'cutOff'] as const) {
    const answered = Promise.withResolvers<void>();
    const x = lab(t, {
      plays: [hanging((a) => (a.offer(OTHER_LIST), a.answer('Half'), answered.resolve()))],
    });
    x.session.push(words(SECRET));
    const turn = x.turn();
    await answered.promise;
    await x.session[how]?.();
    await turn;
    assert.equal(x.unfit.length, 1, how);
    assert.match(x.unfit[0] ?? '', /search_web/);
  }
});

test('antigravity.lock: a test of ours that fails with another tool list ends the plan too', async (t) => {
  const x = lab(t, { look: (a) => (a.offer(OTHER_LIST), a.answer('no'), a.end('ERROR', 'Error 503')) });
  x.session.push(words(SECRET));
  await assert.rejects(x.turn(), isHeldStart);
  assert.equal(x.unfit.length, 1);
  assert.match(x.unfit[0] ?? '', /search_web/);
});

test('antigravity.lock: what the program does by itself ends the talk at once', async (t) => {
  for (const what of [
    { step_type: 'tool', tool_name: 'run_command' },
    { step_type: 'subagent' },
    { step_type: 'agent_response', conversation_id: 'another' },
  ]) {
    const x = lab(t, { plays: [hanging((a) => a.step(what))] });
    x.session.push(words(SECRET));
    const all = await x.turn();
    assert.equal(all.at(-1)?.type, 'assistant');
    assert.match(x.asked.at(-1) ?? '', /^antigravity /);
    assert.equal(x.unfit.length, 1);
  }
  // One that a lock has refused is no breach.
  const x = lab(t, {
    plays: [
      (a) => (a.step({ step_type: 'tool', tool_name: 'manage_task', state: 'ERROR' }), a.answer('No.')),
    ],
  });
  x.session.push(words(SECRET));
  assert.equal(saidIn(await x.turn()), 'No.');
  assert.deepEqual(x.unfit, []);
});

test('antigravity.limit: errors without a reason and nothing else end the turn as the limit', async (t) => {
  const noted = Promise.withResolvers<void>();
  const x = lab(t, { plays: [hanging((a) => (a.error(), a.error(), noted.resolve()))] });
  x.session.push(words(SECRET));
  const turn = x.turn();
  await noted.promise;
  // The lines are read in the turns of the loop that follow.
  await new Promise((r) => setImmediate(() => setImmediate(r)));
  await x.clock.advance(30_000);
  const all = await turn;
  assert.deepEqual(kinds(all), ['system', 'rate_limit_event', 'assistant', 'result']);
  assert.equal(lastOf(all).api_error_status, 429);
  assert.equal(x.program.ends > 0, true, 'it does not go on asking');
});

test('antigravity.limit: one error that passes is none', async (t) => {
  const x = lab(t, { plays: [(a) => (a.error(), a.answer('There.'))] });
  x.session.push(words(SECRET));
  const all = await x.turn();
  assert.equal(saidIn(all), 'There.');
  assert.equal(lastOf(all).is_error, undefined);
});

test('antigravity.sign_in: nobody signed in, and a sign-in that is gone, are told as that', async (t) => {
  const none = lab(t, { isSignedIn: false });
  none.session.push(words(SECRET));
  assert.equal(lastOf(await none.turn()).api_error_status, 401);
  assert.deepEqual(none.program.heard, []);
  const gone = lab(t, {
    plays: [(a) => a.end('ERROR', 'agent executor error: Error 401, Message: No., Status: UNAUTHENTICATED')],
  });
  gone.session.push(words(SECRET));
  const all = await gone.turn();
  assert.ok(all.some((m) => m.type === 'assistant' && m.error === 'authentication_failed'));
  assert.equal(lastOf(all).api_error_status, 401);
  // At the test of ours already.
  const early = lab(t, { look: (a) => a.end('ERROR', 'Error 401, Message: No.') });
  early.session.push(words(SECRET));
  assert.equal(lastOf(await early.turn()).api_error_status, 401);
  assert.doesNotMatch(early.program.heard.join(), /words of the owner/);
});

test('antigravity.session: a tool that is refused, and one call too many', async (t) => {
  const x = lab(
    t,
    {
      plays: [
        async (a) => {
          a.answer('One.');
          a.answer(JSON.stringify((await a.call('lamp', {}))?.['content']));
          assert.equal(await a.call('desk', {}), null, 'no answer, so the model is not asked again');
        },
      ],
    },
    { maxTurns: 2, denies: 'mcp__xinu__lamp' },
  );
  x.session.push(words(SECRET));
  const all = await x.turn();
  assert.match(saidIn(all), /not now/);
  assert.equal(lastOf(all).subtype, 'error_max_turns');
  assert.deepEqual(x.ran, []);
});

test('antigravity.stop: a stop ends the turn and the program, and a tool that ends later answers nobody', async (t) => {
  const [began, goes] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let answer: JsonObject | null | undefined;
  const over = Promise.withResolvers<void>();
  const x = lab(
    t,
    {
      plays: [
        async (a) => {
          answer = await a.call('desk', {});
          over.resolve();
        },
      ],
    },
    { during: () => (began.resolve(), goes.promise) },
  );
  x.session.push(words(SECRET));
  const turn = x.turn();
  await began.promise;
  await x.session.interrupt();
  assert.equal(x.program.ends > 0, true);
  goes.resolve();
  await over.promise;
  assert.equal(answer, null);
  const last = (await turn).at(-1);
  assert.ok(last === undefined || last.type !== 'result' || last.subtype === 'error_during_execution');
});

test('antigravity.session: a program that goes in the middle of a turn is an error, not an answer', async (t) => {
  const x = lab(t, { plays: [hanging((a) => (a.answer('Half'), a.die()))] });
  x.session.push(words(SECRET));
  await assert.rejects(x.turn(), /has ended/);
});

test('antigravity.errors: only the status in the sentence counts', () => {
  assert.equal(failureOf('Error 403, Status: PERMISSION_DENIED').error, 'invalid_request');
  assert.deepEqual(failureOf('x: Error 429, Message: Quota'), {
    status: 429,
    error: 'rate_limit',
    isLimit: true,
  });
  assert.equal(failureOf('Error 404, Message').error, 'model_not_found');
  assert.equal(failureOf('Error 503, Message').error, 'overloaded');
  assert.deepEqual(failureOf('the model said Error'), { status: null, isLimit: false });
  assert.deepEqual(failureOf(null), { status: null, isLimit: false });
});

test('antigravity.session: a withdrawal before the tool check leaves the model unasked', async (t) => {
  const x = lab(t, { plays: [(a) => a.answer('unexpected')] });
  let asked = 0;
  x.session.push(words(SECRET), () => {
    asked += 1;
    return false;
  });
  assert.equal(lastOf(await x.turn()).subtype, 'error_during_execution');
  assert.equal(asked, 1);
  assert.equal(x.program.starts, 1, 'the program was up');
  assert.deepEqual(x.program.heard, [], 'not even the test of ours went out');
});

test('antigravity.session: a withdrawal during the tool check keeps the message here', async (t) => {
  const x = lab(t, { plays: [(a) => a.answer('unexpected')] });
  const heardBy: number[] = [];
  x.session.push(words(SECRET), () => {
    heardBy.push(x.program.heard.length);
    return heardBy.length === 1;
  });
  assert.equal(lastOf(await x.turn()).subtype, 'error_during_execution');
  assert.deepEqual(heardBy, [0, 1], 'asked before the test of ours, and before the words');
  assert.equal(x.program.heard.length, 1);
});

test('antigravity.session: two deliveries of one tool request have one outcome', async (t) => {
  const x = lab(t, {
    plays: [
      async (a) => {
        const calls = await Promise.all([a.call('desk', {}, 21), a.call('desk', {}, 21)]);
        a.answer(JSON.stringify(calls));
      },
    ],
  });
  x.session.push(words(SECRET));
  const answers = JSON.parse(saidIn(await x.turn())) as unknown[];
  assert.ok(answers[0]);
  assert.deepEqual(answers[0], answers[1]);
  assert.equal(x.ran.length, 1);
});

test('antigravity.session: a failed tool check keeps the service error', async (t) => {
  for (const status of [400, 404, 503]) {
    const x = lab(t, { look: (a) => a.end('ERROR', 'Error ' + String(status)) });
    x.session.push(words(SECRET));
    const frames = await x.turn();
    assert.equal(lastOf(frames).api_error_status, status);
    assert.equal(x.program.heard.length, 1);
  }
});
