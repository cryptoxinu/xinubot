import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerTrigger } from '../../src/scheduler/registries.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { HOUR, type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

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
        ...{ describe: () => 'when a message comes', firedBy: 'owner' },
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
