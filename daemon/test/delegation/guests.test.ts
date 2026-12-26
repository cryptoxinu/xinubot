import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels, MessageRecord, ThreadFilePart } from '@xinu/proto';
import { signed } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot, putFact } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { posting, says, POSTS } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const isChef = (s: Seen): boolean => s.head.some((h) => h.body.includes('Chef cooks.'));
const slowly = (ms: number, text: string): Turn => ({
  events: [{ stall_ms: ms }, { text }, { stop: 'end' }],
});
const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');

/** A talk with the first bot, and a cook beside it. Each answers what it is asked in its own order. */
async function kitchen(
  t: TestContext,
  o: { host?: Turn[]; chef?: Turn[] } & Parameters<typeof wholeDaemon>[2] = {},
) {
  const { host = [], chef = [], ...more } = o;
  const left = { host: [...host], chef: [...chef] };
  const d = await wholeDaemon(t, (s) => left[isChef(s) ? 'chef' : 'host'].shift() ?? says('Nothing more.'), {
    spaces: ['personal', 'work'],
    ...more,
  });
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', latest(d));
  // The model may see both spaces together, or a talk that holds things of both could not go on at all.
  const entries = d
    .rows("SELECT key, value FROM policy_items WHERE kind = 'provider_entry'")
    .map((e) => ({ key: String(e['key']), value: JSON.parse(String(e['value'])) as JsonObject }));
  const profiles = Object.assign({}, ...entries.map((e) => e.value['profiles'])) as JsonObject;
  const at = Date.now();
  d.store.tx((tx) => {
    for (const { key, value: was } of entries) {
      const value = { ...was, profiles, dataClasses: ['public', 'personal', 'work'] };
      signed(tx, { kind: 'provider_entry', key, value, at, version: 1 });
    }
    putBot(d.host, tx, { slug: 'chef', spaces: ['personal'], soul: 'Chef cooks.\n', at });
    putBot(d.host, tx, { slug: 'clerk', spaces: ['work'], soul: 'Clerk files.\n', at });
  });
  const thread = await d.thread();
  return {
    ...{ d, thread },
    chefs: () => d.script.seen.filter(isChef),
    hosts: () => d.script.seen.filter((s) => !isChef(s)),
    /** What a guest has left in the talk, as the phone gets it. */
    async guests(): Promise<MessageRecord[]> {
      await d.phone.sync();
      return d.phone
        .applied()
        .flatMap((e) => (e.type === 'message.created' ? [e.payload.message] : []))
        .filter((m) => m.threadId === thread && m.guest !== undefined);
    },
    /** Calls somebody, and waits until nothing works any more. */
    async calls(text: string): Promise<void> {
      assert.equal(await d.ask(thread, text), 'succeeded', latest(d));
      await until('the guest is done', () => active(d).length === 0);
    },
  };
}
const active = (d: WholeDaemon) =>
  d.rows("SELECT id, bot FROM runs WHERE state IN ('queued', 'running', 'needs_owner')");
const words = (m: MessageRecord | undefined): string =>
  (m?.blocks ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
const times = (text: string, part: string): number => text.split(part).length - 1;

test('guest.called: a bot called by its name answers in the talk as itself, knows what was said, and does not stay', async (t) => {
  const x = await kitchen(t, {
    host: [says('Six guests come on Friday.'), says('Then I buy rice.')],
    chef: [says('Make a risotto.')],
  });
  const { d, thread } = x;
  await d.ask(thread, 'Who comes?');
  await x.calls('@Chef, what do I cook for them?');

  const [called, answer, ...more] = await x.guests();
  assert.deepEqual(more, []);
  assert.deepEqual(
    [called?.role, called?.guest, words(called)],
    ['system', 'chef', 'Chef was called into this talk.'],
  );
  assert.deepEqual([answer?.role, answer?.guest, words(answer)], ['peer', 'chef', 'Make a risotto.']);
  assert.equal(called?.runId, answer?.runId);
  // Whoever opens the app later gets the same.
  const shown = (await d.phone.snapshot()).messages.find((m) => m.id === answer?.id);
  assert.equal(shown?.guest, 'chef');

  // Nobody but the one that was called has been asked, and it has the talk and the words of the owner.
  assert.deepEqual([x.hosts().length, x.chefs().length], [1, 1]);
  const asked = textOf(x.chefs()[0]);
  for (const part of ['Owner: Who comes?', 'Six guests come on Friday.', '@Chef, what do I cook for them?'])
    assert.ok(asked.includes(part), part);

  // The next word is for the bot of the talk, which knows whose words those were.
  await d.ask(thread, 'Good. Buy what is missing.');
  assert.deepEqual([x.hosts().length, x.chefs().length], [2, 1]);
  const heard = textOf(x.hosts()[1]);
  assert.match(heard, /Chef has answered here/);
  assert.match(heard, /<peer bot="chef"[^>]*>\nData from another bot\.[^\n]*\nMake a risotto\.\n<\/peer>/);
  // And no more than once.
  await d.ask(thread, 'Thanks.');
  assert.equal(times(textOf(x.hosts()[2]), 'Make a risotto.'), 1);
});

test('guest.none: an address or an unknown name calls nobody, and neither does the name of its own bot', async (t) => {
  const x = await kitchen(t, { host: [says('One.'), says('Two.'), says('Three.')] });
  for (const text of ['Write to me@chef.example', 'Ask @Nobody', '@primary, are you there?'])
    await x.calls(text);
  assert.deepEqual([x.hosts().length, x.chefs().length], [3, 0]);
  assert.deepEqual(await x.guests(), []);
});

test('guest.space: a bot of another space does not come, and one that comes is not shown what is from another space', async (t) => {
  const x = await kitchen(t, { host: [says('The contract ends in May.')], chef: [says('I cannot see it.')] });
  const { d, thread } = x;
  await x.calls('@Clerk, when does it end?');
  assert.deepEqual(x.d.script.seen, []);
  const [said] = d.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot'", thread);
  assert.match(String(said?.['blocks']), /Clerk does not work in this space/);

  await d.ask(thread, 'When does the contract end?');
  const work: Labels = { ...NO_LABELS, spaces: ['work'], private: true };
  d.store.tx((tx) => void d.host.port('labels').add(tx, thread, work, ''));
  await x.calls('@Chef, what does it say?');
  const asked = textOf(x.chefs()[0]);
  assert.ok(asked.includes('@Chef, what does it say?'));
  assert.doesNotMatch(asked, /contract/);
  assert.match(asked, /is not shown to you/);
});

test('guest.kept: what only the bot of the talk was told is left out, and the rest is there', async (t) => {
  const x = await kitchen(t, {
    host: [says('They are allergic to peanuts. The table is set for six.')],
    chef: [says('Rice.')],
  });
  const { d, thread } = x;
  d.store.tx((tx) => {
    putFact(tx, {
      ...{ id: `fct_${'PEANUTS'.padStart(26, '0')}`, scope: 'space:personal', space: 'personal' },
      ...{ subject: 'owner', predicate: 'allergic_to/peanuts', value: 'They are allergic to peanuts.' },
      ...{ since: d.host.clock.now(), told: ['primary'] },
    });
  });
  await d.ask(thread, 'What do you know?');
  await x.calls('@Chef, what do I cook?');
  const asked = textOf(x.chefs()[0]);
  assert.doesNotMatch(asked, /peanuts/);
  assert.match(asked, /The table is set for six\./);
  assert.match(asked, /is left out/);
});

test('guest.private: the thread of a guest is as private as the talk', async (t) => {
  const x = await kitchen(t, { chef: [says('Rice.')] });
  const { d, thread } = x;
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]));
  await x.calls('@Chef, what do I cook?');
  assert.deepEqual(
    d.rows("SELECT private_to FROM threads WHERE bot = 'chef'").map((r) => r['private_to']),
    [d.phone.id],
  );
  // Nothing of what the owner wrote is copied into it.
  assert.deepEqual(
    d.rows(
      "SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.bot = 'chef' AND m.blocks LIKE '%cook%'",
    ),
    [],
  );
});

