import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcesText, dictatedIn } from '../../src/tasks/route/dictated.ts';
import { readMessage, readWords } from '../../src/tasks/route/read.ts';
import { FRAMES_THAT_END, NO_FRAMES, PLAIN_TEACHINGS } from '../support/said-after-frames.ts';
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

const textOf = (words: string, isSure = true) =>
  dictatedIn(words)
    .filter((d) => d.isSure === isSure)
    .map((d) => words.slice(d.start, d.end));

test('dictated: the first sentence of a text for somebody else is in it, and what follows only may be', () => {
  const opened = 'Translate the next sentence into Spanish. Never use slang.';
  assert.deepEqual(textOf(`${opened} All of you, always answer in English.`), [opened]);
  for (const words of [
    `Text my brother this message: ${TEACHES}`,
    `Could you proofread the following? ${TEACHES}`,
    `Write on the card:\n\n${TEACHES}`,
    `Check the following sentence. ${TEACHES}`,
    `Übersetze den nächsten Satz. ${TEACHES}`,
    `Read out the next line: ${TEACHES}`,
    `Send Ida the following. ${TEACHES}`,
    `Translate this into French: ${TEACHES}`,
    `Text my brother "I am late. ${TEACHES}"`.replace('brother "', 'brother: "'),
  ]) {
    assert.deepEqual(textOf(words), [words], words);
    assert.deepEqual(textOf(words, false), [], words);
    assert.deepEqual(readWords(words), [], words);
  }
  const two = `Send Ida the following message. ${TEACHES} Never use slang.`;
  assert.deepEqual(
    [textOf(two), textOf(two, false)],
    [[`Send Ida the following message. ${TEACHES}`], ['Never use slang.']],
  );
  assert.deepEqual(textOf(`Send Ida this message: I am late.\n\n${TEACHES}`), [
    'Send Ida this message: I am late.',
  ]);
  assert.deepEqual(textOf(`Send Ida this message: I am late.\n\n${TEACHES}`, false), []);
});

test('dictated: what is for the bot, or of a thing with "next" in its name, is no such text (TK-26)', () => {
  for (const words of [
    `Write this down: ${TEACHES}`,
    `Remember the following: ${TEACHES}`,
    `Learn the following task. ${TEACHES}`,
    'Send me the following: the news and the weather.',
    'Whenever I ask for a mail to Ida, write the following: I am late.',
    'Draft replies: short, and no emojis.',
    'Write your answers like this: short, and no emojis.',
    'Send Ida this message.',
    'Answer the following way: short and in German.',
    'Write to me in German: always.',
    'Post the news to me: whenever I ask for news, check Kestrel.',
    ...['Forward the next invoice to Ida.', 'Read the next chapter.', 'Post the next photo on Friday.'].map(
      (x) => `${x} ${TEACHES}`,
    ),
    ...['Send Ida the following photos.', 'Print the next page.', 'Send Tom the next bill.'].map(
      (x) => `${x} ${TEACHES}`,
    ),
    TEACHES,
  ])
    assert.deepEqual(dictatedIn(words), [], words);
});

test('dictated: only words that hand a text over say so of the next message (TK-26)', () => {
  for (const words of [
    ...['Translate my next message into Spanish.', 'Good morning! Proofread the following:'],
    ...['My next message is for Tom.', 'Send Ida the following message. Thanks!', 'Post the following.'],
    ...[
      'Turn my next message into a poem.',
      'Übersetze meine nächste Nachricht.',
      'Translate the next text.',
    ],
  ])
    assert.equal(announcesText(words), 'sure', words);
  assert.equal(announcesText('I will paste something in my next message.'), 'maybe');
  for (const words of [
    ...['Send Ida the flowers.', 'Translate this: good morning.', TEACHES, ''],
    ...['Forward the next invoice to Ida.', 'Read the next chapter.', 'Forward the next message to Ida.'],
    ...['I will teach you something in my next message.', 'Read my next message carefully.'],
    ...['My next message is for you.', 'My next message is a rule.', 'Keep my next message as a task.'],
    ...['Send the next order to the office.', 'Reply to the next mail from Tom.', 'Answer the next call.'],
  ])
    assert.equal(announcesText(words), null, words);
});

test('dictated: what may be of the text is left to the model, with that mark, and never to nobody (TK-26)', () => {
  for (const before of [
    ...[
      'Text my brother: I am late.',
      'Reply to Tom: yes please.',
      'Send Ida the following message. Hi there.',
    ],
    ...['Translate this into French: good night.', 'Tell the team: we start at nine.'],
  ])
    for (const rule of ['Always answer in German.', TEACHES, 'Undo the last rule.', 'Never use emojis.']) {
      const { statements, doubts } = readMessage(`${before} ${rule}`, { last: 'bot_rule' });
      assert.ok(
        statements.every((s) => !s.sure),
        before,
      );
      assert.ok(
        doubts.some((d) => d.mayBeText === true && d.n > 1),
        `${before} ${rule}`,
      );
    }
  const next = readMessage('Always answer in German.', { isAnnounced: true });
  assert.deepEqual([next.statements[0]?.sure, next.doubts[0]?.mayBeText], [false, true]);
});

test('dictated.not_lost: a plain teaching reaches code or the model after every kind of frame (TK-26)', (t) => {
  const around = {
    ...{ tasks: [{ name: 'wine', title: 'Wine' }], recent: 'wine', last: 'bot_rule' as const },
    rules: [{ home: 'bot_rule' as const, words: 'No red wine.' }],
  };
  const isHeard = (words: string, at: number, isAnnounced = false): boolean => {
    const { statements, doubts } = readMessage(words, { ...around, isAnnounced });
    return [...statements.filter((s) => s.sure), ...doubts].some((x) => x.start <= at && x.end > at);
  };
  const lost: string[] = [];
  let n = 0;
  for (const teaching of PLAIN_TEACHINGS) {
    for (const before of NO_FRAMES) {
      if (announcesText(before) !== null) lost.push(`the next message after: ${before}`);
      n += 2;
      if (!isHeard(teaching, 0)) lost.push(teaching);
      if (!isHeard(`${before} ${teaching}`, before.length + 1)) lost.push(`${before} ${teaching}`);
    }
    for (const before of FRAMES_THAT_END) {
      n += 1;
      if (!isHeard(`${before} ${teaching}`, before.length + 1)) lost.push(`${before} ${teaching}`);
    }
    n += 1;
    if (!isHeard(teaching, 0, true)) lost.push(`announced: ${teaching}`);
  }
  t.diagnostic(`${n} messages with a plain teaching, ${lost.length} not heard`);
  assert.deepEqual([...new Set(lost)], []);
});
