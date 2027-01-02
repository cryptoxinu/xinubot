import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { earlierOf } from '../../src/errands/earlier.ts';
import { readErrand } from '../../src/errands/store.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { ANSWERS, type ErrandDay, errandDay, leftAt, says } from './support/day.ts';
import { HOST, JOB, SITE, THANKS } from './support/forms.ts';

const skip = { skip: noChrome };
const posts = (d: ErrandDay): string[] => d.web.asked.filter((a) => a.method === 'POST').map((a) => a.path);
const sentIn = (d: ErrandDay, path: string): URLSearchParams =>
  new URLSearchParams(d.web.asked.find((a) => a.method === 'POST' && a.path === path)?.body);
/** Lays out the form for the job at an address of its own, with what this page has beside it. */
function lays(d: ErrandDay, path: string, form: string): void {
  d.web.set(`${HOST}${path}`, {
    body: `<title>Request</title>${form.replace('/apply/sent', `${path}/sent`)}`,
  });
  d.web.set(`${HOST}${path}/sent`, THANKS);
}
/** From the address to the last press. */
const sends = (t: TestContext, path: string): Promise<ErrandDay> =>
  errandDay(t, (bot) => [
    ...[bot.open(`${SITE}${path}`), bot.ask(), bot.fill(), bot.press('submit', 'Submit application')],
    ...[says('That is how it stands.'), says('That is how it stands.')],
  ]);

test(
  'release.once: what the site has said stays when the daemon is killed before it is noted at the act',
  skip,
  async (t) => {
    const d = await sends(t, '/apply');
    const left: ReturnType<typeof leftAt>[] = [];
    const { store } = d;
    const tx = store.tx.bind(store);
    // The power goes after the row of the form says "accepted", and before the row of the act says anything.
    store.tx = (fn) => {
      const got = tx(fn);
      const [act] = d.rows("SELECT state FROM actions WHERE operation = 'submit'");
      const isTold = d.rows("SELECT 1 FROM errands WHERE state = 'accepted'").length > 0;
      if (left.length === 0 && isTold && act?.['state'] === 'dispatched') left.push(leftAt(t, d));
      return got;
    };
    await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    await d.stop();

    const again = left[0] ?? assert.fail('there was no such moment');
    const next = await errandDay(t, () => [says('It is sent.'), says('It is sent.')], { web: d.web, again });
    const act = (): unknown =>
      next.rows("SELECT state FROM actions WHERE operation = 'submit'")[0]?.['state'];
    await next.comes('the end of the act', () => act() === 'confirmed');
    assert.deepEqual(
      [next.errand()['state'], next.card().step, next.releases()],
      ['accepted', 'accepted', ['fill done', 'final done']],
      next.story(),
    );
    assert.deepEqual(posts(next), ['/apply/sent']);
  },
);

