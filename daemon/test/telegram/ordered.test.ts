import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  LEE,
  type Shown,
  type TelegramDesk,
  call,
  cardOf,
  connectTelegram,
  hears,
  idOf,
  says,
  telegramDesk,
  writes,
} from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import { ownTexts } from '../support/own-texts.ts';

// R-713: a message in Telegram goes when the owner has ordered it in their open app, also one about their health or money.
// What nobody can say is one question on its card, and what they did not order waits there. Codes stay, whoever orders them.

const PRIVATE = 'The test results came back, and all is well with my heart again.';
const PLAIN = 'The table is free tonight, and the side door is open for you.';
const CODE = 'Your verification code is 482913.';

interface Lab extends TelegramDesk {
  /** The owner says it in their open app, or on a phone of which nobody knows who holds it, and the bot writes `text`. */
  bids(text: string, isOpen?: boolean): Promise<Shown>;
  now(s: Shown): Shown;
}
/** Lee has written, the owner has a voice for Lee, and their app is open. */
async function lab(t: TestContext): Promise<Lab> {
  const x = await telegramDesk(t, { background: true, spaces: ['personal', 'work'] });
  const { d } = x;
  const link = await connectTelegram(x, 'work');
  await hears(x, link, LEE, 'How are things?');
  d.store.tx((tx) => {
    const files = Object.entries(ownTexts()).map(([path, text]) => ({ path, text }));
    const actor = { kind: 'system', job: 'test' } as const;
    d.host.port('homeRepo').commitIn(tx, { verb: 'edit', files, origin: 'owner', actor });
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
       VALUES (?, 'work', 'person', 'Lee Moss', ?, 'customer', 1, 'owner', '{}', 0)`,
    ).run([`ent_${'1'.padStart(26, '0')}`, JSON.stringify([idOf(LEE)])]);
  });
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  return {
    ...x,
    now: (s) => cardOf(d, 'id = ?', s.cardId),
    async bids(text, isOpen = true) {
      x.next.length = 0;
      x.next.push(
        call('draft_message', {
          ...{ op: 'draft', channel: 'text', account: link.id, recipients: [{ handle: idOf(LEE) }] },
          ...{ brief: 'say so', intent: 'send_if_allowed' },
        }),
        ...[writes(text), says('That is done.')],
      );
      const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
      const { id } = thread as { id: string };
      const words = `Tell Lee on Telegram: ${text}`;
      const { runId } = isOpen ? await app.say(id, words) : await d.phone.send(id, words);
      // A run can wait for what it was to send.
      await d.settled(runId as string);
      return cardOf(d, 'thread_id = ?', id);
    },
  };
}
const later = (x: Lab): Promise<void> => x.d.waited(UNDO_MS + 500);

test('tg.ordered: what the owner orders goes without a card, also about their health', async (t) => {
  const x = await lab(t);
  x.order.says = 'yes';
  for (const [n, text] of [PLAIN, PRIVATE].entries()) {
    const card = await x.bids(text);
    assert.equal(card.state, 'prepared', JSON.stringify([card.notSent, card.canSend, card.flags]));
    await later(x);
    await until('it has gone', () => x.now(card).state === 'sent');
    assert.equal(x.api.taken.length, n + 1);
    assert.ok(JSON.stringify(x.api.taken.at(-1)).includes(text));
  }
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
});

test('tg.ordered: what the owner did not order waits on its card, which says why, and goes by their own Send', async (t) => {
  const x = await lab(t);
  x.order.says = 'no';
  const card = await x.bids(PRIVATE);
  await later(x);
  assert.deepEqual([x.now(card).state, x.now(card).canSend, x.api.taken], ['open', undefined, []]);
  assert.match(x.now(card).notSent ?? '', /health or money/);
  const { floor, choices, rules } = await tapSend(x.d, x.now(card));
  assert.ok(floor && choices.every((c) => c === 'once' || c === 'deny'), choices.join());
  assert.match(JSON.stringify(rules), /floor\.telegram.*floor\.health_or_money/);
  await later(x);
  await until('it has gone', () => x.now(card).state === 'sent');
  assert.equal(x.api.taken.length, 1);
});

for (const [why, answer, isOpen] of [
  ['nobody can say who spoke', 'yes', false],
  ['no model answers', null, true],
] as const)
  test(`tg.ordered: where ${why}, it is one question`, async (t) => {
    const x = await lab(t);
    x.order.says = answer;
    const card = await x.bids(PRIVATE, isOpen);
    await later(x);
    const { state, canSend, notSent = '', flags } = x.now(card);
    assert.deepEqual([state, canSend, x.api.taken], ['open', undefined, []]);
    assert.match(notSent, /health or money/, JSON.stringify(flags));
  });

test('tg.ordered: a code stays in the app, whoever orders it', async (t) => {
  const x = await lab(t);
  x.order.says = 'yes';
  const card = await x.bids(CODE);
  await later(x);
  assert.deepEqual([x.now(card).state, x.api.taken], ['open', []]);
  // On its card the code is masked, so they would have to write it there again.
  await assert.rejects(tapSend(x.d, x.now(card), CODE));
  assert.equal(x.now(card).canSend, 'copy_only');
});
