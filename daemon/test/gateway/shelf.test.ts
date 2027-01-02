import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, ThreadRecord } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import { isSeenFirst, openedFor, repliesTo } from '../../src/voices/reply-to.ts';
import { until } from '../support/model-lab.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { POSTS, itIsMine, letIn, notMe, pairAtHost, posting, says } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const DAY = 24 * 60 * 60_000;

/** Puts a talk somewhere, as an app does. */
const put = async (
  d: WholeDaemon,
  threadId: string,
  place: JsonObject,
  by: ScriptedDevice = d.phone,
): Promise<ThreadRecord> =>
  (await by.change('PUT', `/threads/${threadId}/place`, place))['thread'] as unknown as ThreadRecord;
const inList = async (d: WholeDaemon, id: string): Promise<ThreadRecord | undefined> =>
  (await d.phone.snapshot()).threads.find((x) => x.id === id);
/** The day so many days from now, where the owner is. */
const dayIn = (d: WholeDaemon, days: number): string =>
  Temporal.Instant.fromEpochMilliseconds(d.host.clock.now() + days * DAY)
    .toZonedDateTimeISO(d.store.readTx(ownerZone))
    .toPlainDate()
    .toString();
const notices = (d: WholeDaemon, thread: string): Record<string, unknown>[] =>
  d.rows(
    "SELECT state, body ->> '$.text' AS text FROM cards WHERE thread_id = ? AND body ->> '$.code' = 'talk_awake'",
    thread,
  );
/** Whether a time that the daemon wrote is that of a moment ago. */
const isJustNow = (d: WholeDaemon, at: number | undefined): boolean =>
  at !== undefined && Math.abs(d.host.clock.now() - at) < 60_000;
/** Why a talk is not put away. */
const refusal = async (d: WholeDaemon, threadId: string): Promise<unknown> => {
  try {
    await put(d, threadId, { place: 'away' });
  } catch (e) {
    if (e instanceof Refused) return [e.code, e.answer.body['details']];
    throw e;
  }
  return null;
};
const badge = async (d: WholeDaemon): Promise<unknown> => (await d.phone.call('GET', '/inbox'))['badge'];
async function talk(t: TestContext, turns: Turn[] = [], o: Parameters<typeof wholeDaemon>[2] = {}) {
  const d = await wholeDaemon(t, turns, o);
  return { d, thread: await d.thread() };
}

test('shelf.away: a talk is put away and brought back, on every device', async (t) => {
  const { d, thread } = await talk(t, [says('Pack the tent.'), says('Two.')]);
  const other = await d.thread();
  await d.ask(thread, 'What do I need?');
  const away = await put(d, thread, { place: 'away' });
  assert.ok(isJustNow(d, away.archivedAt));
  await d.phone.sync();
  const last = d.phone
    .applied()
    .filter((e) => e.type === 'thread.updated')
    .at(-1);
  assert.deepEqual((last?.payload as { thread: ThreadRecord }).thread, away);
  assert.equal((await inList(d, thread))?.archivedAt, away.archivedAt);
  await assert.rejects(d.phone.send(thread, 'And how many?'), { code: 'conflict' });
  // Once more changes nothing, and the time stays that of the first.
  d.later(DAY);
  assert.equal((await put(d, thread, { place: 'away' })).archivedAt, away.archivedAt);

  assert.equal((await put(d, thread, { place: 'list' })).archivedAt, undefined);
  assert.equal(await d.ask(thread, 'And how many?'), 'succeeded');
  assert.equal((await inList(d, other))?.archivedAt, undefined);
});

test('shelf.away: a talk that was opened to answer a conversation knows it no more once it is put away', async (t) => {
  const { d, thread } = await talk(t);
  const other = await d.thread();
  const ref = { channel: 'mail', account: 'acc_1', threadId: 't-1', messageId: 'm-1' } as const;
  d.store.tx((tx) => {
    for (const id of [thread, other]) openedFor(tx, id, ref, d.host.clock.now());
  });
  await put(d, thread, { place: 'away' });
  await put(d, thread, { place: 'list' });
  const now = (id: string): unknown => d.store.readTx((r) => [repliesTo(r, id), isSeenFirst(r, id)]);
  assert.deepEqual(
    [now(thread), now(other)],
    [
      [null, true],
      [ref, true],
    ],
  );
});

