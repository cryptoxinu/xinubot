import assert from 'node:assert/strict';
import type { JsonObject, RecordHistoryAnswer, RecordWritten, TrackerPage } from '@xinu/proto';
import { addAim, aimsIn } from '../../../src/trackers/aims/rows.ts';
import type { What } from '../../../src/trackers/aims/types.ts';
import { newestContact, noteContact } from '../../../src/trackers/contact-times.ts';
import { noteRead, putWaiting, wasRead } from '../../../src/trackers/reading.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const WORDS = 'We build tools for small teams.';
const KEEPS = `Remember what we do: ${WORDS}`;
const READS = 'How do we say what we do?';
const TOPIC = { topic: 'company.what_we_do', variant: 'short' };
/** One that ships as a template, and that the first row makes. */
const PAGE = '/trackers/personal/answers';

/** Somebody who has written, and the mails of theirs that were read for a tracker and that wait. */
const [DANA, SHELF] = ['dana@holt.example', { space: 'personal', extractor: 'pipeline' }];
const [READ, WAITS] = ['a-mail-that-was-read', 'a-mail-that-waits'];
/** Twenty of them, whenever that is. */
const AIM: What = {
  ...{ counts: 'entries', where: [], goal: { n: 20 }, start: 0 },
  ...{ since: '2027-01-01', from: '2027-01-01' },
};
function writes({ d }: World): number {
  const now = d.host.clock.now();
  const mail = { kind: 'mail' as const, accountId: 'acc_0000000000000000000000KEPT', at: now };
  d.host.store.tx((t) => {
    noteContact(t, { ...mail, ref: READ, space: SHELF.space, handles: [DANA], now });
    noteRead(t, SHELF, { ...mail, ref: READ, content: 'its digest' }, { state: 'done', now });
    putWaiting(t, SHELF, { ...mail, ref: WAITS, handles: [DANA] }, now);
    const of = { space: SHELF.space, collection: 'answers', bot: 'primary' };
    addAim(t, { ...of, what: AIM, said: 'msg_0000000000000000000000KEPT', createdAt: now });
  });
  return now;
}
/** The day of whoever is written down later, and that no mail is read and paid for twice. */
function knowsMails({ d }: World, at: number): void {
  const now = d.host.clock.now();
  const [newest, isRead, waits] = d.host.store.readTx((r) => [
    newestContact(r, SHELF.space, [DANA], 0),
    wasRead(r, SHELF, { ref: READ, at: now }),
    wasRead(r, SHELF, { ref: WAITS, at: now }),
  ]);
  assert.deepEqual([newest?.ref, newest?.at], [READ, at], 'nobody knows when they were last in touch');
  assert.deepEqual([isRead, waits], [true, false], 'which mails were read is forgotten');
  assert.equal(
    d.rows('SELECT 1 FROM extracted_items WHERE ref = ?', WAITS).length,
    1,
    'one that waits is lost',
  );
}

const pageOf = async ({ d }: World): Promise<TrackerPage> =>
  (await d.phone.call('GET', PAGE)) as unknown as TrackerPage;
const rowOf = async (w: World) => (await pageOf(w)).rows[0] ?? assert.fail('the tracker has no row');
const historyOf = async ({ d }: World, id: string): Promise<[number, string][]> => {
  const { revisions } = (await d.phone.call(
    'GET',
    `/records/${id}/history`,
  )) as unknown as RecordHistoryAnswer;
  return revisions.map(({ rev, change }) => [rev, change]);
};
async function edits({ d }: World, row: { id: string; rev: number }, values: JsonObject) {
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values };
  return (await d.phone.change('POST', `${PAGE}/records`, { op })) as unknown as RecordWritten;
}
/** The owner changes the words and takes that back. */
async function thinksAgain(w: World): Promise<void> {
  const { id, rev } = await edits(w, await rowOf(w), { text: 'We build rockets.' });
  await w.d.phone.change('POST', `/records/${id}/undo`, { rev });
}

/** A row that a bot has written and the owner has approved by hand, with all that has happened to it. */
export const trackers: Part = {
  ...{ name: 'trackers', letter: 'b' },
  talk: {
    [KEEPS]: [
      finds('tracker', 'upsert', {
        ...{ collection: 'answers', key: TOPIC, values: { text: WORDS, kind: 'prose' } },
      }),
      says('I keep it as a draft.'),
    ],
    [READS]: [finds('tracker', 'query', { collection: 'answers' }), says('There it is.')],
  },
  async put(w) {
    await w.ask(await w.thread(), KEEPS);
    await edits(w, await rowOf(w), { status: 'approved', as_of: '2027-01-04' });
    await thinksAgain(w);
    const { id, data } = await rowOf(w);
    return { id, data, history: await historyOf(w, id), wroteAt: writes(w), hasAim: true };
  },
  async tries(w, { id, data, history, wroteAt, hasAim }) {
    // Before migration 124 nobody could have an aim.
    if (hasAim === true)
      assert.deepEqual(
        w.d.host.store.readTx((r) => aimsIn(r, { space: SHELF.space }).map((x) => x.what)),
        [AIM],
        'the aim of the owner is lost',
      );
    // Before migration 76 the installation kept the row and its history alone.
    if (wroteAt !== undefined) {
      assert.ok(typeof wroteAt === 'number');
      knowsMails(w, wroteAt);
    }
    const { trackers: all } = await w.d.phone.call('GET', '/trackers');
    assert.deepEqual(
      (all as { space: string; slug: string; rows: number }[])
        .filter((x) => x.space === 'personal' && x.slug === 'answers')
        .map((x) => [x.slug, x.rows]),
      [['answers', 1]],
    );
    const row = await rowOf(w);
    assert.deepEqual([row.id, row.data], [id, data], 'the row is another one');
    const before = history as [number, string][];
    assert.deepEqual(
      (await historyOf(w, row.id)).slice(-before.length),
      before,
      'nobody knows any more what has happened to it',
    );
    // A bot is given what is approved, and nothing else.
    await w.ask(await w.thread(), READS);
    assert.ok(w.shown().includes(`"text":"${WORDS}"`), 'a bot does not find it');
    await thinksAgain(w);
    assert.deepEqual((await rowOf(w)).data, data, 'Undo does not bring the words back');
  },
};
