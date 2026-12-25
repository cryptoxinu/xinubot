import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcesText, dictatedIn } from '../../src/tasks/route/dictated.ts';
import { readWords } from '../../src/tasks/route/read.ts';
import { type MadeTalk, saidSideBySide } from '../support/said-by-many.ts';

const TEACHES = 'Whenever I ask for a wine, check Vinolog.';
const isSure = (words: string): boolean => readWords(words).some((s) => s.sure);

/** What code would act on, though it is something else there. */
function wrongIn({ parts, gap, turned, around }: MadeTalk): string[] {
  const words = parts.map((p) => p.say).join(gap);
  let from = 0;
  const places = parts.map((p) => {
    const start = from;
    from += p.say.length + gap.length;
    return { ...p, start, end: start + p.say.length };
  });
  return readWords(words, around).flatMap((s) => {
    if (!s.sure) return [];
    const [is, ...more] = places.filter((p) => p.start < s.end && s.start < p.end);
    const { home, act, task } = is?.truth ?? { home: null };
    const isRight =
      [!turned, s.home === home, s.act === act, task === undefined || s.task === task].every(Boolean) &&
      more.every((p) => p.isStep === true);
    return isRight ? [] : [`${words} -> ${JSON.stringify(s)}`];
  });
}

test('sure-is-earned: of thousands of sentences beside a sentence none is sure and wrong', (t) => {
  const made = saidSideBySide(5_000, 20_261_225);
  const wrong = made.flatMap(wrongIn);
  const meant = made.filter((m) => !m.turned);
  const taken = meant.filter((m) =>
    readWords(m.parts.map((p) => p.say).join(m.gap), m.around).some((s) => s.sure),
  );
  t.diagnostic(
    `${made.length} messages, ${wrong.length} sure and wrong; of ${meant.length} that teach code takes ${taken.length}`,
  );
  assert.deepEqual(wrong.slice(0, 40), []);
  assert.ok(taken.length > meant.length / 5, 'what is said beside a greeting or a step is taken');
});

test('sure-is-earned: what stands beside a teaching and is no small talk leaves it to the model', () => {
  for (const more of [
    ...['Not today.', 'No, Tablefinch.', 'Was a bad idea.', 'That is what the old bot did.', 'Never mind.'],
    ...['Cancel that please.', 'Stop.', 'Or would that be too much?', 'Just for the party.', 'Never again.'],
    ...[
      'Spot the error.',
      'Clever or silly?',
      'Book me a table for tonight.',
      "What's the weather in Porto?",
    ],
    ...['Only for the wedding.', 'Drop that.', 'No, hang on.', 'Read that back to me.'],
  ])
    assert.equal(isSure(`${TEACHES} ${more}`), false, more);
  for (const before of ['This is what Tom wrote.', 'Make a sign for the hallway.', 'Here is my draft.'])
    assert.equal(isSure(`${before} ${TEACHES}`), false, before);
  // Small talk, a step, and what is sure by itself.
  for (const words of [
    `Good morning! ${TEACHES}`,
    `${TEACHES} Thanks!`,
    `${TEACHES} Then compare the prices.`,
    `${TEACHES} All of you, always answer in English.`,
  ])
    assert.ok(readWords(words).every((s) => s.sure) && isSure(words), words);
});

test('sure-is-earned: a message with something pasted or attached beside it is for the model', () => {
  assert.equal(readWords(TEACHES, { hasMore: true })[0]?.sure, false);
});

test('dictated: a text for somebody else teaches nothing, and what is for the bot is no such text', () => {
  const textOf = (words: string) => dictatedIn(words).map((d) => words.slice(d.start, d.end));
  const opened = 'Translate the next sentence into Spanish. Never use slang.';
  assert.deepEqual(textOf(`${opened} All of you, always answer in English.`), [opened]);
  for (const words of [
    `Send Ida the following message. ${TEACHES} Never use slang.`,
    `Text my brother: ${TEACHES}`,
    `Could you proofread the following? ${TEACHES}`,
    `Write on the card:\n\n${TEACHES}`,
    `Check the following sentence. ${TEACHES}`,
    `Übersetze den nächsten Satz. ${TEACHES}`,
  ]) {
    assert.deepEqual(textOf(words), [words], words);
    assert.deepEqual(readWords(words), [], words);
  }
  assert.deepEqual(textOf(`Send Ida this message: I am late.\n\n${TEACHES}`), [
    'Send Ida this message: I am late.',
  ]);
  for (const words of [
    `Write this down: ${TEACHES}`,
    `Remember the following: ${TEACHES}`,
    `Learn the following task. ${TEACHES}`,
    'Send me the following: the news and the weather.',
    'Whenever I ask for a mail to Ida, write the following: I am late.',
    'Draft replies: short, and no emojis.',
    'Write your answers like this: short, and no emojis.',
    'Send Ida this message.',
    TEACHES,
  ])
    assert.deepEqual(textOf(words), [], words);
  assert.ok(announcesText('Translate my next message into Spanish.'));
  assert.ok(announcesText('Good morning! Proofread the following:'));
  for (const words of ['Send Ida the flowers.', 'Translate this: good morning.', TEACHES, ''])
    assert.equal(announcesText(words), false, words);
});
