import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallCosts } from '@xinu/proto';
import { until } from '../../support/model-lab.ts';
import { isPlayed } from '../support/fake-telnyx.ts';
import { CALLER, OWNERS, type Real, answers, real } from '../support/real.ts';

// Nobody is left on a line, whatever the phone service forgets to say.

const owner = (x: Real): unknown =>
  x.d.rows('SELECT owner FROM call_talks ORDER BY rowid DESC')[0]?.['owner'];
const cardId = (x: Real): string =>
  String(x.d.rows("SELECT id FROM cards WHERE kind = 'call' ORDER BY rowid DESC")[0]?.['id']);

test('lines.answer_lost: the word that a caller was answered is lost, and their call ends at its time all the same', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  await answers(d);
  telnyx.loses.push('answer');
  const c = await telnyx.rings(CALLER);
  await isPlayed(() => c);
  await until(
    'it is written down',
    () => d.rows("SELECT 1 FROM call_ins WHERE state = 'connected'").length === 1,
  );
  // The service does not hang up when it is asked, three times over.
  telnyx.fails.push('hangup', 'hangup', 'hangup');
  await d.waited(400_000);
  for (let n = 0; n < 20 && !c.isOver; n += 1) {
    await d.waited(10_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.deepEqual([c.isOver, telnyx.fails.length], [true, 0]);
  await until('its card is over', () => x.body()['step'] === 'over');
});

test('lines.not_wanted: answering is switched off while the greeting is made, so nobody picks up', async (t) => {
  const x = await real(t);
  const { telnyx, voices, d } = x;
  await answers(d);
  voices.onRead = () => {
    d.store.tx((tx) => tx.prepare("UPDATE call_sheets SET state = 'off' WHERE kind = 'answering'").run([]));
  };
  const c = await telnyx.rings(CALLER);
  await until('it is given up', () => d.rows("SELECT 1 FROM call_ins WHERE state = 'failed'").length === 1);
  assert.ok(voices.read.some((w) => /how can I help/.test(w)));
  assert.ok(!c.actions.includes('answer'), c.actions.join());
});

test('lines.busy_costs: the words that were made for a line that is busy are paid for, and are counted', async (t) => {
  const x = await real(t);
  const c = await x.calls();
  await x.telnyx.hangsUp(c, 'user_busy');
  await until('it is over', () => x.body()['step'] === 'over');
  const costs = x.body()['costs'] as unknown as CallCosts;
  assert.equal(x.body()['outcome'], 'busy');
  assert.ok(costs.voiceMicro > 0);
  assert.equal(x.row()['cost_micro'], costs.lookUpMicro + costs.lineMicro + costs.voiceMicro);
});

test('lines.take_again: a telephone that nobody answers can be rung once more, and it ends with the call', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  const c = await x.calls();
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  await d.phone.answer(cardId(x), { kind: 'take' });
  await until('their telephone rings', () => telnyx.newest().to === OWNERS);
  const first = telnyx.newest();
  await telnyx.hangsUp(first, 'timeout');
  await until('it rings no more', () => owner(x) === null);
  assert.ok((await x.lines()).includes('note: Your telephone was not answered'));

  await d.phone.answer(cardId(x), { kind: 'take' });
  await until('it rings again', () => telnyx.newest() !== first && telnyx.newest().to === OWNERS);
  const second = telnyx.newest();
  // The late word of the first one says nothing of this one.
  first.isOver = false;
  await telnyx.hangsUp(first, 'timeout');
  await telnyx.picksUp(second);
  await isPlayed(() => second);
  telnyx.presses(second, '1');
  await until('they are on the line', () => owner(x) === 'on');

  await telnyx.hangsUp(c);
  await until('their telephone is hung up too', () => second.actions.includes('hangup'));
  await until('it is over', () => x.body()['step'] === 'over');
});

test('lines.ring_lost: the word that the telephone of the owner rings is lost, and they take the call over with it', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  const c = await x.calls();
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  telnyx.losesAnswer = true;
  await d.phone.answer(cardId(x), { kind: 'take' });
  await until('their telephone rings', () => telnyx.newest().to === OWNERS);
  telnyx.losesAnswer = false;
  const own = telnyx.newest();
  await telnyx.picksUp(own);
  await isPlayed(() => own);
  telnyx.presses(own, '1');
  await until('they are on the line', () => owner(x) === 'on');
  await d.phone.answer(cardId(x), { kind: 'hand_back' });
  await until('it is hung up', () => own.actions.includes('hangup'));
  await telnyx.hangsUp(c);
  await until('it is over', () => x.body()['step'] === 'over');
});

test('lines.found_late: the answer to the order is lost and the call shows only later, and whoever picks up is spoken to', async (t) => {
  const x = await real(t);
  const { telnyx } = x;
  telnyx.losesAnswer = true;
  telnyx.hides = 2;
  const c = await x.calls();
  telnyx.losesAnswer = false;
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  assert.ok(!c.actions.includes('hangup'));
  const n = telnyx.calls.length;
  await telnyx.hangsUp(c);
  await until('it is over', () => x.body()['step'] === 'over');
  assert.equal(x.body()['outcome'], 'done');
  assert.equal(telnyx.calls.length, n, 'nobody was rung twice');
});

test('lines.carrier_deadline: the answering service ends the call even when only its own clock runs', async (t) => {
  const x = await real(t);
  await answers(x.d);
  const c = await x.telnyx.rings(CALLER);
  await isPlayed(() => c);
  await x.carrierClock.advance(299_999);
  assert.equal(c.isOver, false);
  await x.carrierClock.advance(1);
  assert.equal(c.isOver, true);
  assert.ok(!c.actions.includes('hangup'));
  await x.telnyx.tells('call.hangup', { call_control_id: c.id, hangup_cause: 'timeout' });
});

test('lines.no_deadline: an outbound limit alone does not allow answering', async (t) => {
  const x = await real(t, 'gemini', false);
  const view = await x.d.phone.call('GET', '/calls');
  assert.deepEqual([view['canCall'], view['canAnswer']], [true, false]);
  await assert.rejects(answers(x.d));
});

test('lines.owner_media: losing only the owner sound ends that leg and leaves room for another', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  const c = await x.calls();
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  await d.phone.answer(cardId(x), { kind: 'take' });
  await until('their telephone rings', () => telnyx.newest().to === OWNERS);
  const first = telnyx.newest();
  await telnyx.picksUp(first);
  await isPlayed(() => first);
  telnyx.presses(first, '1');
  await until('they take over', () => owner(x) === 'on');
  first.ws?.terminate();
  await until('the bot resumes', () => owner(x) === null);
  await d.phone.answer(cardId(x), { kind: 'take' });
  await until('the first leg ends and the next rings', () => first.actions.includes('hangup') && telnyx.newest() !== first)
    .catch(() => assert.fail('the lost leg still occupies the phone'));
  await telnyx.picksUp(telnyx.newest());
  await isPlayed(() => telnyx.newest());
  telnyx.presses(telnyx.newest(), '1');
  await until('they take over again', () => owner(x) === 'on');
  await telnyx.hangsUp(c);
});
