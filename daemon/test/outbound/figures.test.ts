import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardRecord, JsonObject } from '@xinu/proto';
import { actOnAnswer } from '../../src/gateway/asked.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import { trackersModule } from '../../src/trackers/module.ts';
import { findRow } from '../../src/trackers/rows.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import type { Draft } from '../../src/voices/types.ts';
import { DEVICE } from '../support/temp-store.ts';
import { MIRA, type OutboundTest, UNDO_MS, outboundStart } from '../support/outbound-start.ts';
import { shippedTracker } from '../trackers/support/lab.ts';

const AT = { space: 'work', slug: 'company-metrics' };
const RIGHT = 'Our revenue was €3.9m as of 30 November 2026, and the plan comes tomorrow.';
const WRONG = RIGHT.replace('3.9', '4.1');
const NOVEMBER = { metric: 'revenue', period: 'November 2026', value: 3.9, unit: 'EUR m' };
const APPROVED = { ...NOVEMBER, status: 'approved', as_of: '2026-11-30' };

interface Lab extends OutboundTest {
  byHand(values: Values, id?: string): Promise<string>;
  /** A mail with the figure of November, which the writer was given. */
  figure(text?: string): Promise<Draft>;
  /** Whether the card says that a figure is open, and what it says of it. */
  open(d: Draft): string | null;
}
async function lab(t: Parameters<typeof outboundStart>[0]): Promise<Lab> {
  const x = (await outboundStart(t, { modules: [trackersModule()] })) as Lab;
  const isReady = async (): Promise<void> => {
    assert.equal(await x.h.need('trackers'), 'ready', x.f.lines.slice(-5).join('\n'));
  };
  await isReady();
  x.put(shippedTracker(AT.space, AT.slug));
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
    // A module that is no part of the core has its turn somewhere in the first minute.
    assert.equal(await x.h.need('voices'), 'ready');
  };
  x.byHand = async (values, id) => {
    const rev = id === undefined ? 0 : (x.store.readTx((r) => findRow(r, id))?.rev ?? 0);
    const op: JsonObject = { type: 'upsert', values, ...(id === undefined ? {} : { recordId: id, rev }) };
    const done = await x.route('POST /trackers/{space}/{slug}/records', AT, { clientOpId: 'op', op });
    return textOf(done['id']);
  };
  x.figure = async (text = RIGHT) => {
    x.writes(text);
    return x.draft({
      ...{ channel: 'mail', brief: 'say what the revenue was, and that the plan comes', subject: 'plan' },
      recipients: [{ handle: MIRA, kind: 'to' }],
    });
  };
  x.open = (d) => {
    const { flags, notes } = x.card(d).body;
    return flags.includes('claim_open') ? (notes?.find((n) => n.flag === 'claim_open')?.text ?? '') : null;
  };
  return x;
}

test('metrics.claims: a draft with the approved figure goes, and an edit to another one says so before anybody signs', async (t) => {
  const x = await lab(t);
  const row = await x.byHand(APPROVED);
  const d = await x.figure();
  assert.equal(x.open(d), null);
  assert.match(x.wrote().user + x.wrote().system, /3\.9/, 'the writer was given it');
  assert.deepEqual(
    x.now(d).claims.map((c) => (c as JsonObject)['recordId']),
    [row],
  );

  const wrong = await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: WRONG });
  assert.match(x.open(wrong) ?? '', /€4\.1m is not the approved figure.*Approved: revenue 3\.9 EUR m/);
  assert.equal(x.card(wrong).body.grantMaySend, false);
  const right = await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: `${RIGHT} See you there.` });
  assert.equal(x.open(right), null);
  await x.send(right);
  assert.deepEqual([x.states(d)[0], x.service.done.length], ['sent', 1]);

  // What the owner has seen as open and signs is theirs to say.
  const own = await x.figure(WRONG);
  assert.match(x.open(own) ?? '', /4\.1/);
  await x.send(own);
  assert.deepEqual([x.states(own)[0], x.service.done.length], ['sent', 2]);
});

