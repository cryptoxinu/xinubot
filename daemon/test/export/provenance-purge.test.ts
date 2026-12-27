import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayInWords } from '../../src/backup/whereabouts.ts';
import { ownerZone } from '../../src/engine/zone.ts';
import { exportsWith } from '../../src/export/rows.ts';
import { OLD_CHAT } from '../../src/memory/old-chats.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { exportLab, labelled } from '../support/export-lab.ts';
import { DAY } from '../support/jobs-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE } from '../support/temp-store.ts';

const saved = (id: string, space: string, at: number) => ({
  ...{ id, space, device_id: DEVICE, locks: '{}', state: 'saved' },
  ...{ created_at: at, taken_at: at, ended_at: at },
});

/** Distinct days so the notice identifies each copy unambiguously. */
async function purgeFromWork(x: MemoryTest, ref: string, at: number): Promise<void> {
  const work = at + DAY;
  insert(x.store, 'exports', [
    saved(x.e.newId('exp'), 'work', at - DAY),
    saved(x.e.newId('exp'), 'work', work),
    saved(x.e.newId('exp'), 'personal', at + 2 * DAY),
    { ...saved(x.e.newId('exp'), 'work', at + 3 * DAY), state: 'stopped' },
  ]);
  assert.deepEqual(
    x.store.readTx((r) => exportsWith(r, [ref])),
    [work],
  );

  const purger = x.port('purger');
  const gathered = await purger.gather([ref]);
  await purger.written(x.tx((tx) => purger.begin(tx, gathered, false)));
  await purger.idle();
  const notice = x.openCards('notice').find((c) => c.body['code'] === 'purge_done');
  assert.ok(notice, 'the purge produced a notice in the shared conversation');
  const text = textAt(notice.body, 'text');
  const day = dayInWords(work, x.store.readTx(ownerZone));
  assert.deepEqual(text.match(/An export of [^.]+\./g), [`An export of ${day} may still have this.`]);
}

for (const kind of ['message', 'conversation', 'import'] as const) {
  test(`export.purge: an earlier ${kind} goes by when it was imported, not when it was said`, async (t) => {
    const x = await memoryStart(t);
    x.chat({ space: 'work' });
    const at = x.clock.now() - 3 * DAY;
    const id = x.e.newId('och');
    const chat = 'harbour';
    const importId = 'imp_harbour';
    insert(x.store, 'imports', [
      { id: importId, kind: 'folder', state: 'ready', report: '{}', created_at: at - 2 * DAY },
    ]);
    insert(x.store, 'imported_chats', [
      {
        ...{ id, chat, position: 0, space: 'work', import_id: importId, created_at: at },
        ...{ speaker: 'owner', text: 'The lanterns are in the boathouse.', said_at: at - 365 * DAY },
      },
    ]);
    const refs = { message: id, conversation: `${OLD_CHAT}${chat}`, import: importId };
    await purgeFromWork(x, refs[kind], at);
    assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text <> ''"), 0);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), kind === 'message' ? 1 : 0);
  });
}

test('export.purge: an owner fact from a Work proposal names only the saved Work copy', async (t) => {
  const x = await memoryStart(t);
  const threadId = x.chat({ space: 'work' });
  const at = x.clock.now();
  const key = { scope: 'space:work', space: 'work', subject: 'owner', predicate: 'role' };
  const value = 'Harbour keeper';
  const id = x.propose({
    ...{ kind: 'fact', target: JSON.stringify(key), diff: value, source: { threadId } },
    ...{ origin: 'untrusted', tainted: true, spaces: ['work'] },
    change: {
      ...key,
      ...{ kind: 'fact', value, origin: 'untrusted', validFrom: at, source: 'msg_mail' },
      ...{ labels: { ...labelled('work'), untrusted: true }, knownTo: null, knownBy: 'rule' },
      ...{ sensitive: false, unsure: false },
    },
  });
  await x.route(
    'POST /proposals/{id}/resolve',
    { id },
    { decision: 'accept', clientOpId: id, scope: 'owner' },
  );
  const [fact] = x.rows();
  assert.ok(fact);
  assert.equal(fact.scope, 'owner');
  assert.equal(x.count('SELECT count(*) FROM facts WHERE space IS NULL AND source_msg = ?', id), 1);
  await x.away(3 * DAY);
  await purgeFromWork(x, fact.id, at);
  assert.deepEqual(x.rows(), []);
});

test('export.purge: owner facts follow their message and fall back to Personal for a missing source', async (t) => {
  const lab = await exportLab(t);
  const from = await lab.say(lab.chat('work', 'The mill'), 'I look after the mill.');
  const known = lab.fact({ value: 'Mill keeper', from });
  const unknown = lab.fact({ value: 'Baker', from: lab.newId('msg') });
  const work = lab.clock.now();
  const personal = work + DAY;
  insert(lab.store, 'exports', [
    saved(lab.newId('exp'), 'work', work),
    saved(lab.newId('exp'), 'personal', personal),
  ]);
  const copies = (ref: string): number[] => lab.store.readTx((r) => exportsWith(r, [ref]));
  assert.deepEqual(copies(known), [work]);
  assert.deepEqual(copies(unknown), [personal]);
});
