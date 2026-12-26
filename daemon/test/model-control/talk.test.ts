import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAKES_ADA,
  SECOND,
  cards,
  lines,
  madeAda,
  refused,
  says,
  second,
  threadOf,
  twoModels,
} from '../support/two-models.ts';

const SET_UP = 'because it is what this space is set up with.';

test('talk: a model for this talk alone, by its name, with a button that takes it back', async (t) => {
  const d = await twoModels(t, [says('other'), says('fake'), says('fake')]);
  const [here, elsewhere] = [await d.thread(), await d.thread()];
  await d.ask(here, 'Switch to second');
  await d.ask(here, 'Hello');
  await d.ask(elsewhere, 'Hello');
  const [told] = cards(d, 'notice', here);
  assert.equal(told?.body['text'], 'This talk uses second from now on.');
  assert.deepEqual(told.body['actions'], ['undo']);
  await d.phone.answer(told.id, { action: 'undo' });
  assert.equal(lines(d, here).at(-1), `Taken back. This talk uses main, ${SET_UP}`);
  await d.ask(here, 'Hello again');
  d.script.check();
});

test('talk: a version that is said is that one, and one that nobody offers is none', async (t) => {
  const [older, newer] = ['claude-opus-5-5', 'claude-opus-5-6'];
  const d = await twoModels(
    t,
    [says('fake')],
    [
      { ...SECOND, model: newer },
      { id: 'C', label: 'Key three', slug: 'third', wire: 'openai', model: older },
    ],
  );
  const id = await d.thread();
  await d.ask(id, 'Switch to opus 6.5');
  assert.deepEqual(lines(d, id), [], 'there is none of that version');
  await d.ask(id, 'Switch to opus 5.5');
  await d.ask(id, 'Switch to opus 5.6');
  assert.deepEqual(lines(d, id), [
    `This talk uses ${older} from now on.`,
    `This talk uses ${newer} from now on.`,
  ]);
  d.script.check();
});

test('talk: asked which model answers, the daemon says it and why, without a model', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await d.ask(id, 'Which model are you using?');
  await d.ask(id, '/model second');
  await d.ask(id, 'what model do you use now?');
  assert.deepEqual(lines(d, id), [
    `This talk uses main, ${SET_UP}`,
    'This talk uses second from now on.',
    'This talk uses second, because you chose it for this talk.',
  ]);
});

test('talk: to choose shows a card with what this space may use, and a tap on it is the choice', async (t) => {
  const d = await twoModels(t, [says('other')]);
  const id = await d.thread();
  await d.ask(id, 'Change the model');
  const [card] = cards(d, 'model_picker', id);
  assert.equal(card?.body['title'], 'Which model should this talk use?');
  assert.deepEqual(
    (card.body['options'] as { label: string }[]).map((o) => o.label),
    ['main', 'second'],
  );
  const nobody = { action: 'set', ref: { provider: 'other', model: 'third' } };
  await assert.rejects(d.phone.answer(card.id, nobody), refused('invalid_argument'));
  await d.phone.answer(card.id, { action: 'set', ref: second });
  assert.equal(cards(d, 'model_picker', id)[0]?.state, 'resolved');
  await d.ask(id, 'Hello');
  d.script.check();
});

test('talk: from the card a change for everyone is shown on the same card before it holds', async (t) => {
  const d = await twoModels(t, [says('other')]);
  const id = await d.thread();
  await d.ask(id, 'Change the model');
  const [card] = cards(d, 'model_picker', id);
  await d.phone.answer(card?.id ?? '', { action: 'change_for_everyone', ref: second });
  const shown = cards(d, 'model_picker', id)[0];
  assert.deepEqual([shown?.state, shown?.body['title']], ['open', 'Use second for everyone?']);
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0);
  await d.phone.answer(card?.id ?? '', { action: 'change_for_everyone' });
  assert.equal(d.rows("SELECT 1 FROM model_choices WHERE scope_kind = 'everyone'").length, 1);
  await d.ask(await d.thread(), 'Hello');
  d.script.check();
});

test('talk: a place that is said makes a setting of it, for this chat and not for the one beside it', async (t) => {
  const model = 'some-grande-5-6';
  const d = await twoModels(t, [says('other'), says('fake')], [{ ...SECOND, model }]);
  const [here, beside] = [await d.thread(), await d.thread()];
  await d.ask(here, 'Use grande here');
  assert.deepEqual(lines(d, here), [`This talk uses ${model} from now on.`]);
  await d.ask(here, 'Hello');
  await d.ask(beside, 'Hello');
  d.script.check();
});

