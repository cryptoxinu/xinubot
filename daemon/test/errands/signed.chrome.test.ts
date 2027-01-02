import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errandRows } from '../../src/errands/purge.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { ANSWERS, type ErrandDay, errandDay, leftAt, says } from './support/day.ts';
import { HOST, SITE, THANKS } from './support/forms.ts';

const skip = { skip: noChrome };
const change =
  (sql: string) =>
  (d: ErrandDay): void =>
    d.store.tx((t) => {
      assert.equal(t.prepare(sql).run([]).changes, 1, sql);
    });

for (const [what, before] of [
  ['a line has another value', change("UPDATE errand_lines SET value = 'Rob' WHERE value = 'Robin Lark'")],
  ['a line is gone from what was kept', change("DELETE FROM errand_lines WHERE value = 'Robin Lark'")],
  ['a line has other words', change("UPDATE errands SET plan = replace(plan, 'Robin Lark', 'Rob')")],
  [
    'it goes to somebody else',
    change(`UPDATE errands SET record = json_set(record, '$.receives[0]', 'https://other.example')`),
  ],
  [
    'the owner has stopped the sheet',
    change("UPDATE mandates SET state = 'stopped' WHERE id = (SELECT mandate_id FROM errands)"),
  ],
] as const)
  test(`term.binding: nothing goes out when, after the signature, ${what}`, skip, async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/apply`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Submit application', before),
      says('It did not go out.'),
    ]);
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.equal(d.web.hits('/apply/sent'), 0, d.story());
    assert.deepEqual(d.releases(), ['fill done'], d.story());
  });

test(
  'again.explicit: the same request goes out a second time only with "Send again", also after a purge',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => {
      const turns = (purpose: string) => [
        bot.open(`${SITE}/apply`, purpose),
        bot.ask(),
        bot.fill(),
        bot.press('submit', 'Submit application'),
        says('That is how it stands.'),
      ];
      return [...turns('Apply for the job'), ...turns('Hand in the papers')];
    });
    const thread = await d.thread();
    const asks = async (): Promise<void> => {
      assert.equal(await d.ask(thread, `Apply at ${SITE}/apply for me`), 'needs_owner', d.story());
      await d.fills(ANSWERS, true);
    };
    const signs = async (): Promise<void> => {
      const run = d.run();
      await d.signs();
      assert.equal(await d.ends(run), 'succeeded', d.story());
    };
    await asks();
    await signs();
    const first = d.errand();
    assert.equal(first['state'], 'accepted', d.story());
    assert.deepEqual(d.card().earlier, []);

    d.store.tx((x) => {
      const place = errandRows.find((p) => p.table === 'errands') ?? assert.fail('no place');
      if (typeof place.remove === 'string') return assert.fail('it is a function');
      place.remove(x, [String(first['id'])], 'tmb_1', []);
    });
    const row = d.rows('SELECT address, purpose, record, form_digest, app_key FROM errands')[0];
    assert.deepEqual(
      { ...row },
      {
        ...{ address: '', purpose: '', record: null },
        ...{ form_digest: first['form_digest'], app_key: first['app_key'] },
      },
    );
    assert.equal(d.rows('SELECT 1 FROM errand_lines').length, 0);

    await asks();
    assert.deepEqual(
      d.card().earlier.map((e) => [e.errandId, e.state]),
      [[first['id'], 'accepted']],
    );
    assert.deepEqual(
      [d.card().gaps, d.card().offer],
      [[], undefined],
      'without the tick nothing can be signed',
    );
    assert.equal(d.web.hits('/apply/sent'), 1, d.story());
    await d.fills({}, true, true);
    await signs();
    assert.equal(d.web.hits('/apply/sent'), 2, d.story());
    assert.equal(d.errand()['state'], 'accepted', d.story());
  },
);

for (const [what, path, more] of [
  ['another row', '/apply', (d: ErrandDay) => ({ for: String(d.rows('SELECT id FROM records')[0]?.['id']) })],
  ['another end of its address', '/apply?for=another', () => ({})],
] as const)
  test(`again.explicit: ${what} makes no other request of it`, skip, async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/apply`), bot.ask(), bot.fill(), bot.press('submit', 'Submit application')],
      says('It is sent.'),
      bot.open(`${SITE}${path}`, 'Another matter', more),
      ...[bot.ask(), says('It waits.')],
    ]);
    const thread = await d.thread();
    await d.ask(thread, `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    const { id, pressed_at } = d.errand();
    assert.equal(await d.ask(thread, `Apply at ${SITE}/apply for me`), 'needs_owner', d.story());
    assert.notEqual(d.errand()['id'], id, d.story());
    await d.fills(ANSWERS, true);
    assert.deepEqual(
      [d.card().earlier.map((e) => e.errandId), d.card().record?.again, d.card().offer],
      [[id], { errandId: id, at: pressed_at, ticked: false }, undefined],
      d.story(),
    );
  });

test('again.explicit: "Send again" holds for the last one that the owner knew of', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    ...[bot.open(`${SITE}/apply`), bot.ask(), bot.fill(), bot.press('submit', 'Submit application')],
    ...[says('It is sent.'), bot.open(`${SITE}/apply`), bot.ask(), bot.fill()],
    // Another one with the same request has gone out since the owner signed.
    bot.press(
      'submit',
      'Submit application',
      change("UPDATE errands SET pressed_at = pressed_at + 1 WHERE state = 'accepted'"),
    ),
    says('It did not go out.'),
  ]);
  const thread = await d.thread();
  for (const again of [undefined, true] as const) {
    await d.ask(thread, `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    if (again) await d.fills({}, true, again);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
  }
  assert.equal(d.web.hits('/apply/sent'), 1, d.story());
  assert.match(d.story(), /the same request went out before/);
});

