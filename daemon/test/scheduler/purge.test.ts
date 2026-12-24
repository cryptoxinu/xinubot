import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Reminders } from '../../src/scheduler/reminders.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import { purgeModule } from '../../src/memory/purge/module.ts';
import { automation } from '../support/automations.ts';
import { DAY, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const ADDRESS = 'https://shop.example/lamp';

/** What the owner said, as a message that they forget later. */
async function start(t: TestContext, words: string) {
  const lab = await schedulerLab(t, { modules: (dir) => [purgeModule({ dir })] });
  const { b } = lab;
  const from: Asked = {
    ...{ bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], deviceId: b.phone.deviceId },
    provenance: 'user',
  };
  const message = b.tx((x) => {
    const threadId = b.newId('thr');
    x.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'personal', '', 1, ?, '[]', 0)`,
    ).run([threadId, JSON.stringify(NO_LABELS)]);
    const id = b.newId('msg');
    x.putMessage({
      ...{ id, threadId, role: 'owner', source: 'owner', origin: 'owner' },
      blocks: [{ type: 'text', text: words, inputKind: 'typed' }],
    });
    return id;
  });
  return { lab, from, message };
}
async function forget(lab: SchedulerLab, refs: string[], also: boolean): Promise<void> {
  const p = lab.b.port('purger');
  const { places } = await p.card(refs);
  const g = await p.gather([...refs, ...(also ? places.map((i) => i.ref) : [])]);
  lab.b.tx((t) => p.begin(t, g, false));
  await p.resume();
}

test('purge.reminder: one that names what is forgotten never comes, and the others do', async (t) => {
  const { lab, from, message } = await start(t, 'Remind me of the quokkatown ledger.');
  const make = (text: string) =>
    lab.b.tx((x) =>
      (lab.b.port('reminders') as Reminders).make(
        x,
        { space: 'personal', text, when: { at: '2027-01-19T09:00' } },
        from,
      ),
    );
  const [gone, stays] = [make('The quokkatown ledger'), make('Water the plants')];
  await forget(lab, [message], true);
  assert.deepEqual([lab.stored(gone.slug).enabled, lab.stored(stays.slug).enabled], [false, true]);
  await lab.pass(2 * DAY, DAY / 4);
  assert.deepEqual(
    lab.b.cards('reminder').map((c) => c.body['text']),
    ['Water the plants'],
  );
  assert.deepEqual(lab.notices('automation_changed'), [], 'nobody is asked about it');
});

test('purge.address: an address goes with the message that gave it, and nothing is read from it unasked', async (t) => {
  const { lab, from, message } = await start(t, `Look at ${ADDRESS} each day.`);
  const script = { language: 'sh', source: 'true', reads: [ADDRESS] } as const;
  const made = await lab.make(automation({ script: { ...script, reads: [ADDRESS] } }), {
    ...from,
    given: [{ url: ADDRESS, from: message }],
  });
  assert.equal(made.free, true);
  await forget(lab, [message], false);
  assert.deepEqual(lab.stored().addresses, []);
  await lab.pass(DAY);
  assert.deepEqual(lab.states(), ['skipped']);
  assert.equal(lab.scripts.seen.length, 0);
  assert.equal(lab.notices('automation_changed').length, 1);
});