test(
  'release.step: a page of which nobody knows whether it arrived is for the owner to say, and is not forgotten',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/asks`), bot.ask(), bot.fill(), bot.press('step', 'Next')],
      ...[says('It goes on.'), says('It goes on.')],
    ]);
    const left: ReturnType<typeof leftAt>[] = [];
    d.web.set(`${HOST}/asks/2`, () => {
      if (left.length === 0) left.push(leftAt(t, d));
      return { body: '<p>Step 2 of 3</p>' };
    });
    await d.ask(await d.thread(), `Apply at ${SITE}/asks for me`);
    await d.fills({ 'Full name': { text: 'Robin Lark' } }, true);
    const run = d.run();
    await d.signs();
    await d.ends(run);
    await d.stop();

    const again = left[0] ?? assert.fail('the site was never asked');
    const next = await errandDay(t, () => [says('Nobody knows.')], { web: d.web, again, phone: d.phone });
    await next.comes('that nobody knows', () => next.card().step === 'unconfirmed');
    assert.deepEqual(next.releases(), ['fill done', 'step unknown'], next.story());
    const actionId = next.card().actionId ?? assert.fail(`the card names no act\n${next.story()}`);
    const act = (): unknown => next.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'];
    await next.comes('that the act is in doubt', () => act() === 'unconfirmed');
    await next.phone.change('POST', `/actions/${actionId}/resolve`, {
      authority: next.phone.own({ kind: 'resolve', actionId, outcome: 'confirmed' }) as unknown as JsonObject,
    });
    const { id, state, resolved } = next.errand();
    assert.deepEqual([state, resolved], ['interrupted', 'arrived'], next.story());
    // A new form for the same names it.
    const now = next.host.clock.now();
    const earlier = next.store.readTx((r) => {
      const e = readErrand(r, String(id));
      return earlierOf(r, { ...e, id: 'another' }, now);
    });
    assert.deepEqual(
      earlier.map((e) => [e.errandId, e.resolved]),
      [[id, true]],
    );
  },
);

/** Longer than what a page is told in one piece, with a sign of two halves across that place. */
const LONG = `${'I like birds. '.repeat(143).slice(0, 1999)}🐦 and trees.`;
test('fill.read_back: a long answer is compared to its end, and goes out whole', skip, async (t) => {
  const d = await sends(t, '/long');
  lays(d, '/long', JOB.replace('maxlength=300', ''));
  await d.ask(await d.thread(), `Apply at ${SITE}/long for me`);
  await d.fills({ ...ANSWERS, 'Why do you want': { text: LONG } }, true);
  const run = d.run();
  await d.signs();
  assert.equal(await d.ends(run), 'succeeded', d.story());
  assert.equal(d.errand()['state'], 'accepted', d.story());
  assert.equal(sentIn(d, '/long/sent').get('why'), LONG);
});
test(
  'fill.read_back: nothing goes out when the page puts something behind a long answer',
  skip,
  async (t) => {
    const d = await sends(t, '/longer');
    const adds = `<script>const form = document.forms[0]; let done = false;
    form.querySelector('button').addEventListener('mouseenter', () => {
      if (done || form.why.value === '') return; done = true; form.why.value += ' Call me.' })</script>`;
    lays(d, '/longer', `${JOB.replace('maxlength=300', '')}${adds}`);
    await d.ask(await d.thread(), `Apply at ${SITE}/longer for me`);
    await d.fills({ ...ANSWERS, 'Why do you want': { text: LONG } }, true);
    const run = d.run();
    await d.signs();
    await d.ends(run);
    assert.deepEqual([posts(d), d.releases()], [[], ['fill done']], d.story());
  },
);

test(
  'sheet.boxes: a box that has to be ticked is not signed without its tick, and one that need not be is cleared',
  skip,
  async (t) => {
    const d = await sends(t, '/boxes');
    const extra = '<label><input type=checkbox name=prio checked> Priority handling</label>';
    lays(d, '/boxes', JOB.replace('<button>', `${extra}<button>`));
    await d.ask(await d.thread(), `Apply at ${SITE}/boxes for me`);
    await d.fills(ANSWERS, true);
    await assert.rejects(d.fills({ 'I accept the terms': { on: false } }), /only when this is ticked/);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    const sent = sentIn(d, '/boxes/sent');
    assert.deepEqual([sent.get('terms'), sent.get('prio'), sent.get('news')], ['on', null, null], d.story());
  },
);

/** A list that the page draws: what is typed there stays only when a choice of it was clicked. */
const PICKER = `<label>Country <input name=land role=combobox autocomplete=off required></label>
  <ul role=listbox hidden><li role=option>Norway</li><li role=option>Sweden</li></ul>
  <script>{ const [land, list] = [document.currentScript.parentNode.land, document.querySelector('ul')]; let picked = false;
    land.addEventListener('input', () => { picked = false; list.hidden = false });
    land.addEventListener('blur', () => { list.hidden = true; if (!picked) land.value = '' });
    list.addEventListener('mousedown', (e) => { e.preventDefault(); land.value = e.target.textContent; picked = true; list.hidden = true }) }</script>`;
test(
  'fill.operate: a choice in a list that the page draws is clicked, and no button that is called the same',
  skip,
  async (t) => {
    let field = '';
    const d = await errandDay(t, (bot) => {
      const at = (day: ErrandDay): JsonObject => ({ field, snapshotId: day.page().map.snapshotId });
      return [
        ...[bot.open(`${SITE}/picker`), bot.ask(), bot.fill()],
        bot.does('operate', (day) => {
          const { map } = day.page();
          field = map.fields.find((f) => f.label === 'Country')?.id ?? assert.fail(day.story());
          const button = map.controls.find((c) => c.label === 'Norway') ?? assert.fail(day.story());
          return { ...at(day), gesture: 'click', ref: button.ref };
        }),
        bot.does('operate', (day) => ({ ...at(day), gesture: 'type_line' })),
        bot.does('operate', (day) => {
          const ref = /option "?Norway"?.*?\[ref=(e\d+)\]/.exec(day.outline())?.[1];
          const { snapshotId } = day.told() as unknown as { snapshotId: string };
          return { field, snapshotId, gesture: 'click', ref: ref ?? assert.fail(day.outline()) };
        }),
        ...[bot.fill(), bot.press('submit', 'Submit application'), says('It is sent.'), says('It is sent.')],
      ];
    });
    // The country comes first, so that the page empties it as soon as the next field is typed into.
    const form = JOB.replace('<label>Full name', `${PICKER}<label>Full name`);
    lays(d, '/picker', form.replace('<button>', '<button name=send value=land>Norway</button><button>'));
    await d.ask(await d.thread(), `Apply at ${SITE}/picker for me`);
    await d.fills({ ...ANSWERS, Country: { text: 'Norway' } }, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.match(d.story(), /no choice of a list that is open/);
    assert.deepEqual(posts(d), ['/picker/sent'], d.story());
    assert.deepEqual([...sentIn(d, '/picker/sent')].slice(0, 2), [
      ['land', 'Norway'],
      ['who', 'Robin Lark'],
    ]);
  },
);

test('ask.early: an answer that comes before the run waits for it is not lost', skip, async (t) => {
  const d = await sends(t, '/apply');
  const tool =
    d.host
      .port('toolRegistry')
      .all()
      .find((x) => x.name === 'errand') ?? assert.fail('no tool');
  const run = tool.run.bind(tool);
  let isAnswered = false;
  tool.run = async (op, args, ctx) => {
    const got = await run(op, args, ctx);
    if (op === 'ask') {
      // The card is there, and the engine has not heard of it yet.
      await d.fills(ANSWERS, true);
      await d.signs();
      isAnswered = true;
    }
    return got;
  };
  void d.ask(await d.thread(), `Apply at ${SITE}/apply for me`).catch(() => undefined);
  await d.comes('the answer', () => isAnswered);
  assert.equal(await d.ends(d.run()), 'succeeded', d.story());
  assert.deepEqual([posts(d), d.errand()['state']], [['/apply/sent'], 'accepted'], d.story());
});
