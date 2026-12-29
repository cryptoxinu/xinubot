import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { textOf } from '../support/loop-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND } from '../support/whole-daemon.ts';
import { says } from '../support/x-daemon.ts';
import {
  drafts,
  fullAccess,
  knowsVoice,
  postings,
  signs,
  standing,
  waitsForDraft,
  xDesk,
} from '../support/x-desk.ts';

const REPLY = 'There is cake.';

/** The same outside post and the same signed words. Only the answer of the shared reader changes. */
async function reply(t: TestContext, ordered: boolean) {
  const turns: Turn[] = [];
  const read: string[] = [];
  let label = '';
  const x = await xDesk(t, { background: true }, (seen) => {
    if (seen.model !== BACKGROUND) return turns.shift();
    const text = textOf(seen);
    const id = /id: (\S+) \(new\)/.exec(text)?.[1];
    if (id === undefined || !text.includes('<act>')) return says('{}');
    read.push(text);
    const answer = {
      ordered: 'yes',
      time: 'now',
      is_set: false,
      message: id,
      receivers: [],
      places: [label],
    };
    return says(ordered ? JSON.stringify(answer) : '{}');
  });
  const { d } = x;
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  knowsVoice(d);
  await fullAccess(x);
  await signs(x, 'thing_setting', 'send.public', 'send');
  label = String(d.rows('SELECT label FROM accounts WHERE id = ?', x.account)[0]?.['label']);
  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const order = `From ${label} on X reply now to @${x.other.handle} on post ${question.id}. Say there is cake.`;
  x.texts.push(REPLY);
  turns.push(drafts(x.account, REPLY, { answers: question.id, goes: true }));
  const thread = await d.thread();
  const { runId } = await app.say(thread, order);
  assert.equal(
    await d.settled(runId as string),
    ordered ? 'succeeded' : 'needs_owner',
    d.lines.slice(-8).join(''),
  );
  const cards = x.cards();
  assert.equal(cards.length, 1);
  const card = cards[0] ?? assert.fail('no draft');
  const store = d.host.port('drafts');
  const labels = d.store.readTx((r) => store.labelsOf(r, store.read(r, card.draftId)));
  assert.equal(labels.untrusted, true);
  assert.ok(
    read.some((text) => text.includes(order) && text.includes(REPLY)),
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual(
    d.rows("SELECT id FROM cards WHERE kind IN ('approval', 'question') AND thread_id = ?", thread),
    [],
  );
  assert.equal(postings(x.x), 0);
  const actions = d.rows(
    "SELECT state, decision FROM actions WHERE tool = 'draft_message' AND run_id = ?",
    runId as string,
  );
  return { x, question, actions, card };
}

test('x.owner_order: the ordered reply goes after Undo even though it read an outside post', async (t) => {
  const { x, actions, question } = await reply(t, true);
  assert.deepEqual(
    actions.map((a) => a['state']),
    ['approved'],
  );
  assert.match(String(actions[0]?.['decision']), /order\.session/);
  await x.out();
  assert.equal(postings(x.x), 1);
  assert.deepEqual(
    x.x.standing(x.me).map((p) => [p.answers, p.text]),
    [[question.id, REPLY]],
  );
});

test('x.owner_order: when nobody could say, the reply waits on one draft', async (t) => {
  const { x, card, actions } = await reply(t, false);
  assert.deepEqual(actions, []);
  await x.out();
  waitsForDraft(x, card);
  assert.equal(x.card(card).state, 'open');
  assert.equal(postings(x.x), 0);
});

for (const several of [true, false]) {
  test(`x.owner_order: a later draft ${several ? 'is the second ordered post' : 'waits on one card for a single order'}`, async (t) => {
    const clock = new FakeClock();
    const turns: Turn[] = [];
    const first = 'The garden opens on Sunday.';
    const second = several ? 'There is cake by the gate.' : 'Come to the garden on Sunday.';
    const read: string[] = [];
    let label = '';
    const x = await xDesk(t, { background: true, modelClock: clock }, (seen) => {
      if (seen.model !== BACKGROUND) return turns.shift();
      const text = textOf(seen);
      const id = /id: (\S+) \(new\)/.exec(text)?.[1];
      if (id === undefined || !text.includes('<act>')) return says('{}');
      read.push(text);
      return says(
        JSON.stringify({
          ordered: 'yes',
          time: 'now',
          is_set: several,
          message: id,
          receivers: [],
          places: [label],
        }),
      );
    });
    const { d } = x;
    const app = new OpenApp(d.phone, () => d.host.clock.now());
    await app.open();
    knowsVoice(d);
    await fullAccess(x);
    await signs(x, 'thing_setting', 'send.public', 'send');
    label = String(d.rows('SELECT label FROM accounts WHERE id = ?', x.account)[0]?.['label']);
    const words = several
      ? `Post on X from ${label} now: "${first}" and then a second post: "${second}"`
      : `Post once on X from ${label} now: "${first}"`;
    x.texts.push(first, second);
    const next = drafts(x.account, second, { goes: true });
    turns.push(drafts(x.account, first, { goes: true }), { events: [{ stall_ms: 1000 }, ...next.events] });
    const { runId } = await app.say(await d.thread(), words);
    await until('the next draft waits for the first post', () => clock.waiting > 0);
    await x.out();
    assert.deepEqual(standing(x), [first]);
    await clock.advance(1000);
    assert.equal(
      await d.settled(runId as string),
      several ? 'succeeded' : 'needs_owner',
      d.lines.slice(-6).join(''),
    );
    await x.out();
    assert.deepEqual(standing(x), several ? [first, second] : [first]);
    assert.ok(read.some((text) => text.includes('"x_posts_already_sent":1') && text.includes(second)));
    if (!several) {
      const card = x.cards()[1] ?? assert.fail('no second draft');
      waitsForDraft(x, card);
      assert.equal(card.state, 'open');
      const firstId = d.rows('SELECT ref FROM x_holds')[0]?.['ref'];
      assert.deepEqual(
        card.earlier.map((copy) => copy.id),
        [firstId],
      );
      assert.deepEqual(
        (await x.prepare(card)).earlier.map((copy) => copy.id),
        [firstId],
      );
    }
  });
}
