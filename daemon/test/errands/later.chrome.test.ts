import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser } from '../../src/browser/service.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { browser } from '../support/browser-turns.ts';
import { ANSWERS, type ErrandDay, errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const MINUTE = 60_000;
const posts = (d: ErrandDay): string[] => d.web.asked.filter((a) => a.method === 'POST').map((a) => a.path);
const signsFor = async (d: ErrandDay, thread: string, path: string): Promise<void> => {
  assert.equal(await d.ask(thread, `Apply at ${SITE}${path} for me`), 'needs_owner', d.story());
  await d.fills(ANSWERS, true);
  const run = d.run();
  await d.signs();
  assert.equal(await d.ends(run), 'succeeded', d.story());
};

for (const [name, path, what] of [
  ['booking.free', '/late-card', 'a field for a card appears'],
  ['booking.free', '/late-charge', 'the page speaks of a charge'],
  ['term.binding', '/late-target', 'the form goes to another site'],
  ['sheet.defaults', '/late-value', 'a field that is no line holds a value'],
  ['sheet.defaults', '/late-tick', 'a box that was cleared ticks itself again'],
  ['controls.class', '/late-word', 'the button orders'],
] as const)
  test(`${name}: nothing goes out when, after the signature, ${what}`, skip, async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}${path}`),
      bot.ask(),
      bot.fill(),
      // It presses the one button that there is, whatever stands on it now.
      bot.press('submit', path === '/late-word' ? 'Order now' : 'Submit application'),
      says('It did not go out.'),
    ]);
    await signsFor(d, await d.thread(), path);
    assert.deepEqual(posts(d), [], d.story());
    assert.deepEqual(d.releases(), ['fill done'], d.story());
    assert.equal(d.errand()['press_id'], null, d.story());
  });

test('term.binding: nothing goes out when the time of the signature is over', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    bot.open(`${SITE}/apply`),
    bot.ask(),
    bot.fill(),
    bot.press('submit', 'Submit application', (x) => {
      x.setClock(6 * MINUTE);
    }),
    says('It did not go out.'),
  ]);
  await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
  await d.fills(ANSWERS, true);
  const { rev, limit } = d.card().record ?? assert.fail('no sheet');
  const until = Date.now() + 5 * MINUTE;
  await d.answers({ kind: 'edit', rev, values: [], limit: { ...limit, until } });
  assert.equal(d.card().record?.limit.until, until);
  const run = d.run();
  await d.signs();
  assert.equal(await d.ends(run), 'succeeded', d.story());
  assert.deepEqual(posts(d), [], d.story());
  assert.deepEqual(d.releases(), ['fill done'], d.story());
});

test('term.binding: one signature lets one press out, however often the bot asks', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    bot.open(`${SITE}/refused`),
    bot.ask(),
    bot.fill(),
    bot.press('submit', 'Submit application'),
    bot.press('submit', 'Submit application'),
    says('The site did not take it.'),
  ]);
  const thread = await d.thread();
  await d.ask(thread, `Apply at ${SITE}/refused for me`);
  await d.fills(ANSWERS, true);
  const run = d.run();
  await d.signs();
  assert.equal(await d.ends(run), 'succeeded', d.story());
  assert.equal(d.errand()['state'], 'refused_by_site', d.story());
  const presses = d.story().match(/"operation":"submit"/g) ?? [];
  assert.equal(presses.length, 2, d.story());
  assert.deepEqual(posts(d), ['/refused/sent'], d.story());
  assert.deepEqual(d.releases(), ['fill done', 'final done'], d.story());
});

test(
  'fill.only_lines: the tool of the browser touches no tab that a form is filled in on',
  skip,
  async (t) => {
    let tab = '';
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/apply`),
      bot.ask(),
      bot.fill(),
      {
        get events() {
          tab = (bot.now?.host.port('browser') as Browser).tabs.all[0]?.id ?? '';
          return browser({ op: 'snapshot', tab }).events;
        },
      },
      says('I may not.'),
    ]);
    await signsFor(d, await d.thread(), '/apply');
    assert.notEqual(tab, '');
    assert.match(d.story(), /filled in by an errand/);
    assert.deepEqual(posts(d), [], d.story());
  },
);

test(
  'asks.day_d: with details that the owner has approved, one signature carries a form of three pages to its end',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/apply`), bot.ask(), bot.fill(), says('Filled in.')],
      ...[bot.open(`${SITE}/steps`), bot.ask(), bot.fill(), bot.press('step', 'Next')],
      ...[bot.fill(), bot.press('step', 'Next'), bot.fill(), bot.press('submit', 'Submit')],
      says('It is sent.'),
    ]);
    const thread = await d.thread();
    assert.equal(await d.ask(thread, `Apply at ${SITE}/apply for me`), 'needs_owner', d.story());
    await d.fills(ANSWERS, true);
    // What the owner types is a draft for the next form. "Keep" on the card makes it one that a later page may take.
    const kept = ['Full name', 'Email'].map(
      (label) => d.card().record?.lines.find((l) => l.label === label)?.field ?? assert.fail(label),
    );
    await d.answers({ kind: 'keep_answer', fields: kept });
    const first = d.run();
    await d.signs();
    assert.equal(await d.ends(first), 'succeeded', d.story());

    assert.equal(await d.ask(thread, `Apply at ${SITE}/steps for me`), 'needs_owner', d.story());
    assert.deepEqual(d.card().gaps, []);
    assert.deepEqual(
      d.card().record?.lines.map((l) => [l.label, l.shown, l.source.kind]),
      [['Full name', 'Robin Lark', 'answer']],
    );
    await d.fills({}, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual([d.errand()['state'], d.card().record?.rev], ['accepted', d.errand()['signed_rev']]);
    assert.deepEqual(posts(d), ['/steps/2', '/steps/3', '/steps/sent'], d.story());
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0);
  },
);

test(
  'release.file: a file goes out as a line of the sheet, and is written down as sent of its own',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/deck`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Submit application'),
      says('It is sent.'),
    ]);
    const thread = await d.thread();
    const words = '%PDF-1.4 an invented deck';
    const { body } = await d.phone.raw('POST', '/blobs', new TextEncoder().encode(words), {
      headers: { 'content-type': 'application/pdf' },
    });
    const { sha256: blob } = body as { sha256: string };
    const file = { type: 'attachment', blob, name: 'deck.pdf', mediaType: 'application/pdf' };
    const text = { type: 'text', text: `Apply at ${SITE}/deck for me`, inputKind: 'typed' };
    const sent = (await d.phone.change('POST', `/threads/${thread}/messages`, {
      blocks: [text, { ...file, size: words.length, inputKind: 'attached' }],
    })) as { runId: string };
    const run = sent.runId;
    assert.equal(await d.settled(run), 'needs_owner', d.story());
    await d.fills({ 'Full name': { text: 'Robin Lark' }, Deck: { file: blob } }, true);
    assert.deepEqual(d.card().record?.lines.at(-1)?.source, {
      ...{ kind: 'file', name: 'deck.pdf', sha256: blob, bytes: words.length },
    });
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual(d.releases(), ['fill done', 'file done', 'final done'], d.story());
    const [got, ...more] = d.web.asked.filter((a) => a.method === 'POST');
    assert.equal(more.length, 0);
    assert.match(got?.body ?? '', /filename="deck\.pdf"/);
    assert.ok(got?.body.includes(words));
  },
);
