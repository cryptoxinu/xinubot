import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { noteContact } from '../../src/trackers/contact-times.ts';
import { putWaiting, takeWaiting } from '../../src/trackers/reading.ts';
import { columnsWith } from '../support/canary.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { MONEY, type TrackerLab, byHand, eur, trackerLab } from './support/lab.ts';

const CANARY = 'the boathouse at quokkatown';
const HAS = /quokkatown/i;
/** `isElsewhere`: no item of the daemon, such as a mail, which the lane that has read it names. */
async function purge(x: TrackerLab, refs: string[], isElsewhere = false): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  await p.written(x.tx((t) => (isElsewhere ? p.record(t, g) : p.begin(t, g, false))));
  await p.idle();
}
const mailbox = () =>
  fakeTool('mail', {
    get: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () => words(`{"id":"mail_1","text":"We meet at ${CANARY}."}`, { origin: 'untrusted' }),
    },
  });
/** A row whose next step is from a chat, changed since by the owner, taken back, and changed again. */
async function told(t: TestContext) {
  const x = await trackerLab(t, { tools: [mailbox()] });
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch', amount: eur(100) }))) as { id: string };
  const thread = x.chat();
  await x.does(thread, `Birch: we meet at ${CANARY}.`, [
    'tracker',
    {
      ...{ op: 'upsert', collection: 'pipeline', key: { firm: 'Birch' } },
      values: { next_step: `Meet at ${CANARY}`, stage: 'meeting' },
    },
  ]);
  await x.edit({ type: 'upsert', recordId: id, rev: 2, values: { next_step: 'Call them' } });
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY id DESC").get()?.['id']),
  );
  return { x, id, message };
}
const inTrackers = (x: TrackerLab): string[] =>
  columnsWith(x).filter((c) => /^(?:records|record_history|collections|proposals)\b/.test(c));

test('records.purge: what a message has brought into a row goes with it, out of every revision, and the rest stays', async (t) => {
  const { x, id, message } = await told(t);
  // It stands in the row's history alone now: as a value, and as what was there before a later change.
  assert.ok(inTrackers(x).length > 0);
  const card = await x.port('purger').card([message], '');
  assert.ok(
    card.items.some((i) => i.goesWith === true && i.kind === 'record'),
    JSON.stringify(card.items),
  );
  await purge(x, [message]);
  assert.deepEqual(inTrackers(x), []);
  assert.deepEqual(x.row(id).data, { firm: 'Birch', amount: eur(100), next_step: 'Call them' });
  assert.equal(x.revisions(id).length, 3);
  // Undo does not bring back what is gone, and says that it is.
  await assert.rejects(x.undo(id, x.row(id).rev), codeIs('not_found'));
  const { revisions } = (await x.history(id)) as { revisions: { gone?: boolean; changes: unknown[] }[] };
  assert.deepEqual(
    revisions.map((r) => r.gone === true),
    [false, true, false],
  );
  assert.doesNotMatch(JSON.stringify(revisions), HAS);
  // The row is still one to work with.
  const { rev } = x.row(id);
  await x.edit({ type: 'upsert', recordId: id, rev, values: { stage: 'passed' } });
  await x.undo(id, rev + 1);
  assert.equal(x.row(id).data['stage'], undefined);
});

test('records.purge: a value that an Undo brought back goes too, and a row of nothing else goes whole', async (t) => {
  const { x, id, message } = await told(t);
  await x.undo(id, 3);
  assert.match(x.row(id).data['next_step'] as string, HAS);
  await purge(x, [message]);
  assert.deepEqual([inTrackers(x), x.row(id).data], [[], { firm: 'Birch', amount: eur(100) }]);

  const thread = x.chat();
  await x.does(thread, `Add ${CANARY}.`, [
    'tracker',
    { op: 'upsert', collection: 'pipeline', key: { firm: CANARY }, values: {} },
  ]);
  const said = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY id DESC").get()?.['id']),
  );
  assert.equal(x.records().filter((r) => r.deletedAt === null).length, 2);
  await purge(x, [said]);
  assert.deepEqual(inTrackers(x), []);
  assert.equal(x.records().filter((r) => r.deletedAt === null).length, 1);
});