test('shelf.away: a talk in which something is being done, or waits for the owner, stays where it is', async (t) => {
  const { d, thread } = await talk(t, [POSTS, says('Sent.')], { tools: [posting()] });
  const run = (await d.phone.send(thread, 'Tell the board.'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner');
  assert.deepEqual(await refusal(d, thread), ['conflict', { reason: 'at_work' }]);
  assert.equal(await badge(d), 1);
  await d.approve();
  await d.settled(run, 'needs_owner');

  const card = d.store.tx((tx) =>
    tx.putCard({
      ...{ threadId: thread, createdBy: 'bot', labels: NO_LABELS, kind: 'question' },
      body: { prompt: 'Which board?', allowFreeText: true },
    }),
  );
  assert.deepEqual(await refusal(d, thread), ['conflict', { reason: 'waits', count: 1 }]);
  assert.equal((await inList(d, thread))?.archivedAt, undefined);
  await d.phone.answer(card, { text: 'The first' });
  assert.notEqual((await put(d, thread, { place: 'away' })).archivedAt, undefined);
});

test('shelf.back: what asks for the owner brings the talk back that was put away', async (t) => {
  const { d, thread } = await talk(t);
  await d.thread();
  await put(d, thread, { place: 'away' });
  const card = (kind: 'text' | 'question'): string =>
    d.store.tx((tx) =>
      tx.putCard({
        ...{ threadId: thread, createdBy: 'bot', labels: NO_LABELS },
        ...(kind === 'text'
          ? { kind, body: { markdown: 'It rained.' } }
          : { kind, body: { prompt: 'Shall I go on?', allowFreeText: true } }),
      }),
    );
  card('text');
  assert.notEqual((await inList(d, thread))?.archivedAt, undefined);
  card('question');
  assert.equal((await inList(d, thread))?.archivedAt, undefined);
  assert.equal(await badge(d), 1);
});

test('shelf.last: when every talk is put away, there is still one for what the host has to say', async (t) => {
  const { d, thread } = await talk(t);
  await put(d, thread, { place: 'away' });
  const open = d.rows('SELECT id FROM threads WHERE archived_at IS NULL');
  assert.equal(open.length, 1);
  assert.notEqual(open[0]?.['id'], thread);
});

test('shelf.sleep: a talk sleeps until the morning of a day and comes back with a notice', async (t) => {
  const { d, thread } = await talk(t);
  const until3 = dayIn(d, 3);
  const asleep = await put(d, thread, { place: 'asleep', until: until3 });
  const zone = d.store.readTx(ownerZone);
  assert.equal(
    asleep.asleepUntil,
    Temporal.PlainDateTime.from(`${until3}T08:00`).toZonedDateTime(zone).epochMilliseconds,
  );
  assert.equal(asleep.archivedAt, undefined);
  await d.waited(DAY);
  assert.equal((await inList(d, thread))?.asleepUntil, asleep.asleepUntil);
  assert.deepEqual(notices(d, thread), []);

  await d.waited(3 * DAY);
  await until('the talk wakes', () => notices(d, thread).length > 0);
  assert.equal((await inList(d, thread))?.asleepUntil, undefined);
  const [notice] = notices(d, thread);
  assert.equal(notice?.['state'], 'open');
  assert.match(String(notice?.['text']), /^This talk slept until \w+ \d+ \w+\. Here it is again\.$/);
  assert.equal(await badge(d), 1);
  // It comes once, and putting the talk away answers it.
  await d.waited(DAY);
  assert.equal(notices(d, thread).length, 1);
  await put(d, thread, { place: 'away' });
  assert.equal(notices(d, thread)[0]?.['state'], 'resolved');
});

test('shelf.undo: a different owner phone between Wake and Undo cannot move the wake time', async (t) => {
  const { d, thread } = await talk(t);
  await d.phone.connect();
  d.phone.presence('active', 'Asia/Tokyo');
  await until('the Tokyo phone is in use', () => d.store.readTx(ownerZone) === 'Asia/Tokyo');
  const day = dayIn(d, 3);
  const { asleepUntil } = await put(d, thread, { place: 'asleep', until: day });
  assert.ok(asleepUntil);
  await put(d, thread, { place: 'list' });
  const undo = { place: 'asleep', restoreUntil: asleepUntil };

  d.later(1_000);
  const other = await letIn(d, d.phone, 'phone');
  await other.connect();
  other.presence('active', 'America/Los_Angeles');
  await itIsMine(d, other);
  await until('the Los Angeles phone is in use', () => d.store.readTx(ownerZone) === 'America/Los_Angeles');
  assert.equal((await put(d, thread, undo)).asleepUntil, asleepUntil);
  // A new Sleep still uses the current owner's clock.
  const again = await put(d, thread, { place: 'asleep', until: day });
  assert.equal(
    again.asleepUntil,
    Temporal.PlainDateTime.from(`${day}T08:00`).toZonedDateTime('America/Los_Angeles').epochMilliseconds,
  );
});

test('shelf.sleep: who writes in it, or brings it back, has woken it, and no notice comes', async (t) => {
  const { d, thread } = await talk(t, [says('Good morning.')]);
  await put(d, thread, { place: 'asleep', until: dayIn(d, 2) });
  assert.equal(await d.ask(thread, 'I am here already'), 'succeeded');
  assert.equal((await inList(d, thread))?.asleepUntil, undefined);
  await put(d, thread, { place: 'asleep', until: dayIn(d, 2) });
  assert.equal((await put(d, thread, { place: 'list' })).asleepUntil, undefined);
  await d.waited(3 * DAY);
  assert.deepEqual(notices(d, thread), []);
});

test('shelf.pin: a pinned talk keeps its pin while it sleeps, and loses it when it is put away', async (t) => {
  const { d, thread } = await talk(t);
  await d.thread();
  const pinned = await put(d, thread, { pinned: true });
  assert.ok(isJustNow(d, pinned.pinnedAt));
  assert.equal((await put(d, thread, { place: 'asleep', until: dayIn(d, 2) })).pinnedAt, pinned.pinnedAt);
  const away = await put(d, thread, { place: 'away' });
  assert.deepEqual([away.pinnedAt, away.asleepUntil], [undefined, undefined]);
  await assert.rejects(put(d, thread, { pinned: true }), { code: 'invalid_argument' });
  const back = await put(d, thread, { place: 'list', pinned: true });
  assert.equal(back.archivedAt, undefined);
  assert.ok(isJustNow(d, back.pinnedAt));
  assert.equal((await put(d, thread, { pinned: false })).pinnedAt, undefined);
});

test('shelf.form: what says no place, or no day that comes, is refused', async (t) => {
  const { d, thread } = await talk(t);
  const wrong: JsonObject[] = [
    {},
    { place: 'asleep' },
    { place: 'away', until: dayIn(d, 2) },
    { place: 'asleep', until: dayIn(d, -1) },
    { place: 'asleep', until: '2027-02-31' },
    { place: 'asleep', restoreUntil: d.host.clock.now() - 1 },
    { place: 'asleep', restoreUntil: Number.MAX_SAFE_INTEGER },
    { place: 'asleep', until: dayIn(d, 2), restoreUntil: d.host.clock.now() + DAY },
    { place: 'list', restoreUntil: d.host.clock.now() + DAY },
    { pinned: true, restoreUntil: d.host.clock.now() + DAY },
    { place: 'gone' },
  ];
  for (const place of wrong)
    await assert.rejects(put(d, thread, place), { code: 'invalid_argument' }, JSON.stringify(place));
  await assert.rejects(put(d, 'thr_01JZ0000000000000000000000', { place: 'away' }), { code: 'not_found' });
});

test('shelf.fork: a talk that goes on from another one keeps its line, wherever the two stand', async (t) => {
  const { d, thread } = await talk(t, [says('Pack the tent.'), says('For four.')]);
  await d.ask(thread, 'What do I need for the island?');
  const [, from = ''] = d
    .rows('SELECT id FROM messages WHERE thread_id = ? ORDER BY n', thread)
    .map((m) => String(m['id']));
  const { thread: made } = (await d.phone.change('POST', '/threads', {
    ...{ bot: 'primary', space: 'personal', from },
  })) as unknown as { thread: ThreadRecord };
  await put(d, thread, { place: 'away' });
  const moved = await put(d, made.id, { place: 'asleep', until: dayIn(d, 1), pinned: true });
  assert.deepEqual(moved.forkedFrom, made.forkedFrom);
  assert.equal(await d.ask(made.id, 'How big is the tent?'), 'succeeded');
  const asked = d.script.seen.at(-1)?.blocks.map((b) => b.text ?? '') ?? [];
  assert.ok(asked.includes('What do I need for the island?'));
});

test('shelf.private: another device neither moves nor learns of a talk that is private to one', async (t) => {
  const { d, thread } = await talk(t);
  // What the host says of the new device stands in the newest talk.
  await d.thread();
  const mac = await pairAtHost(d);
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]));
  await assert.rejects(put(d, thread, { place: 'away' }, mac), { code: 'not_found' });
  assert.notEqual((await put(d, thread, { place: 'away' })).archivedAt, undefined);
});

test('shelf.stranger: what a device moved that was never the owner’s is said to the owner', async (t) => {
  const { d, thread } = await talk(t);
  await d.thread();
  const mac = await letIn(d, d.phone);
  await put(d, thread, { place: 'away' }, mac);
  await notMe(d, mac);
  const said = d
    .rows("SELECT body ->> '$.text' AS text FROM cards WHERE kind = 'notice'")
    .map((c) => c['text']);
  assert.ok(
    said.some((s) => String(s).includes('It put away, pinned or put to sleep one talk.')),
    said.join(),
  );
});
