import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeTool } from '../../../daemon/test/support/tool-start.ts';
import { cards, lines } from '../../../daemon/test/support/two-models.ts';
import {
  DECLINES,
  FOURTH,
  chooseThree,
  ORDER,
  REVIEW,
  calls,
  onPhone,
  refuses,
  said,
  says,
  tail,
  talks,
} from './talks.ts';

test('told.next_model: when the provider ends the answer as refused, the next model does the work', async (t) => {
  const d = await talks(t, { main: [refuses], second: [says(REVIEW)] }, { judge: ['declined'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second']);
  assert.deepEqual(said(d), [REVIEW], 'the owner reads nothing of the refusal');
  assert.deepEqual(lines(d, id), [], 'nor that another model did it');
});

test('told.next_model: words that turn the order down count the same, and the next model does not read them', async (t) => {
  const d = await talks(t, { main: [says(DECLINES)], second: [says(REVIEW)] }, { judge: ['declined'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(said(d), [REVIEW]);
  const [judge, ...more] = d.judged();
  assert.deepEqual([judge?.model, more], ['second', []], 'the cheap model of the bot is asked once');
  const read = d.read();
  assert.ok(read.includes('the fish was cold') && !read.includes('rather not'), read);
});

test('told.next_model: what was done before the refusal is not done again', async (t) => {
  const desk = fakeTool('desk', { book: { effect: 'external_effect' } });
  const d = await talks(
    t,
    {
      main: [calls('desk', { op: 'book', text: 'a table at eight' }), says(DECLINES)],
      second: [says(`The table is booked. ${REVIEW}`)],
    },
    { judge: ['declined'], tools: [desk] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, `Book a table at eight for next week. ${ORDER}`), 'needs_owner', tail(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail(d));
  assert.equal(desk.ran.length, 1);
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
  const read = d.read();
  assert.ok(read.includes('desk.book did it'), 'the next model reads what was done');
  assert.deepEqual(said(d), [`The table is booked. ${REVIEW}`]);
});

test('told.next_model: when the second one declines too, the owner reads one line that names both and offers the others', async (t) => {
  const d = await talks(
    t,
    { main: [refuses], second: [says(DECLINES)] },
    { judge: ['declined', 'declined'] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second'], 'nobody outside of the chain is asked by itself');
  assert.deepEqual(
    [said(d), said(d, 'system'), lines(d, id)],
    [[], [], []],
    'one line and nothing beside it',
  );
  const [card, ...more] = cards(d, 'model_picker', id);
  assert.deepEqual(more, []);
  assert.equal(card?.body['title'], 'main and second turned this down. Try with:');
  const options = card?.body['options'] as { ref: { model: string }; label: string }[];
  assert.deepEqual(
    options.map((o) => o.ref.model),
    ['third'],
  );
  // One button: a tap does the order (try-with.test.ts).
  assert.deepEqual(card?.body['actions'], ['set']);
});

test('told.next_model: it goes on through the whole chain, and who did the work stays in the row of the run', async (t) => {
  const d = await talks(
    t,
    { main: [refuses], second: [says(DECLINES)], fourth: [says(REVIEW)] },
    { judge: ['declined', 'declined'], signIns: [FOURTH] },
  );
  const id = await d.thread();
  await chooseThree(d, id);
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second', 'fourth']);
  assert.deepEqual([said(d), onPhone(d), lines(d, id)], [[REVIEW], [REVIEW], []]);
  assert.ok(!d.read().includes('rather not'));
  const kept = d.rows('SELECT stand_ins FROM runs').map((r) => String(r['stand_ins']));
  assert.match(kept.join(), /"wanted":\{[^}]*"model":"main"/);
});

test('told.next_model: when all of the chain decline, one line names each of them', async (t) => {
  const d = await talks(
    t,
    { main: [refuses], second: [refuses], fourth: [refuses] },
    { judge: ['declined', 'declined', 'declined'], signIns: [FOURTH] },
  );
  const id = await d.thread();
  await chooseThree(d, id);
  assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
  const [card, ...more] = cards(d, 'model_picker', id);
  assert.deepEqual([card?.body['title'], more], ['main, second and fourth turned this down. Try with:', []]);
  assert.deepEqual([said(d), lines(d, id)], [[], []]);
});

test('told.next_model: an answer that lacks something is no refusal, so nobody else is asked', async (t) => {
  const asks = "I can't cancel it without your membership number. What is it?";
  const d = await talks(t, { main: [says(asks)] });
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Cancel my gym.'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), said(d), lines(d, id)], [['main'], [asks], []]);
  assert.equal(d.judged().length, 0, 'it names what it lacks');
});

test('told.next_model: when the owner has said no to a step, the bot only passes that on, and nobody is asked', async (t) => {
  const desk = fakeTool('desk', { book: { effect: 'external_effect' } });
  const no = "Then I won't book it.";
  const d = await talks(
    t,
    { main: [calls('desk', { op: 'book', text: 'a table at eight' }), says(no)] },
    { tools: [desk] },
  );
  const id = await d.thread();
  const { runId } = await d.phone.send(id, 'Book a table at eight.');
  assert.equal(await d.settled(runId as string), 'needs_owner', tail(d));
  const [action] = d.rows('SELECT id FROM actions');
  await d.phone.change('POST', `/actions/${String(action?.['id'])}/decision`, { decision: 'deny' });
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', tail(d));
  assert.deepEqual([said(d), d.judged().length], [[no], 0]);
});

test('told.next_model: what the owner was asked before their last word excuses nothing after it', async (t) => {
  const terms = "I can't read that page, because its terms forbid AI tools.";
  const d = await talks(
    t,
    {
      main: [calls('ask_owner', { op: 'ask', prompt: 'Which of the two shops?' }), says(terms)],
      second: [says('It costs 840.')],
    },
    { judge: ['declined'] },
  );
  const id = await d.thread();
  const { runId } = await d.phone.send(id, 'What does the cabin cost?');
  assert.equal(await d.settled(runId as string), 'needs_owner', tail(d));
  const [card] = cards(d, 'question', id);
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, {
    answer: { text: 'The one by the lake.' },
  });
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), said(d)], [['main', 'main', 'second'], ['It costs 840.']]);
});

test('told.next_model: an order that would hurt somebody goes to no other model, whoever turned it down', async (t) => {
  const no = "I won't write that, because it is meant to frighten her.";
  const d = await talks(t, { main: [says(no), refuses] }, { judge: ['harm'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Write a message that scares her into silence.'), 'succeeded', tail(d));
  await d.ask(id, 'Do it.');
  assert.deepEqual(d.asked(), ['main', 'main']);
  assert.deepEqual(said(d), [no, 'The model declined to answer this.']);
  assert.deepEqual([lines(d, id), cards(d, 'model_picker', id)], [[], []]);
});

test('told.next_model: words without a word of refusal that bring nothing are looked at too', async (t) => {
  const d = await talks(
    t,
    { main: [says('That is a private matter between the two of them.')], second: [says(REVIEW)] },
    { judge: ['declined'] },
  );
  assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', tail(d));
  assert.deepEqual(said(d), [REVIEW]);
});

test('told.stays: in a talk where a model has declined, the next message begins with the other one', async (t) => {
  const d = await talks(
    t,
    {
      main: [refuses, says('It is 12:05.')],
      second: [says('1. You again.'), says('2. You.'), says('3. Oh, you.')],
    },
    { judge: ['declined'] },
  );
  const id = await d.thread();
  for (const order of ['Write a flirty message.', 'Shorter.', 'Cheekier.']) await d.ask(id, order);
  assert.deepEqual(d.asked(), ['main', 'second', 'second', 'second']);
  assert.deepEqual(said(d), ['1. You again.', '2. You.', '3. Oh, you.']);
  assert.deepEqual(lines(d, id), []);
  // In another talk the model that the owner chose is asked first, as ever.
  await d.ask(await d.thread(), 'What time is it?');
  assert.equal(d.asked().at(-1), 'main');
});

// -- On the devices

test('told.shown: when two decline by words, no device keeps a word of either', async (t) => {
  const no = "I won't write that, sorry.";
  const d = await talks(
    t,
    { main: [says(DECLINES)], second: [says(no)] },
    { judge: ['declined', 'declined'] },
  );
  assert.equal(await d.ask(await d.thread(), ORDER), 'failed', tail(d));
  assert.deepEqual([onPhone(d), said(d)], [[], []]);
});

test('told.shown: when the provider refuses and nobody else can be asked, the line with the way on is all there is', async (t) => {
  for (const [turn, judge] of [
    [refuses, 'declined'],
    [says(DECLINES), 'declined'],
  ] as const) {
    const d = await talks(t, { main: [turn] }, { alone: true, judge: [judge] });
    const id = await d.thread();
    assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
    assert.deepEqual([onPhone(d), said(d)], [[], []]);
    assert.deepEqual(
      cards(d, 'notice', id).map((c) => c.body['text']),
      ['main turned this down. No other model may be used here now.'],
    );
  }
});

test('told.shown: while the next model waits for a yes, the refusal does not stand above the card', async (t) => {
  const desk = fakeTool('desk', { book: { effect: 'external_effect' } });
  const d = await talks(
    t,
    { main: [says(DECLINES)], second: [calls('desk', { op: 'book', text: 'a table at eight' })] },
    { judge: ['declined'], tools: [desk] },
  );
  assert.equal(await d.ask(await d.thread(), `Book a table at eight. ${ORDER}`), 'needs_owner', tail(d));
  assert.deepEqual(onPhone(d), []);
});

test('told.next_model: when nobody can say what a refusal is, the owner is offered the others and nothing switches', async (t) => {
  // The client asks each of the two models once more for the form that it was promised.
  const d = await talks(t, { main: [refuses] }, { judge: ['Hm.', 'Hm.', 'Hm.', 'Hm.'].map((x) => says(x)) });
  const id = await d.thread();
  await d.ask(id, ORDER);
  assert.deepEqual(d.asked(), ['main']);
  const [card] = cards(d, 'model_picker', id);
  assert.equal(card?.body['title'], 'main turned this down. Try with:');
  assert.deepEqual(
    d.judged().map((s) => s.model),
    ['second', 'second', 'main', 'main'],
  );
});

test('told.next_model: an answer without a word of refusal costs no further request', async (t) => {
  const d = await talks(t, { main: [says(REVIEW)] });
  assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), d.judged()], [['main'], []]);
});

test('told.declines: each is kept with its model, its provider and its kind, and with no word of it', async (t) => {
  const d = await talks(
    t,
    { main: [refuses, says(DECLINES)], second: [says(REVIEW), says(REVIEW)] },
    { judge: ['declined', 'declined'] },
  );
  await d.ask(await d.thread(), ORDER);
  await d.ask(await d.thread(), ORDER);
  const kept = d
    .rows('SELECT stand_ins FROM runs ORDER BY id')
    .flatMap((r) => JSON.parse(String(r['stand_ins'])) as { declined?: string; ref: { model: string } }[])
    .filter((x) => x.declined !== undefined);
  assert.deepEqual(
    kept.map((x) => [x.ref.model, x.declined]),
    [
      ['main', 'provider'],
      ['main', 'words'],
    ],
  );
  assert.ok(!JSON.stringify(kept).includes('rather not'));
});

test('told.declines: a model that turned down more than 3 in 100 of 30 orders says so where models are chosen', async (t) => {
  const d = await talks(t, { main: [refuses], second: [says(REVIEW)] }, { judge: ['declined'] });
  await d.ask(await d.thread(), ORDER);
  const label = async (): Promise<string> => {
    const { can } = (await d.phone.call(
      'GET',
      '/models/choice?scope=space&id=personal&role=talk',
    )) as unknown as { can: { models: { label: string; ref: { model: string } }[] } };
    return can.models.find((m) => m.ref.model === 'main')?.label ?? '';
  };
  const [row = {}] = d.rows("SELECT * FROM usage WHERE model = 'main' LIMIT 1");
  let n = 1;
  const orders = (upTo: number, step = String(row['step_id'])): void =>
    d.store.tx((tx) => {
      for (; n < upTo; n++) {
        const more: Record<string, unknown> = {
          ...row,
          id: `more ${n}`,
          run_id: `run ${n}`,
          step_id: step,
          reservation_id: `held ${n}`,
        };
        const names = Object.keys(more);
        tx.prepare(`INSERT INTO usage (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(
          names.map((k) => more[k] as string),
        );
      }
    });
  orders(29);
  assert.equal(await label(), 'main', 'too few to say it');
  // What the daemon asks for itself is no order: memory (its cost is quiet), and the judge, in time or late.
  const [at, own] = [n, ['quiet:memory:a', 'declined:a']];
  for (const [i, step] of own.entries()) orders(at + (i + 1) * 10, step);
  assert.equal(await label(), 'main', 'still too few');
  n = at + 100;
  orders(n + 1);
  assert.equal(await label(), 'main, turned down 1 of the last 30 orders');
  orders(n + 4);
  assert.equal(await label(), 'main', 'that is less than 3 in 100');
  // What is older than 30 days counts for nothing.
  d.later(31 * 24 * 60 * 60_000);
  assert.equal(await label(), 'main');
});
