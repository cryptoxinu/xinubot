import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { requireRoom, rulesText } from '../../src/bots/rules-text.ts';
import { DEVICE } from '../support/temp-store.ts';
import { type TeachDay, calls, decidesBy, says, teachDay } from '../support/teach-day.ts';

const RULES = 'bots/primary/corrections.md';
const rulesOf = (d: TeachDay): string => d.file(RULES) ?? '';
const day = (t: TestContext): Promise<TeachDay> =>
  teachDay(t, { chat: decidesBy((words) => (words.endsWith('?') ? null : { as: 'bot_rule' })) });
/** Says it, and gives the version of the change that it made. */
async function tell(d: TeachDay, thread: string, words: string): Promise<string> {
  assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-6).join(''));
  return d.said(thread).receipts[0]?.version ?? '';
}
const undo = (d: TeachDay, version: string): Promise<unknown> =>
  d.phone.change('POST', '/rules/primary/undo', { version });

test('rules.room: a rule that would push an older one out of the prompt is refused (BO-32)', async (t) => {
  const d = await day(t);
  const thread = await d.thread();
  const long = (n: number): string =>
    `Never write about lamp number ${n}${' or about anything that has to do with it'.repeat(9)}.`;
  // Nine of them are 3,636 characters in the prompt.
  for (let n = 10; n < 19; n += 1) await tell(d, thread, long(n));
  assert.match(rulesOf(d), /lamp number 18/);
  await tell(d, thread, long(19));
  assert.equal(
    d.said(thread).text,
    'The list of your rules for me is full, so I did not add this one. Take one out first.',
  );
  assert.doesNotMatch(rulesOf(d), /lamp number 19/);
  await tell(d, await d.thread(), 'How are you?');
  assert.match(JSON.stringify(d.chats().at(-1)), /lamp number 10 /);
});

test('rules.room: each space has its own, and what was too much before may become less', () => {
  const file = (count: number, space: string, words = 'x'.repeat(996)): string =>
    `- 09:30 [${space}] ${words} {src: msg_1; origin: owner}\n`.repeat(count);
  const full = { code: 'invalid_argument', details: { field: 'text', path: RULES, limit: 4_000 } };
  assert.doesNotThrow(() => requireRoom(RULES, file(4, 'work') + file(4, 'personal'), ''));
  assert.throws(() => requireRoom(RULES, file(5, 'work'), file(4, 'work')), full);
  assert.doesNotThrow(() => requireRoom(RULES, file(5, 'work'), file(6, 'work')));
  assert.doesNotThrow(() => requireRoom(RULES, file(9, 'work').replaceAll('owner}', 'agent}'), ''));
  const huge = file(1, 'work', 'x'.repeat(4_000));
  assert.throws(() => requireRoom(RULES, huge, ''), /is longer than/);
  // One that is there already keeps nothing else from being taken out.
  assert.doesNotThrow(() => requireRoom(RULES, huge, huge + file(1, 'work')));
  // It counts characters as the owner sees them, and a face is one of them.
  const faces = file(4, 'work', '\u{1F600}'.repeat(996));
  assert.doesNotThrow(() => requireRoom(RULES, faces, ''));
  assert.throws(() => requireRoom(RULES, file(5, 'work', '\u{1F600}'.repeat(996)), faces), full);
});

test('rules.whole: a list that was too long before there was a limit loses no rule without a word', () => {
  const lines = Array.from(
    { length: 6 },
    (_, i) => `- 09:30 [work] Rule ${i}: ${'x'.repeat(990)} {src: msg_1; origin: owner}\n`,
  );
  const view = { read: () => lines.join('') } as never;
  const text = rulesText(view, 'primary', 'work');
  for (let i = 0; i < 6; i += 1) assert.match(text, new RegExp(`Rule ${i}: `));
  assert.equal(rulesText(view, 'primary', 'personal'), '');
});

test('rules.every_way: the list is held to its length however the file is written, not only by a talk', async (t) => {
  const d = await day(t);
  const line = `- 09:30 [work] ${'x'.repeat(990)} {src: msg_1; origin: owner}\n`;
  const put = (count: number): unknown =>
    d.store.tx((tx) =>
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: RULES, text: line.repeat(count) }],
      }),
    );
  assert.doesNotThrow(() => put(4));
  assert.throws(() => put(5), { code: 'invalid_argument' });
});

