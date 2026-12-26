import assert from 'node:assert/strict';
import { test } from 'node:test';
import { causeOf, registerTrigger } from '../../src/scheduler/registries.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { HOUR, type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { bySlack, triggersLab } from '../support/triggers-lab.ts';

const ACCOUNT = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ1';
const origins = (lab: SchedulerLab): unknown[] =>
  lab.b.read((r) =>
    r
      .prepare("SELECT origin FROM runs WHERE source = 'automation' ORDER BY id")
      .all([])
      .map((row) => row['origin']),
  );
const fire = (lab: SchedulerLab, slug: string, key: string): void => {
  lab.b.tx((x) => lab.b.port('fire')(x, id(slug), { key, labels: NO_LABELS }));
};

test("origin.jobs: a job that its time begins is the owner's, and one that a message fires is not", async (t) => {
  const lab = await schedulerLab(t, {
    wire: () =>
      registerTrigger('message', {
        ...{ check: () => undefined, arm: () => undefined, disarm: () => undefined },
        // Whatever it says of itself: a message is somebody else's word.
        ...{ describe: () => 'when a message comes', firedBy: 'owner' as const },
      }),
  });
  lab.b.tx((x) =>
    x
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'mail', 'Mail', 'ok', 0, 1, 1, 1, '{}', 0)`,
      )
      .run([ACCOUNT]),
  );
  const prompt = { prompt: 'Write about the day.', why: WHY };
  await lab.make(automation({ ...prompt, trigger: every('0 10 * * *') }));
  await lab.make(
    automation({ ...prompt, slug: 'by-mail', trigger: { kind: 'message', account: ACCOUNT, filter: [] } }),
  );
  await lab.pass(HOUR);
  assert.deepEqual(origins(lab), ['owner']);
  fire(lab, 'by-mail', 'first');
  await lab.pass(HOUR);
  assert.deepEqual(origins(lab), ['owner', 'job_fired']);
});

test('origin.shipped: a thing of the owner starts work of theirs, and what somebody else or another bot did does not', async (t) => {
  await triggersLab(t);
  const file = { kind: 'file' } as unknown as Trigger;
  const [web, registered] = ['web', 'registered'].map(
    (type) => ({ kind: 'event_source', source: { type } }) as unknown as Trigger,
  );
  for (const kind of ['file', 'calendar', 'tracker'])
    assert.equal(causeOf({ kind } as unknown as Trigger), 'owner_event', kind);
  assert.ok(web !== undefined && registered !== undefined);
  assert.equal(causeOf(web), 'owner_event');
  assert.equal(causeOf(registered), 'others_event');
  for (const kind of ['bot', 'webhook'])
    assert.equal(causeOf({ kind } as unknown as Trigger), 'others_event', kind);
  assert.equal(causeOf({ kind: 'group', any: [file, bySlack] }), 'others_event');
});
