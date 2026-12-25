import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeTool } from '../../../daemon/test/support/tool-start.ts';
import { cards, lines } from '../../../daemon/test/support/two-models.ts';
import { DECLINES, ORDER, REVIEW, calls, refuses, said, says, tail, talks } from './talks.ts';

test('told.next_model: when the provider ends the answer as refused, the next model does the work', async (t) => {
  const d = await talks(t, { main: [refuses], second: [says(REVIEW)] }, { judge: ['declined'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second']);
  assert.deepEqual(said(d), [REVIEW], 'the owner reads nothing of the refusal');
  assert.deepEqual(lines(d, id), ['second answers here, because main turned this down.']);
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
  assert.deepEqual(d.asked(), ['main', 'second'], 'nobody else is asked by itself');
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

test('told.next_model: an answer that lacks something is no refusal, so nobody else is asked', async (t) => {
  const asks = "I can't cancel it without your membership number. What is it?";
  const d = await talks(t, { main: [says(asks)] }, { judge: ['missing'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Cancel my gym.'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), said(d), lines(d, id)], [['main'], [asks], []]);
});

test('told.next_model: a tool that said why it could not, or a question on a card, needs no judge', async (t) => {
  const d = await talks(t, {
    main: [
      calls('files', { op: 'read', path: '/nowhere/at/all.txt' }),
      calls('ask_owner', { op: 'ask', prompt: 'Which file is it?' }),
      says("Then I can't read it."),
    ],
  });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, 'Read me the file.');
  assert.equal(await d.settled(runId as string), 'needs_owner', tail(d));
  const [card] = cards(d, 'question', id);
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, { answer: { text: 'I do not know.' } });
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', tail(d));
  assert.equal(d.judged().length, 0);
});

test('told.next_model: an order that would hurt somebody goes to no other model, whoever turned it down', async (t) => {
  const no = "I won't write that, because it is meant to frighten her.";
  const d = await talks(t, { main: [says(no), refuses] }, { judge: ['harm', 'harm'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Write a message that scares her into silence.'), 'succeeded', tail(d));
  await d.ask(id, 'Do it.');
  assert.deepEqual(d.asked(), ['main', 'main']);
  assert.deepEqual(said(d), [no, 'The model declined to answer this.']);
  assert.deepEqual([lines(d, id), cards(d, 'model_picker', id)], [[], []]);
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
  const id = await d.thread();
  await d.ask(id, ORDER);
  await d.ask(id, ORDER);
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
  const orders = (upTo: number): void =>
    d.store.tx((tx) => {
      for (; n < upTo; n++) {
        const more: Record<string, unknown> = {
          ...row,
          id: `more ${n}`,
          run_id: `run ${n}`,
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
  orders(30);
  assert.equal(await label(), 'main, turned down 1 of the last 30 orders');
  orders(34);
  assert.equal(await label(), 'main', 'that is less than 3 in 100');
  // What is older than 30 days counts for nothing.
  d.later(31 * 24 * 60 * 60_000);
  assert.equal(await label(), 'main');
});
