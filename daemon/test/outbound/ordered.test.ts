import assert from 'node:assert/strict';
import { type TestContext, after, before, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { registerTextSignature } from '../../src/connectors/apple-messages/module.ts';
import type { ModelRequest } from '../../src/models/types.ts';
import { morningLine } from '../../src/outbound/activity.ts';
import { registerHelperGated } from '../../src/policy/index.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { endDrafts } from '../../src/voices/restored.ts';
import { fakeModule } from '../support/fake-start.ts';
import { IF_ALLOWED, told, waiting } from '../support/if-allowed.ts';
import { MIRA, NORA, type OutboundTest, UNDO_MS, outboundStart } from '../support/outbound-start.ts';

// R-708: a message that the owner ordered in their open app goes without a sheet, and can be taken back for as long as one
// that they signed.

before(() => {
  LOCK.open = true;
});
after(() => {
  LOCK.open = false;
});

const isReading = (r: ModelRequest): boolean => {
  const { properties } = (r.output ?? {}) as { properties?: JsonObject };
  return properties?.['ordered'] !== undefined;
};
/** A model that reads the order as Mira's, from the newest words. */
async function* reads(req: ModelRequest) {
  const id = /id: (\S+) \(new\)/.exec(JSON.stringify(req.messages).replaceAll('\\n', '\n'))?.[1] ?? '';
  const { required = [] } = req.output as { required?: string[] };
  const all: JsonObject = {
    ...{ ordered: 'yes', is_set: false, time: 'now', message: id, receivers: [MIRA] },
    ...{ agrees_to_bot: false, places: [], figures: [] },
  };
  const text = JSON.stringify(Object.fromEntries(required.map((k) => [k, all[k] ?? null])));
  yield await Promise.resolve({ type: 'text' as const, index: 0, text, done: true });
  yield { type: 'stop' as const, ref: req.chain[0] ?? { provider: '', model: '' }, reason: 'end' as const };
}
async function lab(t: TestContext, { isGated = false } = {}): Promise<OutboundTest> {
  const reader = fakeModule('order-reader', {
    wire: (h) => {
      if (isGated) registerHelperGated('draft_message', 'send', null);
      registerTextSignature();
      h.extend('modelClient', (c) => {
        const stream = c.stream.bind(c);
        c.stream = (req, signal) => (isReading(req) ? reads(req) : stream(req, signal));
      });
    },
  });
  const x = await outboundStart(t, { modules: [reader] });
  x.hasVoice();
  x.staysInUndo = true;
  // What they say comes from their open app.
  x.proof = 'session:ses_1';
  return x;
}
const SAID = { said: `Write ${MIRA} that the plan comes tomorrow.` };

test('outbound.ordered: an ordered text without voice samples waits for one signature on that revision', async (t) => {
  const x = await lab(t);
  const d = await x.text({ intent: 'send_if_allowed' }, { said: `Text ${NORA} I will be late tonight.` });
  assert.equal(x.card(d).body.ordered, true, told(x));
  assert.match(x.card(d).body.notSent ?? '', /signature/);
  assert.deepEqual(x.states(d), ['open', null, 'open']);
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: 'Tomorrow.' });
  assert.equal(x.card(d).body.ordered, undefined);
});

test('outbound.ordered: it goes by itself once the undo time is over, and the bot is told so', async (t) => {
  const x = await lab(t);
  const d = await x.mail(IF_ALLOWED, SAID);
  assert.deepEqual(x.states(d), ['prepared', 'approved', 'open'], told(x));
  assert.ok((x.card(d).body.undoUntil ?? 0) > x.clock.now());
  assert.match(told(x), /It goes out by itself in a few seconds/);
  assert.equal(waiting(x, d)[0], 'succeeded', 'the work waits for nothing');
  assert.deepEqual(x.service.texts(), []);
  await x.wait(UNDO_MS + 100);
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.equal(x.service.done.length, 1);
  assert.deepEqual(
    x.store.readTx((r) => morningLine(r, 'work', 0)),
    [],
    'the owner asked for it',
  );
  assert.equal(x.count('SELECT count(*) AS n FROM style_events'), 0, 'they have not read it');
});

test('outbound.ordered: an account pause holds an order for Send now, and Undo still takes it back', async (t) => {
  const x = await lab(t);
  const d = await x.mail(IF_ALLOWED, SAID);
  const { actionId, accountId } = x.now(d);
  x.tx((tx) => x.e.signals.accountPaused(tx, accountId));
  await x.wait(UNDO_MS + 100);
  assert.deepEqual([x.card(d).body.held, x.service.texts()], [true, []]);
  await x.tap(d, { action: 'undo', actionId });
  assert.deepEqual(x.states(d, actionId ?? ''), ['open', 'superseded', 'open']);
});

test('outbound.ordered: inside that time one tap takes it back, and nothing sends it again by itself', async (t) => {
  const x = await lab(t);
  const d = await x.mail(IF_ALLOWED, SAID);
  const { actionId } = x.now(d);
  await x.tap(d, { action: 'undo', actionId });
  assert.deepEqual(x.states(d, actionId ?? ''), ['open', 'superseded', 'open']);
  await x.wait(UNDO_MS + 100);
  assert.deepEqual(x.service.texts(), []);
});

test('outbound.ordered: where Xinu Host wants a signature the card says that the app gives it, for this text alone', async (t) => {
  const x = await lab(t, { isGated: true });
  const d = await x.mail(IF_ALLOWED, SAID);
  assert.deepEqual(x.states(d), ['open', null, 'open'], told(x));
  assert.deepEqual([x.card(d).body.ordered, x.card(d).body.notSent], [true, undefined]);
  // The app signs it as the owner does, and an undo ends the order.
  const p = await x.prepare(d);
  x.sign(p);
  await x.tap(d, { action: 'undo', actionId: p.actionId });
  assert.deepEqual([x.states(d)[0], x.card(d).body.ordered], ['open', undefined]);
});

test('outbound.ordered: what the owner has written on the card themself is no more what they had ordered', async (t) => {
  const x = await lab(t, { isGated: true });
  const other = await x.mail(IF_ALLOWED, SAID);
  assert.equal(x.card(other).body.ordered, true);
  await x.tap(other, { action: 'edit', rev: x.now(other).rev, text: 'Other words.' });
  assert.equal(x.card(other).body.ordered, undefined, 'they have written it themself');
});

test('outbound.ordered: a restored draft remembers the possible send and loses the order to sign', async (t) => {
  const x = await lab(t, { isGated: true });
  const d = await x.mail(IF_ALLOWED, SAID);
  assert.equal(x.card(d).body.ordered, true);
  assert.equal(x.now(d).context.toGo?.toSign, d.rev);
  x.tx(endDrafts);
  const { body } = x.card(d);
  assert.deepEqual([body.state, body.ordered, x.now(d).context.toGo], ['expired', undefined, undefined]);
  assert.equal(x.now(d).context.was?.length, 1);
  assert.deepEqual(x.service.texts(), []);
});
