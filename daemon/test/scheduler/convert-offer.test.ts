import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { digestOf } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import type { ProposalQueue } from '../../src/bots/proposals.ts';
import { WHY, automation } from '../support/automations.ts';
import { LIST, TELL, days, runOf } from '../support/convert-lab.ts';
import { rest } from '../support/engine-start.ts';
import { wireAccess, manifests } from '../support/full-access.ts';
import { type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import type { Script } from '../support/scripted-worker.ts';

async function start(t: TestContext): Promise<SchedulerLab> {
  const lab = await schedulerLab(t);
  await lab.make(automation({ prompt: 'Look what is new.', why: WHY }));
  return lab;
}
const offers = ({ b }: SchedulerLab) =>
  b
    .cards('proposal')
    .map((c) => ({ id: c.body['proposalId'] as string, state: c.state, says: c.body['oneLine'] as string }))
    .filter((o) => /This can run as code|A check in code/.test(o.says));
const different = (lab: SchedulerLab) => (i: number) => runOf(lab, ...(i % 2 ? [LIST, LIST] : [LIST]), TELL);

test('convert.offer: the same reads and a message ten times can run as code', async (t) => {
  const lab = await start(t);
  await days(lab, 9, () => runOf(lab, LIST, TELL));
  assert.deepEqual(offers(lab), [], 'nine are too few');
  await days(lab, 2, () => runOf(lab, LIST, TELL));
  const [offer, ...more] = offers(lab);
  assert.deepEqual(more, []);
  assert.match(
    offer?.says ?? '',
    /can run as code, without a model\. It cost 0\.00 dollars in the last 30 days\./,
  );
  assert.ok(
    lab.runs().every((r) => r.occurrence !== null),
    'nobody was asked for it',
  );

  // "Convert" begins a turn of the owner, in words of ours.
  const p = lab.b.port('proposals') as ProposalQueue;
  const given = lab.b.read((r) => p.find(r, offer?.id ?? ''));
  assert.ok(given);
  const taken = lab.b.tx((x) =>
    lab.b.port('automationApplier').accept(x, given, { deviceId: lab.b.phone.deviceId }),
  );
  assert.deepEqual(taken, {});
  await rest();
  const [said] = lab.b.read((r) =>
    r.prepare("SELECT blocks, thread_id FROM messages WHERE source = 'owner'").all([]),
  );
  assert.match(String(said?.['blocks']), /Change your automation `shop`\. Write its work as a script/);
  assert.equal(said?.['thread_id'], lab.stored().threadId);
  assert.equal(lab.b.worker.seen.at(-1)?.run.attended, true);
});

test('convert.offer: eight of ten with nothing to do ask for a check, and "Not now" holds for 30 days', async (t) => {
  const lab = await start(t);
  await days(lab, 11, (i) => runOf(lab, ...(i % 2 ? [LIST, LIST] : [LIST]), ...(i === 4 ? [TELL] : [])));
  const [offer] = offers(lab);
  assert.match(offer?.says ?? '', /A check in code can look first/);
  const p = lab.b.port('proposals') as ProposalQueue;
  const c = { deviceId: lab.b.phone.deviceId } as Parameters<ProposalQueue['resolve']>[3];
  lab.b.tx((x) => p.resolve(x, offer?.id ?? '', { decision: 'reject' }, c));
  const quiet = (i: number): Script => runOf(lab, ...(i % 2 ? [LIST, LIST] : [LIST]));
  await days(lab, 29, quiet);
  assert.equal(offers(lab).length, 1);
  await days(lab, 4, quiet);
  assert.deepEqual(
    offers(lab).map((o) => o.state === 'open'),
    [false, true],
  );
  // It is about the version that ran. A new one makes it void.
  await lab.make(automation({ prompt: 'Look what is new today.', why: WHY }));
  assert.ok(offers(lab).every((o) => o.state !== 'open'));
});

test('convert.offer: runs that differ, and those that do more than read, are left alone', async (t) => {
  const lab = await start(t);
  await days(lab, 11, different(lab));
  assert.deepEqual(offers(lab), []);
  await days(lab, 11, () => runOf(lab, LIST, ['schedule', 'propose'], TELL));
  assert.deepEqual(offers(lab), []);
  await days(lab, 11, () => runOf(lab, TELL));
  assert.deepEqual(offers(lab), [], 'writing is the work of a model');
});

for (const full of [false, true])
  test(
    'ten matching reads of a taught task ' + (full ? 'start a trial under full access' : 'offer a system'),
    async (t) => {
      const lab = await schedulerLab(t, {
        wire(h) {
          h.provide('taskForm', () => ({ form: 'model', reason: 'A browser.' }));
          h.provide('beginTask', () => 'Check the price.');
          wireAccess(h, manifests(PRESENT), []);
        },
      });
      if (full) lab.b.item('thing_setting', 'full_access', { choice: 'on', manifest: digestOf(PRESENT) });
      await lab.make(
        automation({
          task: { name: 'grain', inputs: {} },
          budget: { perRunMicro: 50000, perDayMicro: 250000 },
        }),
      );
      const offersOfTask = () =>
        lab.b
          .cards('proposal')
          .filter(
            ({ body }) => typeof body['oneLine'] === 'string' && body['oneLine'].includes('build a system'),
          );
      const trials = () =>
        lab.b.read((r) =>
          r
            .prepare(
              "SELECT blocks FROM messages WHERE source='bot' AND role='system' AND blocks LIKE '%system.try%'",
            )
            .all([]),
        );
      await days(lab, 9, () => runOf(lab, LIST, TELL));
      assert.deepEqual([offersOfTask().length, trials().length], [0, 0]);
      await days(lab, 3, () => runOf(lab, LIST, TELL));
      assert.deepEqual([offersOfTask().length, trials().length], full ? [0, 1] : [1, 0]);
      if (full) {
        assert.match(String(trials()[0]?.['blocks']), /Do not turn it on/);
        return;
      }
      const queue = lab.b.port('proposals') as ProposalQueue;
      const proposalId = offersOfTask()[0]?.body['proposalId'];
      assert.ok(typeof proposalId === 'string');
      const offer = lab.b.read((r) => queue.find(r, proposalId));
      assert.ok(offer);
      lab.b.tx((tx) => lab.b.port('automationApplier').accept(tx, offer, { deviceId: lab.b.phone.deviceId }));
      await rest();
      const words = lab.b.read((r) =>
        r.prepare("SELECT blocks FROM messages WHERE source='owner' ORDER BY n DESC LIMIT 1").get([]),
      );
      assert.match(String(words?.['blocks']), /system\.try.*system\.propose/);
    },
  );
