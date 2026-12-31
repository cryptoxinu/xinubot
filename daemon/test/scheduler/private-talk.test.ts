import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { UpcomingAnswer } from '@xinu/proto';
import { Visibility, frameFor } from '../../src/gateway/private.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import { DAY, HOUR, schedulerLab } from '../support/scheduler-lab.ts';
import type { Signer } from '../support/signer.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const SECRET = 'Buy the ring';

async function start(t: TestContext) {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const mac = b.device('A Mac');
  const talk = b.thread('personal');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, talk]));
  const from: Asked = {
    ...{ bot: 'primary', by: 'bot', provenance: 'user', labels: NO_LABELS, given: [], threadId: talk },
  };
  /** Every event as this device gets it. */
  const heardBy = (by: Signer): string => {
    const store = b.f.store ?? assert.fail('it has not begun');
    const events = store.readEvents({ after: 0, limit: 100_000 });
    return b.read((r) => {
      const seen = new Visibility(r, by.deviceId);
      return JSON.stringify(events.map((e) => frameFor(e, seen, store, by.deviceId)));
    });
  };
  return {
    ...{ lab, b, mac, talk, from, heardBy },
    remind: (text: string, at: string, asked: Asked = from) =>
      b.tx((x) => b.port('reminders').make(x, { space: 'personal', text, when: { at } }, asked)),
    putAway: (): void =>
      b.tx((x) => void x.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([talk])),
  };
}

test('schedule.private_talk: reminders of a talk that was put away ring in one of its device, and no other hears of them', async (t) => {
  const { lab, b, mac, talk, remind, putAway, heardBy } = await start(t);
  const made = remind(SECRET, '2027-01-19T09:00');
  remind('Water the plants', '2027-01-19T09:00', {
    ...{ bot: 'primary', by: 'owner', provenance: 'user', labels: NO_LABELS, given: [] },
  });
  putAway();
  const texts = async (by: Signer): Promise<string[]> =>
    (await b.route<UpcomingAnswer>('GET /reminders/upcoming', { query: {} }, b.context(by))).firings
      .map((f) => f.text)
      .toSorted();
  assert.deepEqual(
    [await texts(b.phone), await texts(mac)],
    [[SECRET, 'Water the plants'], ['Water the plants']],
  );

  await lab.pass(DAY + HOUR, HOUR);
  const cards = b.read((r) =>
    r
      .prepare(
        `SELECT json_extract(c.body, '$.text') AS text, h.private_to FROM cards c JOIN threads h ON h.id = c.thread_id
         WHERE c.kind = 'reminder' ORDER BY 1`,
      )
      .all([]),
  );
  assert.deepEqual(
    cards.map((c) => [c['text'], c['private_to']]),
    [
      [SECRET, b.phone.deviceId],
      ['Water the plants', null],
    ],
  );
  const { threadId } = lab.stored(made.slug);
  assert.notEqual(threadId, talk);
  assert.ok(heardBy(b.phone).includes(SECRET));
  assert.equal(heardBy(mac).includes(SECRET), false);
  assert.equal(heardBy(mac).includes(made.slug), false, 'not even its short name');
  // The next one comes beside the first.
  const next = remind('And a box', '20m');
  await lab.pass(HOUR);
  assert.equal(lab.stored(next.slug).threadId, threadId);
});
