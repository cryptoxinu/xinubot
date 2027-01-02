import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Asked } from '../../src/scheduler/versions.ts';
import { purgeModule } from '../../src/memory/purge/module.ts';
import { shownTo } from '../../src/memory/purge/shown.ts';
import { automation } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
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
  const threadId = b.newId('thr');
  const said = b.tx((x) => {
    x.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'personal', '', 1, ?, '[]', 0)`,
    ).run([threadId, JSON.stringify(NO_LABELS)]);
    return x.acceptOwnerMessage({
      ...{ deviceId: b.phone.deviceId, clientOpId: 'said', threadId },
      blocks: [{ type: 'text', text: words, inputKind: 'typed' }],
    });
  });
  await rest();
  return { lab, from, threadId, message: said.messageId, run: said.runId };
}
async function forget(lab: SchedulerLab, refs: string[], also: boolean): Promise<void> {
  const p = lab.b.port('purger');
  // A few words may be of something else, so their places stand by themselves on the card.
  const { places, mayHold } = await p.card(refs, lab.b.phone.deviceId);
  const g = await p.gather([...refs, ...(also ? [...places, ...mayHold].map((i) => i.ref) : [])]);
  lab.b.tx((t) => p.begin(t, g, false));
  await p.resume();
}

test('purge.reminder: one that names what is forgotten never comes, and the others do', async (t) => {
  const { lab, from, message } = await start(t, 'the quokkatown ledger');
  const make = (text: string) =>
    lab.b.tx((x) =>
      lab.b.port('reminders').make(x, { space: 'personal', text, when: { at: '2027-01-19T09:00' } }, from),
    );
  const [gone, stays] = [make('Look at the quokkatown ledger'), make('Water the plants')];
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

test('purge.private: what was asked for in a talk of one device is named on the card of no other', async (t) => {
  const { lab, from, threadId, run } = await start(t, 'the quokkatown ledger');
  const { b } = lab;
  await lab.make(automation(), { ...from, threadId });
  await lab.make(automation({ slug: 'tide' }), from);
  const draft = b.newId('prp');
  b.tx((x) => {
    x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, threadId]);
    x.prepare(
      `INSERT INTO mandate_drafts (id, mandate_id, bot, space, why, base_revision, draft, labels, untrusted, run_id, state,
         created_at) VALUES (?, 'mnd_x', 'primary', 'personal', 'new', 0, '{}', '{}', 0, ?, 'open', 0)`,
    ).run([draft, run]);
  });
  const refs = ['aut:primary/shop', 'aut:primary/tide', `mdr:${draft}`];
  // None of them is a file, so nobody reads the store.
  const store = null as never;
  const seenBy = (deviceId: string): string[] =>
    b.read((r) =>
      refs.filter(shownTo(r, { store, root: '', deviceId, now: 0, digest: () => '', kept: new Set() })),
    );
  assert.deepEqual(seenBy(b.phone.deviceId), refs);
  assert.deepEqual(seenBy('dev_another'), ['aut:primary/tide']);
});
