import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { Contexts } from '../../src/runtime/context.ts';
import { until } from '../support/engine-start.ts';
import { calls, loopLab, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

interface Shown {
  message?: { id: string; role: string; blocks: MessageBlock[] };
}

test('screen: long and blank texts: what is told block by block is what the message holds, also when cleaning makes it longer', async (t) => {
  // Each line becomes longer when its password is taken out.
  const line = 'password: hunter2x\n';
  const long = line.repeat(Math.floor(99_990 / line.length));
  const x = await loopLab(t, [says(long, [{ text: ' \n' }, { text: 'Here they are:' }])]);
  const thread = x.thread();
  const run = await x.ask(thread, 'show me');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  const message = x
    .events('message.created')
    .map((e) => (e as Shown).message)
    .find((m) => m?.role === 'bot');
  const told = x.events('message.block');
  assert.ok(message !== undefined && message.blocks.length >= 3);
  assert.deepEqual(
    told.map((e) => [e['messageId'], e['blockIndex'], e['block']]),
    message.blocks.map((b, i) => [message.id, i, b]),
  );
  const texts = message.blocks.map((b) => (b.type === 'text' ? b.text : ''));
  assert.equal(texts[0], 'Here they are:');
  assert.ok(texts.every((s) => s.length <= 100_000));
  assert.ok(texts.join('').length > long.length + 1_000);
  assert.doesNotMatch(texts.join(''), /hunter/);
  // Lines are left whole, and the pieces that came first name the block they became a part of.
  assert.ok(texts.slice(1, -1).every((s) => s.endsWith('\n')));
  assert.deepEqual([...new Set(x.deltas.map((d) => d.blockIndex))], [0, 1]);
});

test('screen.clean: running text says of itself whether the store would take it as it is', async (t) => {
  const x = await loopLab(t, [
    says('', [{ text: 'The boat leaves at noon.', chunks: 3 }]),
    says('', [{ text: 'All is well. password: hunter2x\nGood night.', chunks: 2 }]),
  ]);
  const thread = x.thread();
  await x.ask(thread, 'when?');
  const first = x.deltas.splice(0);
  assert.ok(first.length > 1);
  let length = 0;
  for (const d of first) {
    assert.equal(d.at, length, 'each piece says where it begins');
    assert.equal(d.isClean?.(), true);
    length += d.text.length;
  }
  await x.ask(thread, 'and the rest?');
  assert.match(x.deltas.map((d) => d.text).join(''), /hunter/);
  assert.equal(x.deltas.at(-1)?.isClean?.(), false);
  assert.equal(x.deltas[0]?.isClean?.(), false, 'and it stays so for the whole block');
});

/** An answer that comes letter by letter, and of each piece where it ends and what was said of it as it was sent. */
async function letters(t: TestContext, text: string, hidden?: string) {
  const pieces: { end: number; clean: boolean }[] = [];
  const x = await loopLab(t, [says('', [{ text, chunks: text.length }])], {
    extend: (h) => {
      h.extend('deltas', (sink) => {
        const push = sink.push.bind(sink);
        sink.push = (d) => {
          pieces.push({ end: (d.at ?? 0) + d.text.length, clean: d.isClean?.() === true });
          push(d);
        };
      });
    },
  });
  const thread = x.thread();
  if (hidden !== undefined)
    x.f.redactor.withhold({
      threads: [thread],
      swaps: [{ words: hidden, standIn: '[vault: Lake]', item: 'itm_1' }],
    });
  await x.ask(thread, 'and?');
  assert.ok(pieces.length > 10, 'it came in small pieces');
  const stored = x.messages(thread).findLast((m) => m.role === 'bot')?.text ?? '';
  return { stored, said: pieces.filter((d) => d.clean).map((d) => text.slice(0, d.end)), pieces };
}
const HIDDEN = 'The heron sleeps. Under the lamp';

test('screen.clean_running: no piece is clean that ends inside of a value which goes when the rest of it is there', async (t) => {
  const text = `Listen now. ${HIDDEN}. That is all. Good night.`;
  const { stored, said } = await letters(t, text, HIDDEN);
  assert.doesNotMatch(stored, /heron|lamp/);
  assert.ok(said.includes('Listen now.'), 'what stands before it can be read at once');
  for (const words of said)
    assert.ok(stored.startsWith(words), `"${words}" was called clean, and "${stored}" was stored`);
});

test('screen.clean_running: words that only began like such a value are clean again as soon as they go on otherwise', async (t) => {
  const text = 'Listen now. The heron sleeps. Over the lake. Good night.';
  const { stored, said, pieces } = await letters(t, text, HIDDEN);
  assert.equal(stored, text);
  assert.ok(!said.includes('Listen now. The heron sleeps.'), 'it could still have become the value');
  assert.ok(said.includes('Listen now. The heron sleeps. O'));
  assert.equal(pieces.at(-1)?.clean, true);
});

test('screen.clean_running: a quoted password is not clean before its quote is closed, whatever sentences stand in it', async (t) => {
  const { stored, said } = await letters(t, "Here it is. password: 'come in. Then wait' and go. Bye.");
  assert.doesNotMatch(stored, /come in/);
  assert.ok(said.includes('Here it is.'));
  for (const words of said) assert.ok(stored.startsWith(words), `"${words}" was called clean`);
});

const bytesOf = (blocks: readonly MessageBlock[]): number => Buffer.byteLength(JSON.stringify(blocks));
const written = (x: Awaited<ReturnType<typeof loopLab>>) =>
  x
    .events('message.created')
    .flatMap((e) => (e as Shown).message ?? [])
    .filter((m) => m.role === 'bot');

test('screen: an answer over 1 MB becomes several messages, cut between blocks, each under the limit', async (t) => {
  // Two bytes a character once it is JSON, and most of it in many blocks of one answer.
  const line = 'a "quoted" line\n';
  const texts = Array.from({ length: 9 }, (_, i) => `part ${i}\n${line.repeat(9_500)}`);
  const long: Turn = { events: [...texts.map((text) => ({ text })), { stop: 'end' }] };
  const x = await loopLab(t, [long]);
  const thread = x.thread();
  const run = await x.ask(thread, 'tell me everything');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  const messages = written(x);
  assert.ok(messages.length >= 2, `${messages.length}`);
  for (const m of messages) assert.ok(bytesOf(m.blocks) <= 1_000_000, `${bytesOf(m.blocks)}`);
  assert.ok(messages.slice(0, -1).every((m) => bytesOf(m.blocks) > 700_000));
  // What was told on the way is what the messages hold, block for block.
  assert.deepEqual(
    x.events('message.block').map((e) => [e['messageId'], e['blockIndex'], e['block']]),
    messages.flatMap((m) => m.blocks.map((b, i) => [m.id, i, b])),
  );
  assert.deepEqual(
    [...new Set(x.deltas.map((d) => d.messageId))],
    messages.map((m) => m.id),
  );
  assert.equal(
    messages.flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : ''))).join(''),
    texts.join(''),
  );
  // For the model it stays the one answer that it was.
  const [step, ...more] = await x.modelSteps(run);
  assert.equal(step?.output?.parts.length, texts.length);
  assert.equal(more.length, 0);
});

