import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { offerDeskDrafts, saveDeskDraft, waitingDesks } from '../../src/trackers/desk-drafts.ts';
import { desksToTell } from '../../src/trackers/desks.ts';
import type { SourceItem } from '../../src/trackers/items.ts';
import { putWaiting, stillWaiting, takeWaiting, wasRead } from '../../src/trackers/reading.ts';
import type { DraftArgs } from '../../src/voices/pipeline.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { ACCOUNT, AIR, CARS, car, flight, tripsLab, when } from './support/trips-lab.ts';

const shelf = { space: 'personal', extractor: 'booking' };
const by = { space: shelf.space, runId: 'first' };
const later = { ...by, runId: 'later' };
const HOUR = 3_600_000;

async function lateLanding(t: TestContext) {
  const x = await tripsLab(t);
  const now = x.clock.now();
  x.mail([car(), car({ reference: 'SC9922' })], CARS);
  const landing = flight({ end: when('2027-05-07T21:15') });
  x.mail([landing], AIR);
  const changed = new Set([x.segment('flight').id]);
  const rental: SourceItem = {
    kind: 'mail',
    accountId: ACCOUNT,
    ref: `${ACCOUNT}/t1/m1`,
    content: `${ACCOUNT}/t1/m1`,
    at: now,
    people: [{ address: `desk@${CARS}`, name: null }],
    senderDomain: CARS,
    labels: NO_LABELS,
    text: '',
    subject: '',
    link: '',
    sender: '',
    isAutomatic: true,
    isAnswered: false,
  };
  const mails = new Map([[rental.ref, rental]]);
  const item = { kind: 'mail' as const, accountId: ACCOUNT, ref: `${ACCOUNT}/t2/m2`, at: now };
  const take = (runId: string, time: number) =>
    x.tx((tx) => takeWaiting(tx, shelf, { by: runId, most: 1, now: time }));
  x.tx((tx) => putWaiting(tx, shelf, { ...item, handles: [`booking@${AIR}`] }, now));
  assert.deepEqual(take(by.runId, now), [item]);
  const drafts = x.tx((tx) => {
    const desks = desksToTell(tx, by.space, now, changed);
    return offerDeskDrafts(tx, by, { ...item, content: 'flight-digest' }, now, desks, mails);
  });
  const pending = () => x.store.readTx((r) => waitingDesks(r, by.space, item.ref, now));
  const save = (args: DraftArgs, run = by) => x.tx((tx) => saveDeskDraft(tx, run, args, now));
  const [first, second] = drafts;
  assert.ok(first && second);
  assert.deepEqual(
    drafts.map((d) => d.intent),
    ['review', 'review'],
  );
  return { x, first, second, take, item, save, pending, mails, now };
}

test('trips.desk: interrupted drafts resume after restart without extracting the flight or repeating a saved draft', async (t) => {
  const { x, first, second, take, item, save, pending, mails, now } = await lateLanding(t);
  assert.equal(
    x.store.readTx((r) => stillWaiting(r, shelf, item.ref)),
    false,
  );
  assert.ok(x.store.readTx((r) => wasRead(r, shelf, { ref: 'another', at: now, content: 'flight-digest' })));
  assert.throws(
    () =>
      x.tx((tx) => {
        saveDeskDraft(tx, by, first, now);
        throw new Error('draft transaction interrupted');
      }),
    /interrupted/,
  );
  assert.equal(pending()?.length, 2);
  save(first);
  await x.crash();
  assert.deepEqual(
    pending()?.map((d) => d.key),
    [second.desk],
  );
  assert.deepEqual(take('too-soon', now + 1), []);
  // Even the last try at reading the mail cannot exhaust the unfinished draft.
  for (const n of [1, 2, 3]) assert.deepEqual(take(String(n), now + n * HOUR), [item]);
  const rest = pending() ?? assert.fail('the draft was lost');
  const again = x.tx((tx) => offerDeskDrafts(tx, later, item, now + 3 * HOUR, rest, mails));
  assert.deepEqual(again, [second]);
  assert.throws(() => save(first), codeIs('conflict'));
  assert.throws(() => save(second), codeIs('conflict'));
  assert.throws(() => save({ ...second, intent: 'send_if_allowed' }, later), codeIs('conflict'));
  assert.throws(() => save({ ...second, brief: 'different' }, later), codeIs('conflict'));
  save(second, later);
  assert.throws(() => save(second, later), codeIs('conflict'));
  assert.equal(pending(), null);
  assert.deepEqual(take('next', now + 4 * HOUR), []);
  assert.equal(
    x.count("SELECT count(*) FROM extracted_items WHERE state = 'done' AND pending_handles = '[]'"),
    1,
  );
});

test('trips.desk: a cancellation invalidates the outstanding request, even during composition', async (t) => {
  const { x, first, second, save, pending, mails, item, now } = await lateLanding(t);
  x.mail([car({ isCancelled: true })], CARS);
  const rest = pending() ?? assert.fail();
  assert.equal(rest.length, 1);
  const cancelled = first.desk === rest[0]?.key ? second : first;
  assert.throws(() => save(cancelled), codeIs('conflict'));
  x.mail([car({ reference: 'SC9922', isCancelled: true })], CARS);
  const none = pending() ?? assert.fail();
  assert.deepEqual(none, []);
  assert.deepEqual(
    x.tx((tx) => offerDeskDrafts(tx, later, item, now, none, mails)),
    [],
  );
  assert.equal(pending(), null);
  assert.equal(x.count("SELECT count(*) FROM meta WHERE key GLOB 'trip_desk:*'"), 0);
});