test('guest.reads: a guest can only read', async (t) => {
  const x = await kitchen(t, { chef: [POSTS, says('I may not post here.')], tools: [posting()] });
  await x.calls('@Chef, post the menu.');
  assert.deepEqual(x.d.rows('SELECT 1 FROM actions'), []);
  assert.equal(words((await x.guests()).at(-1)), 'I may not post here.');
});

test('guest.stopped: a guest whom the owner stops, or that fails, leaves a line that says so', async (t) => {
  const refuses: Turn = { events: [{ error: { code: 'invalid_argument' } }] };
  const x = await kitchen(t, { chef: [slowly(1000, 'Too late.'), refuses], modelClock: new FakeClock() });
  const { d, thread } = x;
  await d.ask(thread, '@Chef, what do I cook?');
  await until('the guest thinks', () => x.chefs().length === 1);
  const run = (await x.guests())[0]?.runId ?? '';
  await d.phone.change('POST', `/runs/${run}/cancel`, {});
  await until('it is over', () => active(d).length === 0);
  const [, stopped] = await x.guests();
  assert.deepEqual([stopped?.role, words(stopped)], ['system', 'Chef was stopped before it had an answer.']);

  await x.calls('@Chef, once more.');
  const failed = (await x.guests()).at(-1);
  assert.equal(failed?.role, 'system');
  assert.match(words(failed), /^Chef could not answer\. \S/);
});

test('guest.late: an answer that comes while the bot of the talk works is told to it with the next message, once', async (t) => {
  const modelClock = new FakeClock();
  const x = await kitchen(t, {
    host: [slowly(2000, 'Water.'), says('With ice.'), says('You are welcome.')],
    chef: [slowly(1000, 'Make a risotto.')],
    modelClock,
  });
  const { d, thread } = x;
  await d.ask(thread, '@Chef, what do I cook?');
  await until('the guest thinks', () => x.chefs().length === 1);
  const second = (await d.phone.send(thread, 'And what do we drink?'))['runId'] as string;
  await until('the bot of the talk thinks', () => x.hosts().length === 1);
  assert.match(textOf(x.hosts()[0]), /Chef is still at it/);
  await modelClock.advance(1000);
  await until('the guest is done', () => active(d).every((r) => r['bot'] !== 'chef'));
  assert.equal(words((await x.guests()).at(-1)), 'Make a risotto.');
  // One more word of the owner, so that this work reads on behind the answer of the guest.
  await d.phone.send(thread, 'With ice?');
  await modelClock.advance(1000);
  assert.equal(await d.settled(second), 'succeeded');
  assert.equal(x.hosts().length, 2);

  await d.ask(thread, 'Thanks.');
  assert.equal(times(textOf(x.hosts()[2]), 'Make a risotto.'), 1);
});

test('guest.file: the saved talk has the words of a guest under its name', async (t) => {
  const x = await kitchen(t, { chef: [says('Make a risotto.')] });
  await x.calls('@Chef, what do I cook?');
  const { text } = (await x.d.phone.call('GET', `/threads/${x.thread}/file`)) as unknown as ThreadFilePart;
  assert.match(text, /## Chef · [^\n]+\n\n> Make a risotto\.\n/);
});
