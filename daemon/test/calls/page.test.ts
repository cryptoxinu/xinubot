import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallsView, Json, JsonObject, PhoneLineSheet } from '@xinu/proto';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { SERVICE } from './support/fake-line.ts';
import { BOTS_NUMBER, MONTH, dialled, office, signs } from './support/office.ts';

const WISH = { accountId: SERVICE.accountId, number: BOTS_NUMBER, monthMicro: MONTH };
const viewOf = async (d: WholeDaemon): Promise<CallsView> =>
  (await d.phone.call('GET', '/calls')) as unknown as CallsView;
const signedFor = (d: WholeDaemon, sheet: PhoneLineSheet): JsonObject => ({
  authority: d.phone.own({ kind: 'phone_line', sheet: sheet as unknown as Json }) as unknown as JsonObject,
});
const offers = async (d: WholeDaemon, change: Partial<typeof WISH> = {}): Promise<PhoneLineSheet> => {
  const { sheet } = await d.phone.change('POST', '/calls/line/offer', { ...WISH, ...change });
  return sheet as unknown as PhoneLineSheet;
};

test('call.page_offer: no sheet is written for a number, a sum or an account that cannot be meant', async (t) => {
  const { d, line } = await office(t, { isSigned: false });
  line.service = { ...line.service, numbers: [BOTS_NUMBER] };
  await assert.rejects(offers(d, { number: '+12125550188' }), /not one of yours/);
  await assert.rejects(offers(d, { number: '911' }));
  await assert.rejects(offers(d, { monthMicro: 0 }));
  await assert.rejects(offers(d, { accountId: 'another' }), /not connected/);
  assert.equal(d.rows('SELECT kind FROM call_sheets').length, 0);
  assert.equal((await viewOf(d)).canCall, false);
});

test('call.page_signs: only the sheet that was offered last can be signed, whole', async (t) => {
  const { d } = await office(t, { isSigned: false });
  const first = await offers(d);
  const last = await offers(d, { monthMicro: MONTH / 2 });
  const sign = (sheet: PhoneLineSheet) => d.phone.change('POST', '/calls/line', signedFor(d, sheet));
  await assert.rejects(sign(first), /another sheet/);
  await assert.rejects(sign({ ...last, monthMicro: MONTH * 2 }), /another sheet/);
  assert.equal((await viewOf(d)).canCall, false);
  await sign(last);
  const { canCall, line } = await viewOf(d);
  assert.deepEqual([canCall, line?.state, line?.sheet.monthMicro], [true, 'on', MONTH / 2]);
});

test('call.page_off: with the service switched off nothing is dialled, also not what has its sheet already', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  const view = (await x.d.phone.change('POST', '/calls/line/off', {})) as unknown as CallsView;
  assert.deepEqual([view.canCall, view.answers, view.line?.state], [false, false, 'off']);
  // The signature may be refused or the call may end at the look before the dial: the telephone stays silent.
  await Promise.allSettled([x.d.phone.change('POST', `/calls/${sheet.actionId}/sign`, signs(x.d, sheet))]);
  await x.d.waited(60_000);
  dialled(x, 0);
  assert.notEqual(x.cards().find((c) => c.id === id)?.body.step, 'calling');
});
