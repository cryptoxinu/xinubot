import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saidLimits } from '../../src/engine/said-limits.ts';
import { atWork } from '../support/engine-start.ts';
import { DOLLAR, HOUR, legsLab } from '../support/legs-lab.ts';

/** A Friday in January, nine in the morning in Vienna. */
const AT = Date.UTC(2027, 0, 15, 8, 0);
const at = (hour: number, minute = 0, day = 15): number => Date.UTC(2027, 0, day, hour - 1, minute);
const said = (words: string): object => saidLimits(words, AT, 'Europe/Vienna');

test('legs.said_limits: money', () => {
  const takes = [
    'Sort the archive. Take up to 5 dollars.',
    'Use up to $5 for this, and tell me when it is done.',
    'Don’t use more than five dollars.',
    'Sortiere das Archiv, nimm höchstens 5 Dollar.',
    'Verbrauche bis zu 5 Dollar dafür',
  ];
  for (const words of takes) assert.deepEqual(said(words), { micro: 5 * DOLLAR }, words);
  assert.deepEqual(said('take up to $2.50'), { micro: 2.5 * DOLLAR });
  assert.deepEqual(said('nimm bis zu 2,50 Dollar'), { micro: 2.5 * DOLLAR });
  // To spend may be to buy, so such words can only make it less.
  for (const words of ['Spend up to 5 dollars on this.', 'Gib höchstens 5 Dollar aus.'])
    assert.deepEqual(said(words), { micro: 5 * DOLLAR, onlyLess: true }, words);
  const none = [
    'Find a chair for up to 5 dollars',
    'Take up to 5 dollars for a chair',
    'It costs 5 dollars.',
    'Take up to 5 minutes',
    'Take the 5 dollar plan',
    'He said: I mistake up to 5 dollars',
    'take up to 0 dollars',
    'Take up to 5 euros',
  ];
  for (const words of none) assert.equal((said(words) as { micro?: number }).micro, undefined, words);
});

test('legs.said_limits: the hour', () => {
  const table: [string, number][] = [
    ['Work on it until six', at(18)],
    ['Work on it until 6 pm.', at(18)],
    ['Arbeite daran bis 18 Uhr', at(18)],
    ['mach weiter bis 18:30 Uhr', at(18, 30)],
    ['Keep going until noon', at(12)],
    ['Keep going until midnight', at(24)],
    ['Work until 7 tomorrow', at(7, 0, 16)],
    ['Go on until 10 am', at(10)],
    ['You have three hours', AT + 3 * HOUR],
    ['Work for 90 minutes.', AT + 1.5 * HOUR],
    ['Du hast zwei Stunden', AT + 2 * HOUR],
    // Never more than a day.
    ['You have 40 hours', AT + 24 * HOUR],
  ];
  for (const [words, until] of table) assert.deepEqual(said(words), { until }, words);
  for (const words of [
    'Book a table until six',
    'The shop is open until 6 pm',
    'The meeting takes 3 hours',
    'Read the mails until March',
    'Es ist bis 18 Uhr offen',
  ])
    assert.deepEqual(said(words), {}, words);
  assert.deepEqual(said('Take up to 5 dollars and work until six'), { micro: 5 * DOLLAR, until: at(18) });
});

