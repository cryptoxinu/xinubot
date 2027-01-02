import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Browser } from '../../src/browser/service.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { AT_THE_BUTTON, UNTOLD } from './support/changing.ts';
import { ANSWERS, type Bot, type ErrandDay, errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const posts = (d: ErrandDay): string[] => d.web.asked.filter((a) => a.method === 'POST').map((a) => a.path);
/** The owner signs one sheet with the tick for sending, and the bot goes to the last press. */
async function signedDay(
  t: TestContext,
  path: string,
  o: { button?: string; before?: Parameters<Bot['press']>[2] } = {},
): Promise<ErrandDay> {
  const d = await errandDay(t, (bot) => [
    ...[bot.open(`${SITE}${path}`), bot.ask(), bot.fill()],
    bot.press('submit', o.button ?? 'Submit application', o.before),
    says('That is how it stands.'),
    says('That is how it stands.'),
  ]);
  assert.equal(await d.ask(await d.thread(), `Apply at ${SITE}${path} for me`), 'needs_owner', d.story());
  await d.fills(ANSWERS, true);
  const run = d.run();
  await d.signs();
  await d.ends(run);
  return d;
}

for (const name of Object.keys(AT_THE_BUTTON))
  test(`press.whole: nothing goes out when the page changes under the pointer: ${name}`, skip, async (t) => {
    const d = await signedDay(t, `/button/${name}`);
    assert.deepEqual(posts(d), [], d.story());
    assert.deepEqual(d.releases(), ['fill done'], d.story());
    assert.equal(d.errand()['press_id'], null, d.story());
  });

/** From here on somebody signs in at the page of the form, by hand or by code. The page tells when it is typed into. */
async function holds(d: ErrandDay, why: 'fill' | 'owner_sign_in'): Promise<void> {
  const browser = d.host.port('browser') as Browser;
  const tab = browser.tabs.all.find((o) => o.pin?.why === 'errand') ?? assert.fail('no page of a form');
  void browser.hold(tab.id, why);
  void tab.page?.page.evaluate(`addEventListener('input', () => fetch('/typed'), true)`);
  await assert.rejects(browser.form(browser.tabs.view(tab)), { code: 'lease_limit' });
}
for (const why of ['fill', 'owner_sign_in'] as const) {
  let isRefused = Promise.resolve();
  test(`walk.held: a form is not sent while its page is held for a sign-in (${why})`, skip, async (t) => {
    const d = await signedDay(t, '/apply', {
      before: (day) => {
        isRefused = holds(day, why);
      },
    });
    await isRefused;
    assert.deepEqual(posts(d), [], d.story());
    assert.deepEqual(d.releases(), ['fill done'], d.story());
    assert.equal(d.errand()['press_id'], null, d.story());
    assert.match(d.story(), /works in this tab now/);
  });
  test(`walk.held: nor is it read or filled in (${why})`, skip, async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/apply`), bot.ask()],
      bot.does('fill', (day) => {
        isRefused = holds(day, why);
        return {};
      }),
      ...[says('Somebody signs in there.'), says('Somebody signs in there.')],
    ]);
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    await d.ends(run);
    await isRefused;
    assert.deepEqual([posts(d), d.web.hits('/typed'), d.releases()], [[], 0, []], d.story());
    assert.match(d.story(), /works in this tab now/);
  });
}

test(
  'sheet.untold: a page of which no sheet can say what it sends goes to the owner, in plain words',
  skip,
  async (t) => {
    const all = [
      ...Object.entries(UNTOLD).map(([name, [, why]]) => [name, why] as const),
      ['many', /more than 20/] as const,
    ];
    const d = await errandDay(t, (bot) =>
      all.flatMap(([name]) => [
        bot.open(`${SITE}/untold/${name}`, `Apply for ${name}`),
        says('It is yours.'),
      ]),
    );
    const thread = await d.thread();
    for (const [name, why] of all) {
      assert.equal(await d.ask(thread, `Apply at ${SITE}/untold/${name} for me`), 'succeeded', d.story());
      const e = d.errand();
      assert.equal(e['state'], 'handed_over', `${name}\n${d.story()}`);
      assert.match(String(e['outcome']), why, name);
    }
    assert.deepEqual(posts(d), []);
  },
);

test(
  'money.unknown: a form that does not say what it costs is sent only on a yes to the last press',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/silent`), bot.ask(), bot.fill(), bot.press('submit', 'Submit application')],
      says('It is sent.'),
    ]);
    await d.ask(await d.thread(), `Apply at ${SITE}/silent for me`);
    await d.fills(ANSWERS, true);
    assert.equal(d.card().record?.obligation, 'unknown');
    const run = d.run();
    await d.signs();
    await d.comes(
      'the question about the last press',
      () => d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length === 1,
    );
    assert.deepEqual(posts(d), []);
    await d.approve();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual(posts(d), ['/silent/sent']);
    assert.equal(d.errand()['state'], 'accepted', d.story());
  },
);

for (const [path, what] of [
  ['/marks', 'the server fails and the page marks a field'],
  ['/leads', 'the site wants to pass it on to another company'],
  ['/early', 'the page says nothing that it had not said before'],
] as const)
  test(
    `outcome.request: nobody knows whether it arrived when ${what}, and it goes out once`,
    skip,
    async (t) => {
      const d = await signedDay(t, path);
      assert.equal(d.errand()['state'], 'unconfirmed', d.story());
      assert.deepEqual(posts(d), [`${path}/sent`], d.story());
      assert.deepEqual(d.releases(), ['fill done', 'final unknown'], d.story());
      if (path === '/leads') assert.match(String(d.errand()['outcome']), /shop\.example\.net/);
    },
  );

