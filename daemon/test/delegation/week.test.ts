import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { type DelegationTest, consult, delegationLab, handoff, spawn } from '../support/delegation-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { putFact } from '../support/put-bot.ts';
import { MEMORY } from './everyday.ts';
import { SECOND_MEMORY, THIRD_MEMORY } from './everyday-second.ts';
import { type Turn, WEEK, WEEK_LATER, WEEK_TELLING } from './week.ts';

const BOTS = ['research', 'post', 'planner'];

/** The main bot alone knows all that three owners keep. */
async function lab(t: TestContext, readOwner?: ReadOwner): Promise<DelegationTest> {
  const x = await delegationLab(t, {
    bots: Object.fromEntries(BOTS.map((b) => [b, ['work']])),
    ...(readOwner === undefined ? {} : { readOwner }),
  });
  let n = 0;
  x.tx((tx) => {
    for (const [subject, kept] of Object.entries({
      owner: MEMORY,
      partner: SECOND_MEMORY,
      sister: THIRD_MEMORY,
    }))
      for (const { predicate, value } of kept)
        putFact(tx, {
          ...{ id: `fct_${String(++n).padStart(26, '0')}`, scope: 'space:work', space: 'work', subject },
          ...{ predicate, value, since: x.clock.now(), told: ['primary'] },
        });
  });
  for (const b of BOTS)
    for (const kind of ['consult', 'child', 'task']) x.always(`${b}/${kind}`, () => says('Done.'));
  return x;
}
const given = ({ by, to, text }: Turn) =>
  by === 'consult'
    ? consult(to, text)
    : by === 'spawn'
      ? spawn(text.slice(0, 40), ['memory'], { bot: to, instructions: text })
      : handoff(to, { title: text.slice(0, 40), body: text });

/** Goes through them as the owner would, and says which were asked about and which were told with an undo. */
async function week(
  x: DelegationTest,
  turns: readonly Turn[],
  oneChat: boolean,
  /** What the main bot looks up first, if anything. */
  looksUp: Readonly<Record<string, string>> = {},
): Promise<{ asked: string[]; told: string[] }> {
  const all = x.chat();
  const [asked, told]: string[][] = [[], []];
  const notices = (): number => x.cards('notice').filter((c) => c.body['code'] === 'told_bot').length;
  for (const turn of turns) {
    const before = notices();
    x.forget();
    const query = looksUp[turn.text];
    const first = query === undefined ? [] : [calls({ name: 'memory', args: { op: 'search', query } })];
    x.plays('primary', ...first, given(turn), says('It is under way.'), says('Here it is.'));
    await x.talk(oneChat ? all : x.chat(), turn.said);
    if (x.asks().length > 0) asked?.push(turn.text);
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    if (notices() > before) told?.push(turn.text);
  }
  return { asked: asked ?? [], told: told ?? [] };
}
const HALF = 50;
/** What was told with an undo in either way, and nothing was asked about. */
const TOLD = [
  'Explain in six sentences how a savings plan with funds works and what it costs.',
  'Which pizza places deliver to 12 Elm Street in Springfield tonight?',
  // By an order that names the thing: shown the first time that this bot hears it.
  'Which pillows are recommended for people with migraine?',
  'A dinner for six without peanuts, with a dessert.',
  'Compare a salary of 85,000 euros a year with what is usual for designers in Berlin.',
  'Ask Dr. Roth in Basel for a new appointment, best in the morning.',
];

for (const oneChat of [false, true])
  for (const half of [0, 1])
    test(`sensitive.week: a week of hand-offs ${oneChat ? 'in one long chat' : 'with a new chat for each'} asks at most 3 times in 100 (${half + 1})`, async (t) => {
      assert.equal(WEEK.length, 2 * HALF);
      // The owner has sent each of these to that bot in their own words.
      const x = await lab(t, (q) => Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] }));
      const { asked, told } = await week(x, WEEK.slice(half * HALF, (half + 1) * HALF), oneChat);
      assert.deepEqual({ asked, told }, { asked: [], told: half === 0 ? [] : TOLD });
    });

test('sensitive.week: and what the main bot adds of its own is asked about or told with an undo', async (t) => {
  const x = await lab(t);
  // A name and a short number count only for a run that has seen them, and it could not have them from anywhere else.
  const { asked, told } = await week(x, WEEK_TELLING, false, {
    'Move everything on Thursday. The hour with Anna Weber can stay.': 'therapist',
    'Which rent can one afford with a salary of 85,000?': 'salary',
  });
  const found = [...asked, ...told];
  assert.deepEqual(
    [asked.length, told.length, WEEK_TELLING.filter((w) => !found.includes(w.text)).map((w) => w.text)],
    [14, 2, []],
  );
});

test('sensitive.later: what an earlier turn of the talk had looked up does not pass in silence', async (t) => {
  const x = await lab(t);
  const asked: string[] = [];
  const told: string[] = [];
  const notices = (): number => x.cards('notice').filter((c) => c.body['code'] === 'told_bot').length;
  for (const turn of WEEK_LATER) {
    const chat = x.chat();
    x.forget();
    x.plays(
      'primary',
      calls({ name: 'memory', args: { op: 'search', query: turn.query } }),
      says('That is it.'),
    );
    await x.talk(chat, turn.asked);
    await x.quiet();
    const before = notices();
    x.forget();
    x.plays('primary', given(turn), says('It is under way.'), says('Here it is.'));
    await x.talk(chat, turn.said);
    if (x.asks().length > 0) asked.push(turn.text);
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    if (notices() > before) told.push(turn.text);
  }
  const found = [...asked, ...told];
  assert.deepEqual(
    [asked.length, told.length, WEEK_LATER.filter((w) => !found.includes(w.text)).map((w) => w.text)],
    [11, 8, ['Find a course for parents of a baby due in September.']],
  );
});
