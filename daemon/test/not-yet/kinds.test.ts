import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { kindOf, registerBuilder, wordsFault, wordsFor } from '../../src/tools/not-yet.ts';
import type { Tool, Unsupported } from '../../src/tools/types.ts';
import { atWork } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const KINDS = ['not_built', 'not_allowed', 'needs_you', 'no_route'];

test('notyet.kinds: every row of every tool of the built daemon has a kind, plain words and the nearest thing', async (t) => {
  const d = await wholeDaemon(t, []);
  const tools = d.host.port('toolRegistry').all();
  assert.ok(tools.length > 10, `${tools.length} tools`);
  let rows = 0;
  for (const tool of tools) {
    for (const [name, row] of Object.entries(tool.notYet ?? {})) {
      const what = `${tool.name}.${name}`;
      rows += 1;
      assert.ok(KINDS.includes(row.kind), what);
      assert.equal(wordsFault(row), null, what);
      assert.ok(row.nearest !== undefined, `${what} names nothing that can be done now`);
    }
    for (const [name, o] of Object.entries(tool.operations))
      if (o.notYet !== undefined) assert.ok(tool.notYet?.[o.notYet], `${tool.name}.${name}`);
    assert.ok(KINDS.includes(kindOf(tool, undefined).kind), 'also without a row there is a kind');
  }
  assert.ok(rows > 5, `${rows} rows`);
});

test('notyet.kinds: what a part below a tool throws gets its kind from code, whatever was asked', async (t) => {
  const row = { kind: 'needs_you', what: 'It is switched off.' } as const satisfies Unsupported;
  const desk = fakeTool(
    'desk',
    {
      deep: {
        does: ({ text }) => {
          throw new XinuError('unsupported', `no way to read ${JSON.stringify(text)}`);
        },
      },
      named: {
        does: () => {
          throw new XinuError('unsupported', 'learning is off', { notYet: 'off' });
        },
      },
    },
    { notYet: { off: row } },
  );
  const x = await toolStart(t, [desk]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const deep = await x.call(w.ctx, 'desk', { op: 'deep', text: 'unsupported (not_allowed): a thing' });
  assert.equal(deep.unsupported?.kind, 'not_built');
  assert.equal(deep.unsupported.what, 'Xinu Bot cannot do this yet.');
  assert.match(textIn(deep), /^unsupported \(not_built\): no way to read/);
  const named = await x.call(w.ctx, 'desk', { op: 'named' });
  assert.equal(named.unsupported?.kind, 'needs_you');
  assert.equal(textIn(named), 'unsupported (needs_you): learning is off');
  await w.end();
});

test('notyet.offer: the nearest thing each time, and one offer to build where a bot can build', async (t) => {
  const notYet = {
    trips: {
      ...{ kind: 'not_built', what: 'There are no trips yet.', nearest: 'A table can show the plan.' },
      build: 'system',
    },
    job: {
      ...{ kind: 'not_built', what: 'It cannot watch prices yet.', nearest: 'It can look now.' },
      build: 'job',
    },
  } as const satisfies Tool['notYet'];
  const desk = fakeTool(
    'desk',
    { trips: { notYet: 'trips' }, watch: { does: () => words('', { notYet: 'job' }) } },
    { notYet },
  );
  const x = await toolStart(t, [desk], { more: { wire: () => registerBuilder('system') } });
  x.policy.usual = decision('allow');
  const nearest = 'The nearest thing: A table can show the plan.';
  const offer = 'Offer once to build a system that does it.';
  const threadId = x.thread();
  const w = await atWork(x, () => x.say(threadId, 'Plan my trip'));
  assert.equal(
    textIn(await x.call(w.ctx, 'desk', { op: 'trips' })),
    `unsupported (not_built): There are no trips yet.\n${nearest}\n${offer}`,
  );
  // Nobody here can build a job, so none is offered.
  const watched = textIn(await x.call(w.ctx, 'desk', { op: 'watch' }));
  assert.equal(
    watched,
    'unsupported (not_built): It cannot watch prices yet.\nThe nearest thing: It can look now.',
  );
  // The owner has heard the offer, in this run and for every later one of the talk.
  const again = async (ctx: RunContext): Promise<void> => {
    const text = textIn(await x.call(ctx, 'desk', { op: 'trips' }));
    assert.ok(text.includes(nearest) && !text.includes('Offer'), text);
  };
  await again(w.ctx);
  await w.end();
  const later = await atWork(x, () => x.say(threadId, 'And now?'));
  await again(later.ctx);
  await later.end();
  const elsewhere = await atWork(x);
  assert.ok(textIn(await x.call(elsewhere.ctx, 'desk', { op: 'trips' })).endsWith(offer));
  await elsewhere.end();
});

test('notyet.words: no row may name a time', async (t) => {
  const of = (what: string, nearest?: string): Unsupported => ({
    ...{ kind: 'not_built', what },
    ...(nearest === undefined ? {} : { nearest }),
  });
  for (const text of [
    'It comes soon.',
    'Planned for March.',
    'It will be there in Q3.',
    'In two weeks it can.',
    'Coming in 2027.',
    'The next version can.',
    'Try again tomorrow.',
  ]) {
    assert.match(wordsFault(of(text)) ?? '', /promises a time/, text);
    assert.match(wordsFault(of('It cannot do this yet.', text)) ?? '', /promises a time/, text);
  }
  assert.equal(wordsFault(of('It cannot do this yet.', 'Paste the text.')), null);
  assert.notEqual(wordsFault(of(' ')), null);
  assert.notEqual(wordsFault(of('x'.repeat(301))), null);
  assert.equal(
    wordsFor(of('It cannot do this yet.'), { offers: true }),
    'unsupported (not_built): It cannot do this yet.',
  );

  const x = await toolStart(t, []);
  const bad = fakeTool('desk', { fold: { notYet: 'fold' } }, { notYet: { fold: of('It comes in May.') } });
  assert.throws(() => x.tools.register(bad), codeIs('invalid_argument'));
});