test('records.purge: the mail that a value is from takes it along, with the question whether to take it', async (t) => {
  const { x, id } = await told(t);
  const upsert = {
    ...{ op: 'upsert', collection: 'pipeline', key: { firm: 'Birch' }, source: 'mail_1' },
    values: { notes: `At ${CANARY}` },
  };
  await x.does(x.chat(), 'Note the mail.', ['mail', { op: 'get' }], ['tracker', upsert]);
  assert.equal(x.proposals().length, 1);
  assert.match(x.proposals()[0]?.diff ?? '', HAS);
  await purge(x, ['mail_1'], true);
  assert.deepEqual(x.proposals(), []);
  assert.equal(x.count("SELECT count(*) FROM proposals WHERE diff LIKE '%At the boathouse%'"), 0);
  // The row itself is named, and then nothing of it is left.
  await purge(x, [id]);
  assert.deepEqual(inTrackers(x), []);
  assert.deepEqual(x.row(id).data, {});
  assert.equal(x.count("SELECT count(*) FROM record_history WHERE after LIKE '%Birch%'"), 0);
});

/** Ends the daemon at this point of the work, inside its transaction, and starts it again. */
async function cutAt(x: TrackerLab, point: string, work: () => Promise<unknown>): Promise<void> {
  watchFaults((p) => {
    if (p === point) throw new Error('cut');
  });
  try {
    await assert.rejects(work, /cut/);
  } finally {
    watchFaults(null);
  }
  await x.crash();
}
test('records.crash: whatever the moment, a row and its history are both there or neither', async (t) => {
  const x = await trackerLab(t, { templates: [MONEY] });
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch', stage: 'lead' }))) as { id: string };
  const thread = x.chat();
  await x.tell(thread, 'Paid the plumber 240 euros.');
  for (const point of ['tracker_after_row', 'tracker_after_history', 'tracker_after_event']) {
    const same = (what: string): void => {
      const said = `${point}: ${what}`;
      assert.deepEqual([x.row(id).rev, x.row(id).data['stage']], [1, 'lead'], said);
      assert.equal(x.count('SELECT count(*) FROM record_history'), 1, said);
      assert.equal(x.count("SELECT count(*) FROM events WHERE type = 'record.changed'"), 1, said);
      // The tracker of a first row is not there without it, neither as a file nor in the list.
      assert.deepEqual(
        [x.count('SELECT count(*) FROM collections'), x.file('spaces/work/trackers/money-transactions.yaml')],
        [1, ''],
        said,
      );
    };
    await cutAt(x, point, () =>
      x.edit({ type: 'upsert', recordId: id, rev: 1, values: { stage: 'meeting' } }),
    );
    same('an edit');
    await cutAt(x, point, () =>
      x.use(thread, 'upsert', {
        ...{ collection: 'money-transactions', key: { day: '2027-01-04', payee: 'Plumber' } },
        values: { amount: eur(24_000) },
      }),
    );
    same('a first row');
  }
  assert.deepEqual(await x.undo(id, 1), { id, rev: 2, change: 'removed' });
});

test('contact.purge: both unread mails go with their sender across a restart', async (t) => {
  const x = await trackerLab(t);
  const id = 'ent_00000000000000000000000001';
  const shelf = { space: 'work', extractor: 'pipeline' };
  const handles = ['dana@firm.example'];
  const now = x.clock.now();
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
      VALUES (?, 'work', 'person', 'Dana', ?, 0, 'owner', '{}', ?)`,
    ).run([id, JSON.stringify(handles), now]);
    for (const n of [1, 2]) {
      const mail = {
        kind: 'mail' as const,
        accountId: 'acc_1',
        ref: `acc_1/t/m${n}`,
        at: now - 2 + n,
        handles,
      };
      noteContact(tx, { ...mail, space: shelf.space, now });
      putWaiting(tx, shelf, mail, now);
    }
  });
  const waiting = () => x.tx((tx) => takeWaiting(tx, shelf, { by: 'first', most: 20, now }));
  assert.equal(waiting().length, 2);
  await x.crash();
  await purge(x, [id]);
  await x.crash();
  assert.deepEqual(waiting(), []);
  assert.deepEqual(
    x.store.readTx((r) => r.prepare('SELECT ref FROM extracted_items').all()),
    [],
  );
});