test('metrics.period: a figure whose time nobody can place is open, so no standing yes sends it', async (t) => {
  const x = await lab(t);
  await x.byHand(APPROVED);
  for (const when of ['year to date', 'over the last two quarters', 'last fiscal year']) {
    const d = await x.figure(RIGHT.replace('as of 30 November 2026', when));
    assert.match(x.open(d) ?? '', /3\.9m/, when);
    assert.equal(x.card(d).body.grantMaySend, false, when);
  }
});

test('metrics.changed: a figure that changes after the signature takes the send back, and the card says it', async (t) => {
  const x = await lab(t);
  const row = await x.byHand(APPROVED);
  const d = await x.figure();
  const idle = await x.figure();
  const p = await x.prepare(d);
  x.sign(p);
  await x.wait(UNDO_MS / 2);
  await x.byHand({ value: 4.1 }, row);
  await x.wait(1);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  for (const one of [d, idle]) assert.match(x.open(one) ?? '', /Approved: revenue 4\.1 EUR m/);
  await x.wait(UNDO_MS * 2);
  assert.equal(x.service.done.length, 0);

  // Put right it goes, with a new signature.
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: WRONG });
  assert.equal(x.open(d), null);
  await x.send(d);
  assert.equal(x.states(d)[0], 'sent');
});

test('metrics.changed: what the owner signed as open still goes when the figure changes again', async (t) => {
  const x = await lab(t);
  await x.byHand({ ...NOVEMBER, status: 'draft' });
  const d = await x.figure();
  assert.match(x.open(d) ?? '', /revenue €3\.9m has no approved figure behind it/);
  const [question, ...more] = x.openCards('question');
  const prompt = question?.body['prompt'];
  assert.ok(typeof prompt === 'string');
  assert.match(prompt, /revenue.*30 November 2026/);
  assert.deepEqual(more, []);
  assert.equal(x.card(d).body.grantMaySend, false);
  assert.equal(x.service.done.length, 0);
  const p = await x.prepare(d);
  x.sign(p);
  await x.wait(UNDO_MS / 2);
  await x.byHand({ ...APPROVED, metric: 'customers', value: 12, unit: 'customers' });
  await x.wait(UNDO_MS);
  assert.deepEqual([x.states(d)[0], x.service.done.length], ['sent', 1]);
});

for (const [how, spoil] of [
  // No event says so, as with a database that was put right by hand.
  [
    'without a word of it',
    (x: Lab, row: string) =>
      x.tx((tx) =>
        tx.prepare(`UPDATE records SET data = json_set(data, '$.status', 'draft') WHERE id = ?`).run([row]),
      ),
  ],
  // The tracker cannot be read when the message is about to leave.
  [
    'by a tracker that cannot be read',
    (x: Lab) =>
      x.tx((tx) => tx.prepare("UPDATE collections SET schema = '{}' WHERE slug = ?").run([AT.slug])),
  ],
] as const)
  test(`metrics.dispatch: a figure that is gone ${how} is held at the last look`, async (t) => {
    const x = await lab(t);
    const row = await x.byHand(APPROVED);
    const d = await x.figure();
    const p = await x.prepare(d);
    x.sign(p);
    await x.wait(UNDO_MS / 2);
    spoil(x, row);
    await x.wait(UNDO_MS);
    await x.wait(1);
    assert.equal(x.service.done.length, 0);
    assert.notEqual(x.open(d), null);
    assert.equal(x.states(d, p.actionId)[0], 'open');
    await x.wait(60 * 60_000);
    assert.equal(x.service.done.length, 0, 'and it does not go later either');
  });

test('metrics.restart: a figure that was changed while the send waited over a stop is seen at the start', async (t) => {
  const x = await lab(t);
  const row = await x.byHand(APPROVED);
  const d = await x.figure();
  const p = await x.prepare(d);
  x.sign(p);
  await x.wait(UNDO_MS / 2);
  x.tx((tx) =>
    tx.prepare(`UPDATE records SET data = json_set(data, '$.value', 4.1) WHERE id = ?`).run([row]),
  );
  await x.crash();
  await x.wait(1);
  assert.match(x.open(d) ?? '', /3\.9/);
  assert.equal(x.states(d, p.actionId)[1], 'superseded');
  await x.wait(60_000);
  assert.equal(x.service.done.length, 0);
});