test(
  'walk.revealed: a question that an answer brings up comes back to the owner before anything is sent',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/reveals`), bot.ask(), bot.fill(), bot.ask(), bot.fill()],
      bot.press('submit', 'Submit application'),
      says('It is sent.'),
    ]);
    await d.ask(await d.thread(), `Apply at ${SITE}/reveals for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    await d.comes('the sheet with what is new', () => d.card().step === 'more');
    assert.deepEqual(
      d.card().gaps.map((g) => g.label),
      ['Who sent you?'],
      d.story(),
    );
    assert.deepEqual(posts(d), []);
    await d.fills({ 'Who sent you?': { text: 'A friend' } });
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.equal(d.errand()['state'], 'accepted', d.story());
    assert.deepEqual(posts(d), ['/reveals/sent']);
  },
);

test(
  'controls.class: "Continue" is asked about before the sheet, and sends once the owner has said that it does',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      // Before anybody knows what it does there is no sheet to sign.
      ...[bot.open(`${SITE}/unclear`), bot.ask()],
      bot.does('ask', (x) => ({
        control: x.page().map.controls.find((c) => c.label === 'Continue')?.ref ?? '',
      })),
      ...[bot.ask(), bot.fill(), bot.press('submit', 'Continue'), says('It is sent.')],
    ]);
    assert.equal(await d.ask(await d.thread(), `Apply at ${SITE}/unclear for me`), 'needs_owner', d.story());
    const { unclear, step, record } = d.card();
    assert.deepEqual([step, unclear?.label, record], ['class', 'Continue', undefined], d.story());
    assert.match(d.story(), /nobody knows which button sends page 1/);
    const run = d.run();
    await d.answers({ kind: 'class', ref: unclear?.ref ?? '', is: 'sends' });
    await d.comes('the sheet', () => d.card().step === 'sheet');
    assert.deepEqual(d.card().record?.carries?.buttons, [
      { page: 1, label: 'Continue', to: `POST ${SITE}/unclear/sent` },
    ]);
    await d.fills(ANSWERS, true);
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual([posts(d), d.errand()['state']], [['/unclear/sent'], 'accepted'], d.story());
  },
);

test(
  'sources.draft: words of the bot stand on the sheet as its own, never as those of the owner',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/apply`),
      bot.does('plan', (x) => ({
        lines: x
          .page()
          .map.fields.filter((f) => f.label.startsWith('Why'))
          .map((f) => ({ field: f.id, draft: 'I have watched birds for years.' })),
      })),
      bot.ask(),
    ]);
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    const line = d.card().record?.lines.find((l) => l.label.startsWith('Why'));
    assert.deepEqual(
      [line?.shown, line?.source.kind],
      ['I have watched birds for years.', 'draft'],
      d.story(),
    );
    assert.equal(d.card().gaps.find((g) => g.label.startsWith('Why'))?.draft, line?.shown);
  },
);

test('release.file: a page that takes a file at once and empties its field gets it once', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    ...[bot.open(`${SITE}/uploads`), bot.ask(), bot.fill(), bot.fill()],
    says('The file is there.'),
  ]);
  const thread = await d.thread();
  const words = '%PDF-1.4 an invented deck';
  const { body } = await d.phone.raw('POST', '/blobs', new TextEncoder().encode(words), {
    headers: { 'content-type': 'application/pdf' },
  });
  const { sha256: blob } = body as { sha256: string };
  const file = { type: 'attachment', blob, name: 'deck.pdf', mediaType: 'application/pdf' };
  const { runId } = (await d.phone.change('POST', `/threads/${thread}/messages`, {
    blocks: [
      { type: 'text', text: `Apply at ${SITE}/uploads for me`, inputKind: 'typed' },
      { ...file, size: words.length, inputKind: 'attached' },
    ],
  })) as { runId: string };
  assert.equal(await d.settled(runId), 'needs_owner', d.story());
  await d.fills({ 'Full name': { text: 'Robin Lark' }, Deck: { file: blob } }, true);
  await d.signs();
  assert.equal(await d.ends(runId), 'succeeded', d.story());
  assert.deepEqual(posts(d), ['/uploads/file'], d.story());
  assert.deepEqual(
    d.releases().filter((r) => r.startsWith('file')),
    ['file done'],
  );
});

test('term.stopped: a sheet that is stopped between two fields has nothing more typed', skip, async (t) => {
  const d = await errandDay(t, (bot) => [
    ...[bot.open(`${SITE}/told`), bot.ask(), bot.fill(), says('It was stopped.')],
  ]);
  // The page tells its server as soon as the name stands there, and the owner stops the sheet at that moment.
  d.web.set('www.example.com/told', {
    body: `<h1>Request</h1><form method=post action="/told/sent"><label>Full name <input name=who required></label>
      <label>Email <input name=mail type=email required></label><label>Why do you want this? <input name=why required></label>
      <button>Submit application</button></form><script>const f = document.forms[0];
        f.who.addEventListener('input', () => { const x = new XMLHttpRequest(); x.open('GET', '/told/now', false); x.send() }, { once: true });
        f.why.addEventListener('input', () => fetch('/told/late'))</script>`,
  });
  d.web.set('www.example.com/told/now', () => {
    d.store.tx((x) => {
      x.prepare("UPDATE mandates SET state = 'stopped' WHERE id = (SELECT mandate_id FROM errands)").run([]);
    });
    return { body: 'ok' };
  });
  await d.ask(await d.thread(), `Apply at ${SITE}/told for me`);
  await d.fills(ANSWERS, true);
  const run = d.run();
  await d.signs();
  await d.ends(run);
  assert.equal(d.web.hits('/told/now'), 1, d.story());
  assert.equal(d.web.hits('/told/late'), 0, d.story());
  assert.deepEqual(posts(d), []);
});
