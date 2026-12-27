import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noChrome } from '../support/chrome-lab.ts';
import { ANSWERS, type ErrandDay, errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const why = (d: ErrandDay): string => d.story();
const sentTo = (d: ErrandDay, path: string): Record<string, string>[] =>
  d.web.asked
    .filter((a) => a.path === path && a.method === 'POST')
    .map((a) => Object.fromEntries(new URLSearchParams(a.body)));

test(
  'walk.one_signature: the owner fills in one sheet, ticks the box and signs, and the form goes out once',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/apply`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Submit application'),
      says('It is sent.'),
    ]);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, `Apply at ${SITE}/apply for me`), 'needs_owner', why(d));
    // Nothing was typed or sent before the signature, and the sheet says of each line what is open.
    assert.equal(d.web.hits('/apply/sent'), 0);
    const card = d.card();
    assert.equal(card.step, 'sheet');
    assert.deepEqual(
      card.gaps.map((g) => g.label),
      ['Full name', 'Email', 'Why do you want to work here?'],
    );
    assert.equal(card.offer, undefined, 'an open question leaves nothing to sign');
    await d.fills(ANSWERS, true);
    assert.deepEqual(
      d.card().record?.lines.map((l) => [l.label, l.shown, l.source.kind]),
      [
        ['Full name', 'Robin Lark', 'owner'],
        ['Email', 'robin@example.net', 'owner'],
        ['Why do you want to work here?', 'I like birds.', 'owner'],
        ['I accept the terms', 'Yes', 'terms'],
        ['Send me the newsletter', '', 'blank'],
      ],
    );
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', why(d));
    assert.deepEqual(sentTo(d, '/apply/sent'), [
      { who: 'Robin Lark', mail: 'robin@example.net', why: 'I like birds.', start: '', terms: 'on' },
    ]);
    const e = d.errand();
    assert.deepEqual([e['state'], e['reference']], ['accepted', 'AB-20417'], why(d));
    assert.deepEqual(d.releases(), ['fill done', 'final done']);
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0);
    // What was signed for it is gone, so nothing of it can be used again.
    assert.equal(
      d.rows("SELECT 1 FROM grants WHERE json_extract(subject, '$.kind') = 'errand' AND state = 'in_force'")
        .length,
      0,
    );
  },
);

test('walk.box_empty: without the tick the last press waits for a yes of its own', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    bot.open(`${SITE}/apply`),
    bot.ask(),
    bot.fill(),
    bot.press('submit', 'Submit application'),
    says('It is sent.'),
  ]);
  await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
  await d.fills(ANSWERS);
  const run = d.run();
  await d.signs();
  const asks = (): number => d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length;
  await d.comes('the question about the last press', () => asks() === 1);
  assert.equal(d.web.hits('/apply/sent'), 0);
  await d.approve();
  assert.equal(await d.ends(run), 'succeeded', why(d));
  assert.equal(sentTo(d, '/apply/sent').length, 1);
});

test(
  'instruction.proposed: a form that the owner did not name is not opened before they say so',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [bot.open(`${SITE}/apply`), bot.ask(), says('Your turn.')]);
    assert.equal(await d.ask(await d.thread(), 'Find me a job'), 'needs_owner', why(d));
    assert.equal(d.card().step, 'proposed');
    assert.equal(d.web.hits('/apply'), 0);
    await d.answers({ kind: 'start' });
    await d.comes('the sheet', () => d.card().step === 'sheet');
    assert.ok(d.web.hits('/apply') >= 1);
  },
);

for (const [name, state, count] of [
  ['quiet', 'unconfirmed', 1],
  ['login', 'unconfirmed', 1],
  ['broken', 'unconfirmed', 1],
  ['refused', 'refused_by_site', 1],
] as const)
  test(
    `outcome.site_said: after a press that ends "${name}" it is ${state}, and is sent once`,
    skip,
    async (t) => {
      const d = await errandDay(t, (bot) => [
        bot.open(`${SITE}/${name}`),
        bot.ask(),
        bot.fill(),
        bot.press('submit', 'Submit application'),
        says('That is how it stands.'),
        says('That is how it stands.'),
      ]);
      await d.ask(await d.thread(), `Apply at ${SITE}/${name} for me`);
      await d.fills(ANSWERS, true);
      const run = d.run();
      await d.signs();
      await d.ends(run);
      assert.equal(d.errand()['state'], state, why(d));
      assert.equal(sentTo(d, `/${name}/sent`).length, count);
      assert.deepEqual(d.releases(), ['fill done', state === 'unconfirmed' ? 'final unknown' : 'final done']);
    },
  );

test('fill.read_back: a field that the page changes stops the press', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    bot.open(`${SITE}/resets`),
    bot.ask(),
    bot.fill(),
    bot.press('submit', 'Submit application'),
    says('It did not go out.'),
  ]);
  await d.ask(await d.thread(), `Apply at ${SITE}/resets for me`);
  await d.fills(ANSWERS, true);
  const run = d.run();
  await d.signs();
  assert.equal(await d.ends(run), 'succeeded', why(d));
  assert.equal(d.page().map.fields.find((f) => f.label === 'Full name')?.now, 'differs');
  assert.equal(d.web.hits('/resets/sent'), 0);
  assert.deepEqual(d.releases(), ['fill done']);
  assert.equal(d.errand()['press_id'], null, 'nothing says that it was pressed');
});

test(
  'controls.class: "Continue" without a word of what follows waits, and an order is never pressed',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/unclear`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Continue'),
      says('I do not know what it does.'),
      bot.open(`${SITE}/order`, 'Order one'),
      says('The last press is yours.'),
    ]);
    const thread = await d.thread();
    // Nobody has said what it does, so there is no sheet to sign, and without one nothing is typed or pressed.
    assert.equal(await d.ask(thread, `Fill in ${SITE}/unclear for me`), 'succeeded', why(d));
    assert.match(why(d), /nobody knows which button sends page 1/);
    assert.deepEqual([d.rows('SELECT 1 FROM errands WHERE record IS NOT NULL'), d.releases()], [[], []]);
    assert.equal(d.web.hits('/unclear/sent'), 0);
    assert.equal(await d.ask(thread, `Fill in ${SITE}/order for me`), 'succeeded', why(d));
    assert.equal(d.errand()['state'], 'handed_over', why(d));
    assert.equal(d.web.hits('/order/sent'), 0);
  },
);
