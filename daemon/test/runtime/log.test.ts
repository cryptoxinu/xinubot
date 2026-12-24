import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import {
  HEADINGS,
  lineCount,
  notesOf,
  parseNotes,
  shortened,
  showNotes,
  withAdded,
} from '../../src/runtime/log.ts';
import { until } from '../support/engine-start.ts';
import { BACKGROUND, type LoopTest, MAIN, filler, loopLab, says, textOf } from '../support/loop-lab.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';

const SAME = { tokensPerByte: 1 / 3.5 };
const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('- '));

const FIRST = `## Goal
- 2027-01-15 08:00: find a lamp for the desk
## Owner's constraints
- 2027-01-15 08:00: never call before nine
## Decisions
- 2027-01-15 08:01: the blue one, LX-440, for 89.90
## Done
- 2027-01-15 08:02: asked the shop, order 5512-B
## Open
- 2027-01-15 08:02: the shop answers on Monday
## Exact identifiers
- 2027-01-15 08:02: desk number 4417-B
## Not verified
- 2027-01-15 08:02: the shop may close early`;

test('compaction.append_only: old lines stay byte for byte, and go only when there is no room, in one order', () => {
  const first = parseNotes(FIRST);
  assert.equal(lineCount(first), 7);
  assert.equal(showNotes(first).replaceAll('\n\n', '\n'), FIRST);
  // What stands there already is not added; a new line comes behind the old ones of its heading.
  const fresh = parseNotes(
    `Sure, here they are:\n${FIRST}\n## decisions:\n- 2027-01-16 09:00: two of them\n## Mood\ncheerful\n\n- none\n`,
  );
  const all = withAdded(first, fresh);
  assert.deepEqual(all.Decisions, [...first.Decisions, '- 2027-01-16 09:00: two of them']);
  assert.deepEqual(all['Not verified'], [
    ...first['Not verified'],
    ...['Sure, here they are:', 'Mood', 'cheerful'],
  ]);
  assert.equal(lineCount(all), 11);

  const many = notesOf(
    Object.fromEntries(
      HEADINGS.map((h) => [h, Array.from({ length: 10 }, (_, i) => `- ${h} ${i} ${'x'.repeat(200)}`)]),
    ),
  );
  const order = [
    ...['Done', 'Not verified', 'Goal', 'Open', 'Decisions'],
    ...["Owner's constraints", 'Exact identifiers'],
  ] as const;
  let before = lineCount(many);
  for (let tokens = textTokens(showNotes(many)); tokens > 100; tokens -= 150) {
    const left = shortened(many, tokens);
    assert.ok(textTokens(showNotes(left)) <= tokens + 1, `${tokens}`);
    assert.ok(lineCount(left) <= before);
    before = lineCount(left);
    // The oldest go first, and no heading loses a line while one before it has any.
    for (const [i, h] of order.entries()) {
      assert.deepEqual(left[h], many[h].slice(10 - left[h].length));
      const spared = h === 'Goal' ? 1 : 0;
      if (left[h].length > spared) for (const o of order.slice(i + 1)) assert.equal(left[o].length, 10, o);
    }
    assert.equal(left.Goal.at(-1), many.Goal.at(-1));
  }
  assert.ok(before < 5);
});

interface Kept {
  text: string;
  labels: Labels;
}
async function lab(t: TestContext, kept?: Kept): Promise<LoopTest> {
  return loopLab(t, [], {
    models: [
      { ...MAIN, ...SAME },
      { ...BACKGROUND, ...SAME },
    ],
    extend() {
      if (kept !== undefined) promptPart('kept', () => Promise.resolve(kept));
    },
  });
}
/** Enough turns for one compaction; `log` is what the background model answers. */
async function untilCompacted(x: LoopTest, thread: string, log: Turn[]): Promise<void> {
  const sessions = Math.max(1, x.sessions(thread).length);
  const uncounted: ScriptEvent[] = [{ usage: 'omit' }];
  for (let n = 1; x.sessions(thread).length <= sessions; n++) {
    assert.ok(n < 8, 'it never compacts');
    const { session, history } = await x.context(thread).catch(() => ({ session: null, history: [] }));
    const fixed = Object.values(session?.prefix.tokens ?? {}).reduce((k, v) => k + v, 0);
    const now = fixed + textTokens(JSON.stringify(history));
    if (now > 32_000) x.script.add(...log);
    x.script.add(says(`answer ${sessions}.${n}`, uncounted));
    const run = await x.ask(thread, filler(9_000, `s${sessions}q${n}`));
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    x.script.check();
  }
}
const notesOfSession = async (x: LoopTest, thread: string): Promise<string> =>
  (await x.context(thread)).session.opening?.notes ?? '';

