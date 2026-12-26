import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BEHIND,
  MAKES_ADA,
  SECOND,
  cards,
  fails,
  lines,
  madeAda,
  says,
  sign,
  threadOf,
  twoModels,
} from '../support/two-models.ts';

test('journey: "use the other model for everyone": the owner sees what changes, says yes, and takes it back', async (t) => {
  const turns = [...MAKES_ADA, says('fake'), says('other'), says('fake'), says('fake')];
  const d = await twoModels(t, turns);
  await madeAda(d);
  const [here, atAda] = [await d.thread(), await threadOf(d, 'ada')];
  assert.equal(await d.ask(here, 'Hello'), 'succeeded', d.lines.slice(-6).join(''));

  assert.equal(await d.ask(here, 'Use the other model for everyone.'), 'succeeded');
  const [card] = cards(d, 'model_picker', here);
  assert.equal(card?.body['title'], 'Use second for everyone?');
  assert.deepEqual((card?.body['change'] as { lines: string[] }).lines, [
    'Chief of staff in work still has none: this space may not use it',
    'Chief of staff in personal: main → second',
    'Ada: main → second',
  ]);
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0, 'nothing holds before the yes');

  await d.ask(here, 'Yes');
  assert.equal(cards(d, 'model_picker', here)[0]?.state, 'resolved');
  assert.deepEqual(lines(d, here), ['Everyone uses second from now on.']);
  await d.ask(atAda, 'And you?');

  await d.ask(here, 'Take it back.');
  assert.deepEqual(lines(d, here).slice(1), [
    'Taken back. This talk uses main, because it is what this space is set up with.',
  ]);
  await d.ask(here, 'And now?');
  await d.ask(atAda, 'And you?');
  d.script.check();
});

test('journey: a bot that may not use the new model is shown with the one that it gets, and has that one', async (t) => {
  const d = await twoModels(
    t,
    [...MAKES_ADA, says('fake')],
    [SECOND, { id: 'C', label: 'Key three', slug: 'third', wire: 'openai', model: 'third', space: 'work' }],
  );
  await madeAda(d);
  const [atWork, atAda] = [await threadOf(d, 'primary', 'work'), await threadOf(d, 'ada')];
  await d.ask(atAda, 'Use second for yourself');
  await d.ask(atWork, 'Use third for everyone');
  const [card] = cards(d, 'model_picker', atWork);
  assert.deepEqual((card?.body['change'] as { lines: string[] }).lines, [
    'Chief of staff in work: Automatic → third',
    'Chief of staff in personal stays with main: this space may not use it',
    'Ada gets main instead: this space may not use it',
  ]);
  await d.ask(atWork, 'Yes');
  assert.equal(await d.ask(atAda, 'And you?'), 'succeeded', d.lines.slice(-6).join(''));
  d.script.check();
});

test('journey: a limit is reached in the middle of a talk, and the answer comes all the same with one honest line', async (t) => {
  const turns = [says('fake'), fails(), says('other', 'All the same.'), says('other')];
  const d = await twoModels(t, turns, [BEHIND]);
  const id = await d.thread();
  await d.ask(id, 'Hello');
  assert.deepEqual(lines(d, id), []);

  assert.equal(await d.ask(id, 'Go on'), 'succeeded', d.lines.slice(-6).join(''));
  const [answer] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1");
  assert.match(String(answer?.['blocks']), /All the same\./);
  const [line, ...more] = lines(d, id);
  assert.match(
    String(line),
    /^second answers here, because main cannot take more now\. It is back (at|on .+ at) \d\d:\d\d\.$/,
  );
  assert.deepEqual(more, []);
  await d.ask(id, 'And on');
  assert.equal(lines(d, id).length, 1, 'said once');
  d.script.check();
});

test('journey: a model for the whole space waits for the signature of the owner, and holds from then on', async (t) => {
  const d = await twoModels(t, [says('fake'), says('other')], [SECOND]);
  const id = await d.thread();
  await d.ask(id, 'Use second in this space');
  assert.equal(cards(d, 'proposal', id).length, 1);
  await d.ask(id, 'Has it changed?');
  await sign(d);
  assert.equal(cards(d, 'proposal', id)[0]?.state, 'resolved');
  await d.ask(id, 'And now?');
  d.script.check();
});
