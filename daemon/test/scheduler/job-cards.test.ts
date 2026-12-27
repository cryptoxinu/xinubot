import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardKind, DigestCard } from '@xinu/proto';
import { type JobOutput, jobNames, registerJob } from '../../src/scheduler/registries.ts';
import { REMINDER } from '../../src/scheduler/reminder-job.ts';
import { FOLLOW } from '../../src/sheet-links/starts.ts';
import { isMaker } from '../../src/store/index.ts';
import { FRIDAY_JOB } from '../../src/trackers/friday.ts';
import { REMIND_JOB } from '../../src/trackers/reminders.ts';
import { automation, every } from '../support/automations.ts';
import { sample } from '../support/routes.ts';
import { HOUR, schedulerLab } from '../support/scheduler-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What each job of the daemon hands over beside words. Whoever registers one says it here. */
const SHOWS: Readonly<Record<string, readonly CardKind[]>> = {
  [REMINDER]: ['reminder'],
  [FOLLOW]: [],
  [FRIDAY_JOB]: ['table'],
  [REMIND_JOB]: ['digest'],
};

test('job.cards: what any job of the daemon can show is taken from code by the apps', async (t) => {
  await wholeDaemon(t, []);
  assert.deepEqual(jobNames().toSorted(), Object.keys(SHOWS).toSorted());
  for (const kind of new Set<CardKind>(['text', ...Object.values(SHOWS).flat()]))
    assert.ok(isMaker('engine', kind), kind);
});

test('job.shown: the words and the cards of a job come from code, and each reaches the owner', async (t) => {
  const out: Record<string, JobOutput> = {
    words: { result: 'report', text: 'Three lamps are left.' },
    cards: {
      result: 'report',
      cards: [
        { kind: 'table', body: { columns: ['Lamp'], rows: [['One']] } },
        { kind: 'digest', body: sample<DigestCard>('DigestCard') },
      ],
    },
  };
  const lab = await schedulerLab(t, {
    wire() {
      for (const [name, o] of Object.entries(out)) registerJob(name, () => Promise.resolve(o));
    },
  });
  for (const slug of Object.keys(out))
    await lab.make(automation({ slug, trigger: every('0 10 * * *'), job: { runner: slug, params: {} } }));
  await lab.pass(HOUR);
  const shown = lab.b.read((r) =>
    r
      .prepare(
        'SELECT c.kind, c.created_by FROM cards c JOIN deliveries d ON d.card_id = c.id ORDER BY c.kind',
      )
      .all([])
      .map((c) => [c['kind'], c['created_by']]),
  );
  assert.deepEqual(
    shown,
    ['digest', 'table', 'text'].map((kind) => [kind, 'engine']),
  );
});
