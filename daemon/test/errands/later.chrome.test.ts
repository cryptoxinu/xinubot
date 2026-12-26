import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../src/browser/service.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { browser } from '../support/browser-turns.ts';
import { ANSWERS, type ErrandDay, errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const HOUR = 60 * 60_000;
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
      x.setClock(25 * HOUR);
    }),
    says('It did not go out.'),
  ]);
  await signsFor(d, await d.thread(), '/apply');
  assert.deepEqual(posts(d), [], d.story());
  assert.deepEqual(d.releases(), ['fill done'], d.story());
});

test('term.binding: one signature lets one press out, however often the bot asks', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    bot.open(`${SITE}/quiet`),
    bot.ask(),
    bot.fill(),
    bot.press('submit', 'Submit application'),
    bot.press('submit', 'Submit application'),
    bot.fill(),
    says('Nobody knows whether it arrived.'),
  ]);
  const thread = await d.thread();
  await d.ask(thread, `Apply at ${SITE}/quiet for me`);
  await d.fills(ANSWERS, true);
  await d.signs();
  await d.comes('that nobody knows', () => d.errand()['state'] === 'unconfirmed');
  assert.deepEqual(posts(d), ['/quiet/sent'], d.story());
  assert.deepEqual(d.releases(), ['fill done', 'final unknown'], d.story());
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
    await signsFor(d, thread, '/apply');
    // What the owner has typed is kept as a draft, and is used without them only once they have approved it.
    const page = '/trackers/personal/answers';
    const { rows } = (await d.phone.call('GET', page)) as unknown as {
      rows: { id: string; rev: number; data: JsonObject }[];
    };
    for (const topic of ['full name', 'email']) {
      const row = rows.find((r) => r.data['topic'] === topic) ?? assert.fail(JSON.stringify(rows));
      assert.notEqual(row.data['status'], 'approved');
      const values = { status: 'approved', as_of: new Date().toISOString().slice(0, 10) };
      await d.phone.change('POST', `${page}/records`, {
        op: { type: 'upsert', recordId: row.id, rev: row.rev, values },
      });
    }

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