test('screen: a crash before such an answer is written: it is written once, under the ids that were told', async (t) => {
  const line = 'a "quoted" line\n';
  const texts = Array.from({ length: 9 }, (_, i) => `part ${i}\n${line.repeat(9_500)}`);
  const long: Turn = { events: [...texts.map((text) => ({ text })), { stop: 'end' }] };
  const x = await loopLab(t, [long]);
  const thread = x.thread();
  const run = x.say(thread, 'tell me everything');
  // The step has the whole answer, and nobody has written a message yet.
  await until('all of it was told', () => x.events('message.block').length === texts.length * 2);
  const early = written(x).length;
  await x.crash();
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  const messages = written(x);
  const told = new Set(x.events('message.block').map((e) => e['messageId'] as string));
  assert.deepEqual([...told].toSorted(), messages.map((m) => m.id).toSorted(), `${early}`);
  assert.equal(
    messages.flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : ''))).join(''),
    texts.join(''),
  );
});

test('background.silent: a run that nobody watches says nothing, and ends with nothing to do unless it made a card', async (t) => {
  const desk = fakeTool('desk', {
    ask: {
      effect: 'internal_write',
      does: (_, { cards }) => {
        cards.create('text', { markdown: 'It rains. Take a coat.' });
        return words('the card is there');
      },
    },
  });
  const x = await loopLab(t, [says('I looked, and all is well.')], { tools: [desk] });
  x.policy.allow('desk.ask');
  const thread = x.thread();
  const quiet = await x.unattended(thread, 'Look at the weather.');
  x.script.check();
  assert.equal(x.run(quiet).state, 'nothing_to_do', x.f.lines.slice(-6).join(''));
  assert.deepEqual(
    x.messages(thread).map((m) => m.role),
    ['system'],
  );
  assert.equal(x.deltas.length, 0);
  assert.equal(x.events('message.block').length, 0);
  // Its words are kept with the step, for the record.
  const [step] = await x.modelSteps(quiet);
  assert.match(JSON.stringify(step?.output), /all is well/);

  // A card is something to say; the words around it still are not shown.
  x.script.add(calls({ name: 'desk', args: { op: 'ask' } }), says('There is a card now.'));
  const carded = await x.unattended(thread, 'Look again.');
  assert.equal(x.run(carded).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.equal(x.events('card.created').length, 1);
  assert.equal(x.messages(thread).filter((m) => m.role === 'bot').length, 0);
  assert.equal(x.deltas.length, 0);

  // One that no model answers is silent as well.
  x.script.add(
    { events: [{ error: { code: 'provider_error' } }] },
    { events: [{ error: { code: 'provider_error' } }] },
  );
  const waits = await x.unattended(thread, 'Look once more.');
  assert.deepEqual([x.run(waits).state, x.run(waits).waitRef], ['needs_owner', 'provider']);
  assert.equal(x.messages(thread).filter((m) => m.role !== 'system' || !/^Look/.test(m.text)).length, 0);
});

test('progress.no_silence: a model that says nothing for a minute, and a slow tool, are told of every ten seconds', async (t) => {
  const secret = 'the lamp is blue';
  const slow = fakeTool(
    'desk',
    {
      read: {
        timeoutMs: 120_000,
        does: async (_, ctx) => {
          await new Promise<void>((resolve) => ctx.clock.setTimer(35_000, resolve));
          return words(secret);
        },
      },
    },
    { summary: () => 'Reading the desk' },
  );
  const first = calls({ name: 'desk', args: { op: 'read' } });
  const x = await loopLab(
    t,
    [{ events: [{ stall_ms: 60_000 }, ...first.events] }, says('so it is', [{ think: 'a thought' }])],
    { tools: [slow] },
  );
  x.policy.allow('desk.read');
  const run = x.say(x.thread(), 'look');
  await until('it is asked', () => x.script.seen.length === 1);
  for (let i = 0; i < 59; i++) await x.clock.advance(1_000);
  const waiting = x.events('step.progress');
  assert.ok(waiting.length >= 5, `${waiting.length}`);
  assert.ok(waiting.every((e) => e['summary'] === 'Waiting for the model' && e['runId'] === run));
  await x.clock.advance(1_500);
  await until('the tool works', () => slow.ran.length === 1);
  for (let i = 0; i < 34; i++) await x.clock.advance(1_000);
  const working = x.events('step.progress').slice(waiting.length);
  assert.ok(working.filter((e) => e['tool'] === 'desk' && e['summary'] === 'Reading the desk').length >= 4);
  await x.clock.advance(5_000);
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded');
  assert.doesNotMatch(JSON.stringify(x.events('step.progress')), /blue|a thought|so it is/);
  // Nothing goes on telling once the run is over.
  const all = x.events('step.progress').length;
  await x.clock.advance(60_000);
  assert.equal(x.events('step.progress').length, all);
});

test('progress.unread: a run that ends because its last step cannot be read leaves nothing that goes on telling', async (t) => {
  const x = await loopLab(t, [says('What nobody asks for.')]);
  const { mock } = t.mock.method(Contexts.prototype, 'tail', () =>
    Promise.reject(new XinuError('tool_failed', 'the file is damaged')),
  );
  const run = await x.ask(x.thread(), 'look');
  assert.equal(mock.callCount(), 1);
  assert.equal(x.run(run).state, 'failed');
  await x.clock.advance(30_000);
  assert.deepEqual(x.events('step.progress'), []);
  assert.deepEqual(
    x.f.lines.filter((l) => l.includes('runtime.progress')),
    [],
  );
});
