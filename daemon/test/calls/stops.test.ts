import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallCard } from '@xinu/proto';
import { isQuiet } from '../../src/update/night.ts';
import { until } from '../support/model-lab.ts';
import { type Office, dialled, office } from './support/office.ts';

const HOUR = 60 * 60_000;
const GOODBYE = 'Sorry, I have to go now. Goodbye.';

/** A call that goes on until somebody ends it. */
async function talks(x: Office): Promise<{ callId: string; cardId: string }> {
  x.line.way = 'stays';
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  await until('they talk', () => x.row(sheet.actionId)['state'] === 'connected');
  await until('the opening', () => x.line.now().said.length > 0);
  return { callId: sheet.actionId, cardId: id };
}
/** The card as the database has it, also once the daemon has stopped. */
const cardIn = (x: Office, id: string): CallCard => {
  const [row] = x.d.rows('SELECT body FROM cards WHERE id = ?', id);
  return JSON.parse(String(row?.['body'])) as CallCard;
};

test('call.stopped: a daemon that stops says goodbye, hangs up and tells the owner why', async (t) => {
  const x = await office(t);
  const { cardId } = await talks(x);
  x.line.pass(20);
  await x.d.stop();
  const { said } = x.line.now();
  assert.equal(said.at(-1), GOODBYE);
  assert.equal(said.length, 2, 'the opening and the goodbye');
  assert.equal(x.line.hungUp.length, 1);
  assert.equal(x.line.now().isOver, true);
  const body = cardIn(x, cardId);
  assert.deepEqual([body.step, body.outcome, body.seconds], ['over', 'cut', 20]);
  assert.match(body.said ?? '', /the bot had to stop on its Mac/);
  dialled(x, 1);
});

test('call.stopped_deaf: a line on which the goodbye is never over is hung up all the same', async (t) => {
  const x = await office(t);
  await talks(x);
  x.line.isSlow = true;
  await x.d.stop();
  assert.equal(x.line.now().said.at(-1), GOODBYE);
  assert.equal(x.line.now().isOver, true);
});

test('call.quiet: while somebody is on the telephone no night is quiet enough for an update', async (t) => {
  const x = await office(t);
  const { callId, cardId } = await talks(x);
  const quiet = (): boolean => x.d.store.readTx((r) => isQuiet(r, x.d.host.clock.now() + HOUR));
  assert.equal(quiet(), false);
  await x.answer(await x.shows('calling', cardId), { kind: 'hang_up' });
  await x.shows('over', cardId);
  assert.equal(x.row(callId)['state'], 'done');
  assert.equal(quiet(), true);
});