test('talk: to choose for everyone the card offers the models, and shows the change before it holds', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await d.ask(id, 'Change the model for everyone');
  const [card] = cards(d, 'model_picker', id);
  assert.deepEqual([card?.body['scope'], card?.body['actions']], ['everyone', ['automatic', 'set']]);
  await d.phone.answer(card?.id ?? '', { action: 'set', ref: second });
  const shown = cards(d, 'model_picker', id)[0];
  assert.deepEqual([shown?.state, shown?.body['title']], ['open', 'Use second for everyone?']);
  assert.deepEqual(d.rows('SELECT 1 FROM model_choices'), [], 'nothing holds yet');
  await d.phone.answer(card?.id ?? '', { action: 'change_for_everyone' });
  assert.equal(d.rows("SELECT 1 FROM model_choices WHERE scope_kind = 'everyone'").length, 1);
});

test('talk: for this bot, for everyone after it, and back: each has what it had', async (t) => {
  const d = await twoModels(t, [...MAKES_ADA, says('other'), says('fake')]);
  await madeAda(d);
  const [here, atAda] = [await d.thread(), await threadOf(d, 'ada')];
  await d.ask(atAda, 'Use second for yourself');
  assert.deepEqual(lines(d, atAda), ['This bot uses second from now on.']);
  const file = async (): Promise<string> =>
    (await d.phone.call('GET', '/home/file?path=bots%2Fada%2FBOT.yaml'))['text'] as string;
  const own = await file();
  assert.match(own, /second/);
  await d.ask(atAda, 'Hello');

  await d.ask(here, 'Use main for everyone');
  assert.match(JSON.stringify(cards(d, 'model_picker', here)[0]?.body['change']), /Ada: second → main/);
  await d.ask(here, 'Do it');
  assert.doesNotMatch(await file(), /second/, 'everyone means Ada too');
  await d.ask(atAda, 'And now?');
  await d.ask(here, 'Undo that');
  assert.equal(await file(), own);
  d.script.check();
});

test('talk: a choice for the bot is told as it is, and what this talk keeps beside it', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await d.ask(id, 'Switch to main for this chat');
  await d.ask(id, 'Always use second');
  await d.ask(id, 'Always use second');
  assert.deepEqual(lines(d, id), [
    'This talk uses main from now on.',
    'This bot uses second from now on. This talk keeps main.',
    'This bot uses second already. This talk keeps main.',
  ]);
});

test('talk: a yes to what has changed since shows how it would be now, and changes nothing', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await d.ask(id, 'Use second for everyone');
  await d.phone.change('POST', '/models/choice', {
    ...{ role: 'talk', scope: 'bot', id: 'primary', choice: { refs: [second], mode: 'fixed' } },
  });
  await d.ask(id, 'Yes');
  const all = cards(d, 'model_picker', id);
  assert.deepEqual(
    all.map((c) => [c.state, c.body['title']]),
    [
      ['resolved', 'Use second for everyone?'],
      ['open', 'Something has changed since. This is how it would be now:'],
    ],
  );
  assert.equal(d.rows("SELECT 1 FROM model_choices WHERE scope_kind = 'everyone'").length, 0);
  await d.ask(id, 'No');
  assert.equal(cards(d, 'model_picker', id)[1]?.state, 'resolved');
  assert.equal(lines(d, id).at(-1), 'Nothing was changed.');
});

test('talk: a yes or an undo that is about something else goes to the model', async (t) => {
  const d = await twoModels(t, [says('fake', 'Shall I?'), says('fake'), says('fake'), says('fake')]);
  const id = await d.thread();
  for (const text of ['Tell me a story', 'Yes', 'Undo that', 'Use the second door on the left'])
    await d.ask(id, text);
  assert.deepEqual(lines(d, id), []);
  d.script.check();
});

test('talk: a yes is about what the bot said last, also when the clock was put back since the card', async (t) => {
  const d = await twoModels(t, [says('fake', 'Shall I tell it to the end?'), says('fake', 'They lived on.')]);
  // No request may be older than the daemon.
  d.host.clock.set(3 * 3_600_000);
  const id = await d.thread();
  await d.ask(id, 'Use second for everyone');
  d.host.clock.set(-3_600_000);
  for (const text of ['Tell me a story', 'Yes']) await d.ask(id, text);
  assert.deepEqual(
    cards(d, 'model_picker', id).map((c) => c.state),
    ['open'],
  );
  assert.equal(d.rows("SELECT 1 FROM model_choices WHERE scope_kind = 'everyone'").length, 0);
  d.script.check();
});
