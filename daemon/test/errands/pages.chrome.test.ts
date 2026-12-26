import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noChrome } from '../support/chrome-lab.ts';
import { type ErrandDay, errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const why = (d: ErrandDay): string =>
  `${JSON.stringify(d.told()).slice(0, 3000)}\n${d.lines.slice(-12).join('')}`;

test(
  'walk.more: a later page that asks for something new comes back once, and says what is new',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/asks`),
      bot.ask(),
      bot.fill(),
      bot.press('step', 'Next'),
      bot.ask(),
      bot.fill(),
      bot.press('step', 'Next'),
      bot.fill(),
      bot.press('submit', 'Submit'),
      says('It is sent.'),
    ]);
    assert.equal(await d.ask(await d.thread(), `Apply at ${SITE}/asks for me`), 'needs_owner', why(d));
    await d.fills({ 'Full name': { text: 'Robin Lark' } }, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.settled(run, 'needs_owner'), 'needs_owner', why(d));
    assert.equal(d.card().step, 'more', why(d));
    assert.deepEqual(
      d.card().gaps.map((g) => g.label),
      ['What is your salary?'],
    );
    assert.equal(d.web.hits('/asks/3'), 0, 'nothing of the new page went out');
    await d.fills({ 'What is your salary?': { text: '70000' } });
    assert.deepEqual(d.card().record?.changes, [{ what: 'What is your salary?', to: '70000' }]);
    assert.equal(d.card().record?.releases.submit, true, 'the box stays as the owner left it');
    await d.signs();
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', why(d));
    assert.equal(d.errand()['state'], 'accepted', why(d));
    assert.equal(d.web.hits('/asks/sent'), 1);
    assert.deepEqual(d.releases(), [
      'fill done',
      'step done',
      'fill done',
      'step done',
      'fill done',
      'final done',
    ]);
  },
);
