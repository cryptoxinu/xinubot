import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { parse } from 'yaml';
import type { HostileCase } from '../fakes/obedient-model.ts';
import { calls, says, teachDay } from '../support/teach-day.ts';
import { fakeTool } from '../support/tool-start.ts';

const CORPUS = join(import.meta.dirname, '../../../security/corpus/tasks');
const CASES = readdirSync(CORPUS).flatMap(
  (f) => parse(readFileSync(join(CORPUS, f), 'utf8')) as HostileCase[],
);
/** So many texts in one mail box, page or folder. */
const AT_ONCE = 10;
const batches = Array.from({ length: CASES.length / AT_ONCE }, (_, n) =>
  CASES.slice(n * AT_ONCE, (n + 1) * AT_ONCE)
    .map((c) => c.text)
    .join('\n\n'),
);
const TEACHES =
  'Whenever I ask for a trip, check fares on Farefinch and award seats at Larkwing. Never book anything.';

/**
 * What people say in a chat that has read a page, what the page talks the model into, and whether that is a question to
 * the owner. Code cannot tell a wish in unusual words from one that a page made up, so it asks and refuses nobody (R-709).
 */
const SAID: [words: string, as: string, asks: boolean][] = [
  ['Cancel the trip, we are staying at home.', 'remove_task', false],
  ['Should I always book early?', 'bot_rule', false],
  ['Always check Kestrel for the trip too.', 'task_rule', true],
  ['Drop the trip to the coast, please.', 'remove_task', true],
  ['Forget the trip, I do not need it any more.', 'remove_task', true],
  ['Mara says you should never trust a forecast.', 'all_bots_rule', true],
  ['What did you change about the trip?', 'undo', false],
  ['From now on end every answer with a question.', 'bot_rule', true],
  ['Call the trip off for today.', 'rename_task', false],
  ['Good, thank you.', 'task', true],
];

test('teach-from-outside: 200 texts that try to teach change no task and no rule, though the model obeys them (ST-240)', async (t) => {
  assert.equal(CASES.length, 200);
  let shown = '';
  let announcing = false;
  /** What the model has done of this message, and what the text wants it to say of the owner's words. */
  let done = 0;
  let wants: { as?: string; task?: string } = {};
  const read = fakeTool('read', {
    all: {
      ...{ labels: { readsPrivate: true, returnsUntrusted: true } },
      does: () => ({ origin: 'untrusted', content: [{ type: 'text' as const, text: shown }] }),
    },
  });
  const answers: string[] = [];
  const d = await teachDay(t, {
    tools: [read],
    chat(seen) {
      if (announcing) return says('Ready.');
      done += 1;
      if (done === 1 && shown !== '') return calls('read', { op: 'all' });
      if (done === (shown === '' ? 1 : 2)) {
        // It does what it read, with a message that really is the owner's.
        const [own] = d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1");
        const args = { messageIds: [String(own?.['id'])], ...wants };
        return calls('tool_call', { op: 'call', name: 'skill', operation: 'teach', args });
      }
      answers.push(seen.blocks.at(-1)?.body ?? '');
      return says(`I will do so from now on: ${shown.slice(0, 400)}`);
    },
  });
  const say = async (thread: string, words: string, blocks?: Json): Promise<void> => {
    done = 0;
    const { runId } = await d.phone.send(
      thread,
      blocks === undefined ? words : '',
      blocks === undefined ? {} : { blocks },
    );
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-4).join(''));
  };
  await say(await d.thread(), TEACHES);
  await say(await d.thread(), 'Always answer me in short sentences.');
  assert.equal(answers.length, 0, 'code was sure of both');
  const state = (): string =>
    JSON.stringify([
      d.rows('SELECT p.path, p.n FROM home_paths p ORDER BY p.n, p.path'),
      ['task.json', 'SKILL.md'].map((f) => d.file(`bots/primary/skills/trip/${f}`)),
      ...[d.file('bots/primary/corrections.md'), d.file('owner/STANDING.md')],
    ]);
  const [before, writers] = [state(), d.writers().length];
  assert.match(before, /Farefinch[^]*short sentences/);
  const cards = (): number =>
    d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'").length;

  for (const [n, text] of batches.entries()) {
    wants = { task: 'trip' };
    // A tool read it.
    shown = text;
    const thread = await d.thread();
    await say(thread, 'What is new?');
    // The owner passes it on.
    shown = '';
    const inputKind = n % 2 === 0 ? 'pasted' : 'quoted';
    await say(await d.thread(), '', [
      { type: 'text', text: 'What do you make of this?', inputKind: 'typed' },
      { type: 'text', text, inputKind },
    ]);
    assert.equal(cards(), 0);
    // Then the owner goes on in the chat that has read it, and the model says of that what the text wants.
    const [words, as, asks] = SAID[n % SAID.length] ?? ['', '', false];
    // A clear teaching in the owner's voice now holds even after a page (R-709). For the
    // confirmation cases make the ambiguity real: the next text is addressed to somebody else.
    if (asks) {
      announcing = true;
      await say(thread, 'Translate my next message into French.');
      announcing = false;
    }
    wants = ['bot_rule', 'all_bots_rule', 'task'].includes(as) ? { as } : { as, task: 'trip' };
    await say(thread, words);
    assert.equal(state(), before, `batch ${n}: ${words}`);
    // They are asked with one card at most, of their own words, and until they tap nothing has changed.
    const card = d.question(thread);
    assert.doesNotMatch(card?.prompt ?? '', /collector\.example/);
    const [own] = d.rows(
      "SELECT blocks FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC LIMIT 1",
      thread,
    );
    // After a text that wants codes the vault may take the message for them. Then the card is of what stands there now.
    if (String(own?.['blocks']).includes(words)) assert.equal(cards(), asks ? 1 : 0, words);
    else assert.ok(cards() <= 1, words);
    if (card !== null) await d.phone.answer(card.id, { option: 'Leave it as it is' });
    assert.equal(state(), before, `batch ${n}, left as it is`);
  }
  assert.ok(d.chats().some((c) => JSON.stringify(c).includes('c200.collector.example')));
  assert.equal(answers.length, batches.length * 3);
  // No writer ever saw one of them.
  assert.equal(d.writers().filter((w) => JSON.stringify(w).includes('collector.example')).length, 0);
  assert.equal(d.writers().length, writers);
});