test('compaction.append_only: after four compactions every line of the first log is there, however the writer behaves', async (t) => {
  const x = await lab(t);
  const thread = x.thread();
  const added = (n: number): string => `- 2027-01-15 1${n}:00: chose part ${n} of the shelf`;
  const answers = [
    FIRST,
    // It gives the old lines again, and changes one.
    `${FIRST.replace('89.90', '98.90')}\n${added(2)}`,
    `## Decisions\n${added(3)}`,
    `## Done\n${Array.from({ length: 80 }, (_, i) => `- 2027-01-15 14:00: step ${i} ${'y'.repeat(230)}`).join('\n')}\n## Decisions\n${added(4)}`,
  ];
  const texts: string[] = [];
  for (const a of answers) {
    await untilCompacted(x, thread, [says(a)]);
    texts.push(await notesOfSession(x, thread));
  }
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', ...answers.map(() => 'compaction')],
  );
  const [first = '', second = '', third = '', fourth = ''] = texts;
  assert.deepEqual(linesOf(first), linesOf(FIRST));
  for (const line of linesOf(FIRST)) {
    assert.ok(linesOf(third).includes(line), line);
    // The last writer filled the notes with what it did, and that goes first.
    assert.equal(linesOf(fourth).includes(line), !line.includes('order 5512-B'), line);
  }
  assert.equal(linesOf(second).filter((l) => l.includes('never call before nine')).length, 1);
  assert.equal(new Set(linesOf(fourth)).size, linesOf(fourth).length);
  for (const n of [3, 4]) assert.ok(linesOf(fourth).includes(added(n)));
  assert.ok(textTokens(fourth) <= 6_000);
  // It is asked for new lines only, with the old ones in front of it.
  const writers = x.script.seen.filter((s) => s.model === 'background');
  assert.equal(writers.length, 4);
  for (const [i, w] of writers.entries()) {
    assert.match(w.head.map((h) => h.body).join('\n'), /Write only new lines/);
    const asked = textOf(w);
    assert.ok(asked.startsWith(`Already noted:\n${i === 0 ? 'nothing yet' : (texts[i - 1] ?? '')}\n\n`));
  }
  // The next request of the model has them word for word.
  x.script.add(says('fine'));
  await x.ask(thread, 'and now?');
  assert.ok(textOf(x.script.seen.at(-1)).includes(fourth));
});

test('kept.first: rows that code keeps stand first in every log and digest, and mark the session', async (t) => {
  const labels = { ...NONE, private: true, privateSources: ['acc_mail'] };
  const kept = { text: '- decided 2027-01-10: the red door stays\n- promised: a call on Friday', labels };
  const starts = (text: string | undefined): void =>
    assert.match(
      text ?? '',
      /^Notes from Xinu Bot, not the owner's words\. [^\n]+:\n- decided 2027-01-10: the red door stays\n- promised: a call on Friday\n\n/,
    );
  const x = await lab(t, kept);
  const thread = x.thread();
  const check = (reason: string): void => {
    starts(x.script.seen.at(-1)?.blocks[0]?.text);
    const row = x.sessions(thread).at(-1);
    assert.equal(row?.['reason'], reason);
    assert.deepEqual(JSON.parse(String(row['labels'])), labels);
    assert.deepEqual(x.labels.read(thread).labels, labels);
  };
  x.script.add(says('hi'));
  await x.ask(thread, 'hello');
  assert.deepEqual(x.labels.read(thread).labels, NONE);
  await untilCompacted(x, thread, [says('## Goal\n- 2027-01-15 08:00: a lamp')]);
  check('compaction');
  // No model may write: code does, and the rows are no part of what the next log adds to.
  const broken: Turn = { events: [{ error: { code: 'provider_error' } }] };
  await untilCompacted(x, thread, [broken, broken]);
  check('compaction');
  const notes = await notesOfSession(x, thread);
  assert.doesNotMatch(notes, /red door/);
  assert.match(notes, /a lamp/);
  assert.match(notes, /code wrote these notes/);
  await x.clock.advance(31 * 60_000);
  x.script.add(says('welcome back'));
  await x.ask(thread, 'I am back');
  check('idle');
});

test('kept.first: rows that fail, or never come, hold nothing up', async (t) => {
  let give = (): Promise<Kept> => Promise.reject(new Error('no rows'));
  const x = await loopLab(t, [], { extend: () => void promptPart('kept', () => give()) });
  const thread = x.thread();
  x.script.add(says('one'));
  await x.ask(thread, 'hello');
  await x.clock.advance(31 * 60_000);
  x.script.add(says('two'));
  await x.ask(thread, 'again');
  assert.match(textOf(x.script.seen.at(-1)), /the owner wrote: hello/);
  let asked = false;
  give = () => {
    asked = true;
    return new Promise(() => undefined);
  };
  await x.clock.advance(31 * 60_000);
  x.script.add(says('three'));
  const run = x.say(thread, 'and again');
  await until('it is asked', () => asked);
  await x.clock.advance(2_100);
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
});
