import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGAIN,
  DONE,
  EXCEL,
  EXCEL_IN_PART,
  GOOGLE_BOOK,
  GOOGLE_SHEET,
  LOOKED_FOR,
  NOT_DONE,
  NO_UNDO,
  ONEDRIVE_BOOK,
  PART,
  isQuiet,
  killedAt,
} from './support/killed.ts';

for (const [point, service, place] of [
  ['online_after_row', 'Google', GOOGLE_SHEET],
  ['online_after_row', 'Microsoft', EXCEL],
  ['online_copy_after_row', 'Google', GOOGLE_BOOK],
  ['online_copy_after_row', 'Microsoft', ONEDRIVE_BOOK],
] as const)
  test(`online.killed: at ${point} (${service}) nothing has gone out; the owner hears that, and one more word does it once`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual([x.atDeath.times, x.written().times, x.ends()], [0, 0, ['failed']]);
    const [told = '', ...more] = x.told();
    assert.deepEqual(more, [], 'the edit is not made again by itself');
    assert.ok(told.startsWith(NOT_DONE) || LOOKED_FOR.test(told), told);

    assert.equal(await x.d.ask(x.thread, AGAIN), 'succeeded');
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['failed', 'confirmed']]);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled'], 'of the first one there is nothing left');
  });

test('online.killed: of an edit that was done in part, the next daemon says that it is only a part', async (t) => {
  const x = await killedAt(t, 'online_before_end', EXCEL_IN_PART);
  assert.deepEqual([x.atDeath, x.written()], [{ times: 1, isRight: true }, x.atDeath]);
  assert.deepEqual(x.ends(), ['confirmed']);
  const [told = '', ...more] = x.told();
  assert.deepEqual(more, []);
  assert.ok(PART.test(told) || LOOKED_FOR.test(told), told);
  assert.match(told, NO_UNDO);
  assert.deepEqual(await x.rows(), ['settled']);
  assert.equal(x.receipt()['part'], true);
});

for (const [point, service, place] of [
  ['online_sent', 'Google', GOOGLE_SHEET],
  ['online_sent', 'Microsoft', EXCEL],
  ['online_taken', 'Google', GOOGLE_SHEET],
  ['online_taken', 'Microsoft', EXCEL],
  ['online_before_end', 'Google', GOOGLE_SHEET],
  ['online_before_end', 'Microsoft', EXCEL],
  ['online_ended', 'Google', GOOGLE_SHEET],
  ['online_ended', 'Microsoft', EXCEL],
  ['online_copy_sent', 'Google', GOOGLE_BOOK],
  ['online_copy_sent', 'Microsoft', ONEDRIVE_BOOK],
  ['online_copy_taken', 'Google', GOOGLE_BOOK],
  ['online_copy_taken', 'Microsoft', ONEDRIVE_BOOK],
  ['online_copy_ended', 'Google', GOOGLE_BOOK],
  ['online_copy_ended', 'Microsoft', ONEDRIVE_BOOK],
] as const)
  test(`online.killed: at ${point} (${service}) it is at the service; the next daemon finds it there and sends nothing again`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual(x.atDeath, { times: 1, isRight: true });
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['confirmed']]);
    const [told = '', ...more] = x.told();
    assert.deepEqual(more, []);
    assert.ok(DONE.test(told) || LOOKED_FOR.test(told), told);
    assert.match(told, place.back);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled']);
  });
