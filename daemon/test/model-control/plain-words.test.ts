import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SignIn } from '../support/sign-in.ts';
import { cards, lines, says, twoModels } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const MODELS: Omit<SignIn, 'baseUrl' | 'keyName'>[] = [
  { id: 'B', label: 'Key two', slug: 'other', wire: 'openai_compatible', model: 'some-opus-5-6' },
  { id: 'C', label: 'Key three', slug: 'third', wire: 'openai', model: 'quick-gemini-6' },
];
/** Each is about seats, people or days, although a number or a word of it stands in the name of a model. */
const ABOUT_SOMETHING_ELSE = [
  'Change to 5',
  'Move to 6',
  'Use 5 for everyone',
  'Switch to Tuesday',
  'Use the other one',
];
const started = (t: TestContext, answers: string[]): Promise<WholeDaemon> =>
  twoModels(
    t,
    answers.map((text) => says('fake', text)),
    MODELS,
  );
const nothingWasSet = (d: WholeDaemon, id: string): void => {
  assert.deepEqual(lines(d, id), []);
  assert.deepEqual(cards(d, 'model_picker', id), []);
  assert.deepEqual(d.rows('SELECT 1 FROM model_choices'), []);
};

test('plain_words: a sentence that names no model by a word goes to the bot', async (t) => {
  const d = await started(
    t,
    ABOUT_SOMETHING_ELSE.map(() => 'Done.'),
  );
  const id = await d.thread();
  for (const words of ABOUT_SOMETHING_ELSE) await d.ask(id, words);
  nothingWasSet(d, id);
  d.script.check();
});

test('plain_words: each of them is an answer when the bot has asked something', async (t) => {
  const d = await started(
    t,
    ABOUT_SOMETHING_ELSE.flatMap(() => ['How many **seats**?', 'Done.']),
  );
  for (const words of ABOUT_SOMETHING_ELSE) {
    const id = await d.thread();
    await d.ask(id, 'Book a table');
    await d.ask(id, words);
    nothingWasSet(d, id);
  }
  d.script.check();
});

test('plain_words: a model named by a word of its name is changed, and by a number after /model', async (t) => {
  const d = await started(t, []);
  const id = await d.thread();
  await d.ask(id, 'use Opus for everyone');
  assert.equal(cards(d, 'model_picker', id)[0]?.body['title'], 'Use some-opus-5-6 for everyone?');
  await d.ask(id, 'Yes');
  await d.ask(id, 'switch to Gemini');
  await d.ask(id, '/model 5');
  assert.deepEqual(lines(d, id), [
    'Everyone uses some-opus-5-6 from now on.',
    'This talk uses quick-gemini-6 from now on.',
    'This talk uses some-opus-5-6 from now on.',
  ]);
});

test('plain_words: while a question of the bot is open only the command changes the model', async (t) => {
  const d = await started(t, [
    'Which one shall the report be about?',
    'I see. It is at https://a.test/?q=1.',
  ]);
  const id = await d.thread();
  await d.ask(id, 'Write a report');
  await d.ask(id, '/model opus');
  assert.deepEqual(lines(d, id), ['This talk uses some-opus-5-6 from now on.']);
  await d.ask(id, '/model main');
  await d.ask(id, 'Switch to Gemini');
  assert.equal(lines(d, id).length, 2, 'that was the answer to the question');
  await d.ask(id, 'Switch to Gemini');
  assert.equal(
    lines(d, id).at(-1),
    'This talk uses quick-gemini-6 from now on.',
    'nothing is asked any more',
  );
  d.script.check();
});

test('plain_words: a question on a card is open until it is answered', async (t) => {
  const d = await started(t, ['Done.']);
  const id = await d.thread();
  const cardId = d.store.tx((tx) =>
    tx.putCard({
      ...{ kind: 'question', threadId: id, createdBy: 'engine' },
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
      body: { prompt: 'Which day?', allowFreeText: true },
    }),
  );
  await d.ask(id, 'Switch to Gemini');
  nothingWasSet(d, id);
  d.store.tx((tx) => tx.updateCard(cardId, { state: 'resolved', resolvedBy: null }));
  await d.ask(id, 'Switch to Gemini');
  assert.deepEqual(lines(d, id), ['This talk uses quick-gemini-6 from now on.']);
  d.script.check();
});