test('rules.undo: a rule comes back into a list that was over its length before there was one', async (t) => {
  const d = await day(t);
  const lines = Array.from(
    { length: 6 },
    (_, i) => `- 09:30 [work] Rule ${i}: ${'x'.repeat(900)} {src: msg_1; origin: owner}\n`,
  );
  const home = d.host.port('homeRepo');
  const put = (text: string, verb: 'edit' | 'revert' = 'edit'): string =>
    d.store.tx(
      (tx) =>
        home.commitIn(tx, {
          ...{ verb, origin: 'owner', actor: { kind: 'system', job: 'test' } },
          files: [{ path: RULES, text }],
        }).changeId,
    );
  // As a list that an older version has left: the check has never seen it.
  put(lines.join(''), 'revert');
  const gone = put(lines.slice(1).join(''));
  assert.doesNotMatch(rulesOf(d), /Rule 0/);
  await home.revert(gone, { kind: 'owner', deviceId: DEVICE });
  assert.equal(rulesOf(d), lines.join(''));
  assert.throws(() => put(`${lines.join('')}${lines[0]}`), { code: 'invalid_argument' });
});

test('rules.span: a text for somebody else is not kept with the sentences around it (BO-33)', async (t) => {
  const heard: string[] = [];
  const d: TeachDay = await teachDay(t, {
    // It takes all of a message for a rule, and names no sentence.
    chat(seen) {
      const last = seen.blocks.at(-1)?.body ?? '';
      if (last.includes('tool_result')) {
        heard.push(last);
        return says('All right.');
      }
      const id = String(d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY n DESC")[0]?.['id']);
      const args: JsonObject = { messageIds: [id], as: 'bot_rule' };
      return calls('tool_call', { op: 'call', name: 'skill', operation: 'teach', args });
    },
  });
  await tell(
    d,
    await d.thread(),
    'Good morning. Translate the next sentence into Spanish. Never use slang. Thanks!',
  );
  assert.doesNotMatch(rulesOf(d), /slang/);
  assert.match(heard[0] ?? '', /which sentence of that message teaches/);
  // With nothing left out between them they are kept as one.
  await tell(d, await d.thread(), 'Short answers are best for me. Bullet points are fine.');
  assert.match(rulesOf(d), /Short answers are best for me\. Bullet points are fine/);
});

test('rules.undo: an older rule does not come back beside the newer one on its matter (BO-34)', async (t) => {
  const d = await day(t);
  const thread = await d.thread();
  await tell(d, thread, 'Always answer in German.');
  const english = await tell(d, thread, 'Answer in English from now on.');
  await tell(d, thread, 'Always answer in Spanish.');
  await assert.rejects(undo(d, english), { code: 'conflict' });
  assert.match(rulesOf(d), /Spanish/);
  assert.doesNotMatch(rulesOf(d), /German|English/);

  // The newer one can be for all bots: it has ended what this one had of its own.
  const dutch = await tell(d, thread, 'Answer in Dutch from now on.');
  await tell(d, thread, 'All of you, always answer in French.');
  assert.doesNotMatch(rulesOf(d), /Dutch/);
  await assert.rejects(undo(d, dutch), { code: 'conflict' });
  assert.doesNotMatch(rulesOf(d), /Spanish|Dutch/);
  assert.match(d.file('owner/STANDING.md') ?? '', /French/);
});

test('rules.undo: what nothing newer has ended comes back, whatever was taught since (BO-34)', async (t) => {
  const d = await day(t);
  const thread = await d.thread();
  await tell(d, thread, 'Always answer in German.');
  const english = await tell(d, thread, 'Answer in English from now on.');
  await tell(d, thread, 'Never use emojis.');
  await undo(d, english);
  assert.match(rulesOf(d), /German/);
  assert.match(rulesOf(d), /emojis/);
  assert.doesNotMatch(rulesOf(d), /English/);
});