/** The owner chooses this on the only open question. */
function answers(x: Lab, option: string): void {
  const [question, ...more] = x.openCards('question');
  assert.ok(question !== undefined && more.length === 0);
  x.tx((tx) => {
    const card = visibleCard(tx, question.id, DEVICE) as CardRecord & { body: JsonObject };
    actOnAnswer(tx, card, option, { deviceId: DEVICE, kind: 'phone', epoch: 1 });
    const body = { ...card.body, answer: option } as never;
    tx.updateCard(question.id, { body, state: 'resolved', resolvedBy: DEVICE });
  });
}
const again = (d: Draft): Parameters<Lab['draft']>[0] => ({
  ...{ channel: 'mail', brief: 'say it more warmly', subject: 'plan' },
  ...{ recipients: [{ handle: MIRA, kind: 'to' }], replaces: { draftId: d.id, rev: d.rev } },
});

test('metrics.question: four drafts without the same figure ask once, and the answer holds for each of them', async (t) => {
  const x = await lab(t);
  await x.byHand({ ...NOVEMBER, status: 'draft' });
  const drafts = [await x.figure(), await x.figure(), await x.figure(), await x.figure()];
  assert.equal(x.openCards('question').length, 1);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE kind = 'question'"), 1);
  for (const d of drafts) assert.equal(x.card(d).body.grantMaySend, false);

  answers(x, 'Keep as draft');
  for (const d of [drafts[0], drafts[3]]) {
    assert.ok(d !== undefined);
    await x.draft(again(x.now(d)), { thread: d.threadId });
    assert.deepEqual(x.openCards('question'), [], 'they have answered for this draft');
  }
  // Another draft is another matter, and so is another figure.
  await x.figure();
  assert.equal(x.openCards('question').length, 1);
  await x.figure(RIGHT.replace('30 November', '31 October'));
  assert.equal(x.openCards('question').length, 2);
});

test('metrics.question: a figure that is approved closes its question, and ends the answer that was given before', async (t) => {
  const x = await lab(t);
  const row = await x.byHand({ ...NOVEMBER, status: 'draft' });
  const first = await x.figure();
  const second = await x.figure();
  answers(x, 'Keep as draft');
  const third = await x.figure();
  const other = await x.figure(RIGHT.replace('30 November', '31 October'));
  assert.equal(x.openCards('question').length, 2);

  await x.wait(1);
  await x.byHand({ status: 'approved', as_of: '2026-11-30' }, row);
  await x.wait(1);
  for (const d of [first, second, third]) assert.equal(x.open(d), null);
  assert.notEqual(x.open(other), null);
  const [left, ...more] = x.openCards('question');
  assert.match(textOf(left?.body['prompt']), /31 October 2026/);
  assert.deepEqual(more, []);

  // It is taken back, and nobody has answered for that.
  await x.byHand({ status: 'draft' }, row);
  await x.wait(1);
  x.writes(RIGHT);
  await x.draft(again(x.now(first)), { thread: first.threadId });
  assert.equal(x.openCards('question').length, 2);
});

test('metrics.question: a draft with two open figures is asked about the second when the first is approved', async (t) => {
  const x = await lab(t);
  const november = await x.byHand({ ...NOVEMBER, status: 'draft' });
  const d = await x.figure('Our revenue was €3.7m in October 2026. Our revenue was €3.9m in November 2026.');
  const asked = (): string[] => x.openCards('question').map((c) => textOf(c.body['prompt']));
  assert.match(asked().join(), /October 2026/);
  assert.equal(asked().length, 1);
  await x.byHand({ ...APPROVED, period: 'October 2026', value: 3.7, as_of: '2026-10-31' });
  await x.wait(1);
  assert.match(asked().join(), /November 2026/);
  assert.equal(asked().length, 1);
  assert.match(x.open(d) ?? '', /3\.9m/);
  await x.byHand({ status: 'approved', as_of: APPROVED.as_of }, november);
  await x.wait(1);
  assert.deepEqual([asked(), x.open(d)], [[], null]);
});
