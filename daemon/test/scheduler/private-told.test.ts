import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AttentionLessAnswer } from '@xinu/proto';
import { classIdOf } from '../../src/attention/classes.ts';
import { attentionModule } from '../../src/attention/module.ts';
import type { Proposal } from '../../src/bots/proposals.ts';
import { convert } from '../../src/scheduler/convert-offer.ts';
import { firingIdOf } from '../../src/scheduler/reminder-job.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

const GIFT = {
  name: 'The gift',
  slug: 'gift',
  trigger: every('0 12 * * *'),
  prompt: 'Look for it.',
  why: WHY,
};

/** A phone with a talk of its own and a shared one, a Mac, and what each hears of. */
async function start(t: TestContext) {
  const lab = await schedulerLab(t, { modules: () => [attentionModule()], needs: ['attention'] });
  const { b } = lab;
  const mac = b.device('A Mac');
  const [open, own] = [b.thread('personal'), b.thread('personal')];
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, own]));
  return {
    ...{ lab, b, mac, open, own },
    remind: (text: string, threadId: string): string =>
      b.tx((x) =>
        b
          .port('reminders')
          .make(
            x,
            { space: 'personal', text, when: { at: '3h' } },
            { bot: 'primary', by: 'bot', provenance: 'user', labels: NO_LABELS, given: [], threadId },
          ),
      ).slug,
    /** For whom the cards with these words are. Null: for all. */
    cards: (words: string): unknown[] =>
      b.read((r) =>
        r
          .prepare(
            `SELECT h.private_to AS whose FROM cards c JOIN threads h ON h.id = c.thread_id
             WHERE instr(c.body, ?) > 0 ORDER BY c.rowid`,
          )
          .all([words])
          .map((c) => c['whose']),
      ),
  };
}

test('told.gone: a device that still holds a reminder hears its words only where it may see it', async (t) => {
  const { lab, b, mac, own, remind } = await start(t);
  const slug = remind('Buy the ring', own);
  const s = lab.stored(slug);
  const firing = firingIdOf(s, s.nextKey ?? assert.fail('it has a time'));
  b.tx((x) => {
    for (const device of [mac.deviceId, b.phone.deviceId])
      x.prepare(
        `INSERT INTO held_firings (device_id, firing_id, rev, created_at, due_at, is_backup, outdated_since)
         VALUES (?, ?, 'old', 0, ?, 0, 1)`,
      ).run([device, firing, s.nextDueAt]);
    b.port('reminders').remove(x, s, b.phone.deviceId);
  });
  const says = (deviceId: string): string | null =>
    b.read((r) => b.port('heldFirings').instead(r, deviceId, firing));
  assert.equal(says(b.phone.deviceId), '“Buy the ring” was removed.');
  assert.equal(says(mac.deviceId), 'This reminder does not come any more.');
});

test('told.convert: the turn that makes code of private work begins in its own talk, wherever it reports', async (t) => {
  const { lab, b, open, own } = await start(t);
  await lab.make(automation(GIFT), { by: 'bot', threadId: own });
  b.tx((x) => x.prepare("UPDATE automations SET thread_id = ? WHERE slug = 'gift'").run([open]));
  const offer = (n: number): Proposal =>
    ({ id: `prp_${n}`, change: { convert: { ...id('gift'), to: 'code' } } }) as unknown as Proposal;
  const turn = b.tx((x) => convert(x, offer(1), b.phone.deviceId));
  await rest();
  assert.equal(turn?.threadId, own);
  const said = b.read((r) => r.prepare("SELECT thread_id FROM messages WHERE role = 'owner'").all([]));
  assert.deepEqual(
    said.map((m) => m['thread_id']),
    [own],
  );
  b.tx((x) => x.prepare("UPDATE automations SET origin_thread = 'thr_gone' WHERE slug = 'gift'").run());
  assert.throws(() => b.tx((x) => convert(x, offer(2), b.phone.deviceId)), codeIs('not_found'));
});

test('told.done: the line that something is done stands in a talk of whoever it is for', async (t) => {
  const { lab, b, own, open, cards, remind } = await start(t);
  const tell = (slug: string, text: string): void =>
    b.tx((x) => b.port('reminderWords').tellDone(x, lab.stored(slug), text));
  const [ring, milk] = [remind('Buy the ring', own), remind('Milk', open)];
  tell(ring, 'The ring is done.');
  tell(milk, 'The milk is done.');
  assert.deepEqual(cards('The ring is done'), [b.phone.deviceId]);
  assert.deepEqual(cards('The milk is done'), [null]);
  b.tx((x) => x.prepare("UPDATE automations SET origin_thread = 'thr_gone' WHERE slug = ?").run([ring]));
  tell(ring, 'It is done, for nobody.');
  assert.deepEqual(cards('for nobody'), []);
});

test('told.less: a class of private work is there for its own device alone', async (t) => {
  const { lab, b, mac, open, own } = await start(t);
  await lab.make(automation(GIFT), { by: 'bot', threadId: own });
  await lab.make(automation({ slug: 'tide', name: 'The tide' }));
  b.tx((x) => x.prepare("UPDATE automations SET thread_id = ? WHERE slug = 'gift'").run([open]));
  let n = 0;
  const less = async (slug: string, by: typeof mac): Promise<string> => {
    const body = { clientOpId: `less-${++n}`, itemId: classIdOf(id(slug)), word: 'less' };
    return (await b.route<AttentionLessAnswer>('POST /attention/less', { body }, b.context(by))).word;
  };
  assert.equal(await less('gift', b.phone), 'less');
  assert.equal(await less('tide', mac), 'less');
  await assert.rejects(less('gift', mac), codeIs('not_found'));
});
