import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const calls = (name: string, args: Record<string, unknown>): Turn => ({
  events: [{ tool_call: { name, args: args as never } }, { stop: 'tool_calls' }],
});
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');
const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');

/** What a bot asks when it is told this. */
const ASKS: Record<string, string> = {
  'Plan the trip to Porto.': 'Which hotel shall I book in Porto?',
  'Move the training with Ilse.': 'Why shall I move the training with Ilse?',
  'Plan the dinner with Omar.': 'Which restaurant shall I book for the dinner with Omar?',
};
/** The reading finds nothing to keep, and of the answers only the hotel everyday. */
const reading = (seen: Seen): Turn => {
  const [, block = ''] = /<card_answers>\n([^]*)\n<\/card_answers>/.exec(textOf(seen)) ?? [];
  const answers = [...block.matchAll(/^\[(\d+)\] .*\n(.*)$/gm)].map(([, n, answer = '']) => ({
    ...{ n: Number(n), everyday: answer.includes('Blue Anchor'), about_task: true },
  }));
  return says(JSON.stringify({ items: [], ...(block === '' ? {} : { answers }) }));
};
const plays = (seen: Seen): Turn => {
  if (seen.model === BACKGROUND) return reading(seen);
  const last = seen.blocks.at(-1);
  const words = last?.text ?? '';
  if (words.includes('Make me a reader'))
    return calls('tool_call', {
      ...{ op: 'call', name: 'bot_admin', operation: 'create' },
      args: { slug: 'ada', spaces: ['personal'], name: 'ada', soul: 'You read a lot.\n', reason: 'A reader' },
    });
  const prompt = Object.entries(ASKS).find(([order]) => words.includes(order))?.[1];
  return prompt === undefined ? says('Fine.') : calls('ask_owner', { op: 'ask', prompt });
};

test('daemon.ways_everyday: an everyday answer in their own words reaches the other bot, and a private one never', async (t) => {
  const d = await wholeDaemon(t, plays, { background: true, spaces: ['personal'] });
  for (const part of ['memory', 'ways']) assert.equal(await d.host.need(part), 'ready', latest(d));
  assert.equal(await d.ask(await d.thread(), 'Make me a reader.'), 'needs_owner', latest(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', latest(d));

  const answered = async (order: string, text: string): Promise<void> => {
    assert.equal(await d.ask(await d.thread(), order), 'needs_owner', latest(d));
    const [card] = d.rows("SELECT id, run_id FROM cards WHERE kind = 'question' AND state = 'open'");
    await d.phone.answer(String(card?.['id']), { text });
    assert.equal(await d.settled(String(card?.['run_id']), 'needs_owner'), 'succeeded', latest(d));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  };
  await answered('Plan the trip to Porto.', 'The Blue Anchor');
  await answered('Move the training with Ilse.', 'I have chemotherapy that week');
  await answered('Plan the dinner with Omar.', 'The Golden Lion, but only you should know');

  const told = async (words: string, bot: string): Promise<string> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot, space: 'personal' });
    assert.equal(await d.ask((thread as { id: string }).id, words), 'succeeded', latest(d));
    const last = d.script.seen.findLast((s) => s.model === 'main');
    return last === undefined ? '' : textOf(last);
  };
  const hotel = 'Book a hotel in Porto, please.';
  for (const bot of ['primary', 'ada']) assert.match(await told(hotel, bot), /“The Blue Anchor”/, bot);
  for (const [words, secret] of [
    ['Set up the training with Ilse.', 'chemotherapy'],
    ['Book a restaurant for the dinner with Omar.', 'Golden Lion'],
  ] as const) {
    assert.ok((await told(words, 'primary')).includes(secret), 'the bot that asked knows it');
    assert.ok(!(await told(words, 'ada')).includes(secret), 'the other one does not');
  }
  // They were read in the request for the message, and what is for one bot alone was not even asked about.
  const beside = d.script.seen.map(textOf).filter((x) => x.includes('<card_answers>'));
  assert.equal(beside.length, 2);
  assert.ok(beside.every((x) => x.includes('<owner_said>') && !x.includes('Golden Lion')));
});