test(
  'booking.free: a free visit takes one signature and a deposit needs a yes to the last press',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/book`, 'Book a visit'),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Reserve'),
      says('It is booked.'),
      bot.open(`${SITE}/deposit`, 'Book the other visit'),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Reserve'),
      says('It is booked.'),
    ]);
    const thread = await d.thread();
    await d.ask(thread, `Book a visit at ${SITE}/book for me`);
    await d.fills({ 'Full name': { text: 'Robin Lark' } }, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.equal(d.errand()['state'], 'accepted', d.story());
    assert.equal(d.web.hits('/book/sent'), 1);
    assert.equal(await d.ask(thread, `Book a visit at ${SITE}/deposit for me`), 'needs_owner', d.story());
    await d.fills({ 'Full name': { text: 'Robin Lark' } }, true);
    assert.equal(d.card().record?.obligation, 'payment');
    const deposit = d.run();
    await d.signs();
    await d.comes(
      'the deposit',
      () => d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length === 1,
    );
    assert.equal(d.web.hits('/deposit/sent'), 0);
    await d.approve();
    assert.equal(await d.ends(deposit), 'succeeded', d.story());
    assert.equal(d.web.hits('/deposit/sent'), 1);
  },
);

test(
  'sources.vault_absent: no line comes from the vault, and what it would fill is a question on the sheet',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/book`, 'Book a visit'),
      bot.does('plan', (x) => ({
        lines: [{ field: x.page().map.fields[0]?.id ?? '', vault: { item: 'itm_1', field: 'name' } }],
      })),
      bot.ask(),
    ]);
    assert.equal(await d.ask(await d.thread(), `Book a visit at ${SITE}/book for me`), 'needs_owner');
    assert.deepEqual(
      d.card().gaps.map((g) => g.label),
      ['Full name'],
    );
    assert.match(d.story(), /invalid_argument/);
    assert.deepEqual(d.card().record?.lines ?? [], []);
  },
);

test(
  'release.once: a daemon that is killed while the site has the form does not send it again, and says that nobody knows',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/apply`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Submit application'),
      says('It is sent.'),
    ]);
    const left: ReturnType<typeof leftAt>[] = [];
    d.web.set(`${HOST}/apply/sent`, () => {
      if (left.length === 0) left.push(leftAt(t, d));
      return THANKS;
    });
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    await d.stop();
    assert.equal(d.web.hits('/apply/sent'), 1);

    const again = left[0] ?? assert.fail('the site was never asked');
    // It would press once more, if it could.
    const next = await errandDay(
      t,
      (bot) => [bot.fill(), bot.press('submit', 'Submit application'), says('Nobody knows.')],
      { web: d.web, again },
    );
    await next.comes('that nobody knows', () => next.errand()['state'] === 'unconfirmed');
    assert.deepEqual(next.releases(), ['fill done', 'final unknown'], next.story());
    assert.equal(next.card().step, 'unconfirmed', next.story());
    assert.equal(d.web.hits('/apply/sent'), 1, next.story());
  },
);

test(
  'sheet.route: "What I sent" names a form with what became of it, and shows no line of it',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [bot.open(`${SITE}/apply`), bot.ask()]);
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const said = (await d.phone.call('GET', '/errands')) as {
      errands: Record<string, unknown>[];
      more: boolean;
    };
    assert.equal(said.more, false);
    assert.deepEqual(
      said.errands.map((e) => [e['errandId'], e['site'], e['state'], e['pressed']]),
      [[d.errand()['id'], SITE, 'waiting_owner', false]],
    );
    assert.doesNotMatch(JSON.stringify(said), /Robin Lark|I like birds/);
  },
);
