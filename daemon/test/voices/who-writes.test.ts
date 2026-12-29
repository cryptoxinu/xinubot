import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DaemonModule } from '../../src/host.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { SECOND, cards, fails, fixed, main, second, threadOf } from '../support/two-models.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SAID = "Text my friend Nora that I'm late tonight, there by eight.";
const TEXT = "I'm running late tonight, sorry. I'll be there by eight.";
const DRAFT = {
  ...{ op: 'draft', channel: 'text', brief: 'late tonight, there by eight' },
  recipients: [{ handle: '+12125550101', entity: 'Nora' }],
};

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const isWriting = (seen: Seen): boolean => seen.blocks.some((b) => /^BRIEF /m.test(b.text ?? ''));

/** Texts, whose accounts are made up. All the rest is the daemon that ships. */
const withChannels = (m: DaemonModule): DaemonModule => {
  if (m.name !== 'voices') return m;
  const channels = new FixtureChannel().module();
  return { ...m, wire: (h) => void (channels.wire(h), m.wire(h)) };
};

test('who_writes.team: a bot of the team writes with the model chosen for it, and when that is out its owner is asked', async (t) => {
  let isOut = false;
  const answers = (seen: Seen): Turn => {
    if (isWriting(seen))
      return isOut && seen.model === second.model
        ? fails(undefined, 'other')
        : says(JSON.stringify({ text: TEXT, missing: [] }));
    const last = seen.blocks.at(-1);
    if (last?.type !== 'text' || last.text?.includes('Nora') !== true) return says('Fine.');
    return { events: [{ tool_call: { name: 'draft_message', args: DRAFT } }, { stop: 'tool_calls' }] };
  };
  const d = await wholeDaemon(t, answers, {
    swap: withChannels,
    without: ['mail', 'slack', 'apple-messages'],
    signIns: [SECOND],
  });
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'voices']) assert.equal(await d.host.need(part), 'ready', tail());
  d.store.tx((tx) => {
    FixtureChannel.connect(tx, 'personal', 'sam@personal.example');
    putBot(d.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada writes.\n', at: Date.now() });
  });
  const choice = { role: 'write_out', scope: 'bot', id: 'ada', choice: fixed(second) };
  await d.phone.change('POST', '/models/choice', choice);

  /** The models that were asked to write for this one order. */
  const writers = async (threadId: string): Promise<string[]> => {
    const from = d.script.seen.length;
    assert.equal(await d.ask(threadId, SAID), 'succeeded', tail());
    const asked = d.script.seen.slice(from).filter(isWriting);
    return [...new Set(asked.map((s) => s.model))];
  };
  const drafted = (threadId: string): unknown[] =>
    d.rows('SELECT model FROM drafts WHERE thread_id = ?', threadId).map((r) => r['model']);

  const [first, own] = [await d.thread(), await threadOf(d, 'ada')];
  assert.deepEqual(await writers(first), ['main'], 'the choice for one bot is none for another');
  assert.deepEqual(await writers(own), ['second']);
  assert.deepEqual([drafted(first), drafted(own)], [['main'], ['second']]);

  // Nobody stands in for it, not even the model that Ada talks with.
  isOut = true;
  const id = await threadOf(d, 'ada');
  assert.deepEqual(await writers(id), ['second']);
  assert.deepEqual(drafted(id), []);
  const [card, ...more] = cards(d, 'model_picker', id);
  assert.ok(card !== undefined && more.length === 0, tail());
  const title = card.body['title'];
  assert.ok(typeof title === 'string');
  assert.match(title, /Which model may write this instead\?$/);
  assert.deepEqual([card.body['role'], card.body['scope']], ['write_out', 'thread']);
  const options = card.body['options'] as { label: string }[];
  assert.deepEqual(
    options.map((o) => o.label),
    ['main'],
  );

  // What the owner taps holds for this talk, and the choice for Ada stays everywhere else.
  await d.phone.answer(card.id, { action: 'set', ref: main });
  assert.deepEqual(await writers(id), ['main']);
  assert.deepEqual(drafted(id), ['main']);
  const where = { bot: 'ada', space: 'personal', threadId: own };
  const elsewhere = d.host.port('modelChoice').resolve('write_out', where);
  assert.deepEqual([elsewhere.from, elsewhere.chosen.map((r) => r.model)], ['bot', ['second']]);
  assert.deepEqual(d.script.faults, []);
});