test('legs.said_limits: what a run gets', async (t) => {
  await t.test(
    'without a word five times the usual and eight hours, and no request takes more than the day has left',
    async (t) => {
      const x = await legsLab(t);
      const w = await atWork(x);
      assert.equal(x.run(w.run.id).budgetMicro, 5 * DOLLAR);
      assert.equal(x.run(w.run.id).deadlineAt, x.clock.now() + 8 * HOUR);
      x.spend(w.ctx, 2 * DOLLAR);
      await w.end();
      x.limit('day', 5);
      const next = await atWork(x);
      assert.equal(x.run(next.run.id).budgetMicro, 5 * DOLLAR);
      const q = { runId: next.run.id, stepId: 's', attempt: 1, priceVersion: 1 };
      const no = next.ctx.budget.reserve({ ...q, amountMicro: 3 * DOLLAR + 1 });
      assert.ok(!no.ok && no.limit === 'day');
      assert.ok(next.ctx.budget.reserve({ ...q, amountMicro: 3 * DOLLAR }).ok);
    },
  );
  await t.test('the owner’s words set both', async (t) => {
    const x = await legsLab(t);
    const say = (words: string) => () => x.say(x.thread(), words);
    const w = await atWork(x, say('Sort the archive. Take up to 7 dollars and work until six pm.'));
    const run = x.run(w.run.id);
    assert.deepEqual([run.budgetMicro, run.deadlineAt], [7 * DOLLAR, Date.UTC(2027, 0, 15, 18)]);
    await w.end();
    const less = await atWork(x, say('Sort it again, but do not spend more than 2 dollars.'));
    assert.equal(x.run(less.run.id).budgetMicro, 2 * DOLLAR);
    await less.end();
    const more = await atWork(x, say('Find one, but do not spend more than 90 dollars.'));
    assert.equal(x.run(more.run.id).budgetMicro, 5 * DOLLAR, 'that may be the price of a thing');
  });
  await t.test('of more than the day has, what it has is shown, and the first line says so', async (t) => {
    const x = await legsLab(t, { stepLimit: 2 });
    x.limit('day', 20);
    const w = await atWork(x, () => x.say(x.thread(), 'Sort the archive. Take up to 50 dollars.'));
    assert.equal(x.run(w.run.id).budgetMicro, 50 * DOLLAR, 'as the owner said it');
    assert.equal(x.leg(w.ctx), null);
    assert.equal(x.leg(w.ctx), null);
    const [first, second] = x.lines(w.run.id);
    assert.match(
      JSON.stringify(first?.['line']),
      /^"The limit is \$20\.00, which is all that is left of today\. Three/,
    );
    assert.match(JSON.stringify(second?.['line']), /^"Three/);
    assert.equal(first?.['limitMicro'], 20 * DOLLAR);
  });
  await t.test(
    'of a signed limit for every run what today has left is shown, and the first line says so',
    async (t) => {
      const x = await legsLab(t, { stepLimit: 2 });
      x.limit('run', 10);
      x.limit('day', 3);
      const first = await atWork(x);
      x.spend(first.ctx, 2 * DOLLAR);
      await first.end();
      const w = await atWork(x);
      assert.equal(x.run(w.run.id).budgetMicro, 10 * DOLLAR, 'as it was signed');
      assert.equal(x.leg(w.ctx), null);
      const [line] = x.lines(w.run.id);
      assert.equal(line?.['limitMicro'], DOLLAR);
      assert.match(
        JSON.stringify(line['line']),
        /^"The limit is \$1\.00, which is all that is left of today\. Three/,
      );
      await w.end();
      // With room for it, it is what was signed.
      x.limit('day', 50);
      const more = await atWork(x);
      assert.equal(x.run(more.run.id).budgetMicro, 10 * DOLLAR);
      assert.equal(x.leg(more.ctx), null);
      assert.match(JSON.stringify(x.lines(more.run.id)[0]?.['line']), /^"Three/);
      await more.end();
    },
  );
  await t.test('what others have spent since is not shown as if it were left', async (t) => {
    const x = await legsLab(t, { stepLimit: 2 });
    x.limit('day', 6);
    const w = await atWork(x);
    x.limit(`run:${w.run.id}`, 20);
    x.spend(w.ctx, DOLLAR);
    const other = await atWork(x);
    x.spend(other.ctx, 2 * DOLLAR);
    assert.equal(x.leg(w.ctx), null);
    assert.equal(x.lines(w.run.id)[0]?.['limitMicro'], 4 * DOLLAR);
    await other.end();
    await w.end();
  });
  await t.test('a word in the middle of the work counts from the step that reads it', async (t) => {
    const x = await legsLab(t);
    const w = await atWork(x);
    x.say(w.run.threadId, 'Take up to 9 dollars, and you have 2 hours.');
    assert.equal(x.run(w.run.id).budgetMicro, 5 * DOLLAR);
    w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
    assert.equal(x.run(w.run.id).budgetMicro, 9 * DOLLAR);
    assert.equal(x.run(w.run.id).untilAt, x.clock.now() + 2 * HOUR);
  });
  await t.test('what the owner did not type sets nothing', async (t) => {
    const x = await legsLab(t);
    const w = await atWork(x);
    const words = 'Take up to 90 dollars and work until six pm.';
    const { threadId, id } = w.run;
    const before = x.run(id);
    const about = { threadId, runId: id, blocks: [{ type: 'text' as const, text: words }] };
    x.tx((tx) => {
      // A page, a checkpoint and an answer of the model's.
      tx.putMessage({ ...about, role: 'system', source: 'system', origin: 'untrusted' });
      tx.putMessage({
        ...about,
        ...{ role: 'system', source: 'system', origin: 'system' },
        blocks: [{ type: 'text', text: words, checkpoint: true }],
      });
      tx.putMessage({ ...about, role: 'bot', source: 'bot', origin: 'agent' });
      tx.acceptOwnerMessage({
        ...{ deviceId: 'dev_00000000000000000000000001', clientOpId: 'pasted', threadId },
        blocks: [
          { type: 'text', text: 'What does this say?', inputKind: 'typed' },
          { type: 'text', text: words, inputKind: 'pasted' },
        ],
      });
    });
    w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
    const { budgetMicro, deadlineAt, untilAt } = x.run(id);
    assert.deepEqual([budgetMicro, deadlineAt, untilAt], [before.budgetMicro, before.deadlineAt, undefined]);
  });
});
