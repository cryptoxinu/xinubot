import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardKind, DigestCard } from '@xinu/proto';
import { NEWS_JOB } from '../../src/news/job.ts';
import { DISK_ROOM } from '../../src/scheduler/ready/free-disk.ts';
import { type JobOutput, jobNames, registerJob } from '../../src/scheduler/registries.ts';
import { stateOf } from '../../src/scheduler/occurrences.ts';
import { SYSTEM_JOB } from '../../src/systems/job.ts';
import { REMINDER } from '../../src/scheduler/reminder-job.ts';
import { FOLLOW } from '../../src/sheet-links/starts.ts';
import { isMaker } from '../../src/store/index.ts';
import { FRIDAY_JOB } from '../../src/trackers/friday.ts';
import { LIST_JOB } from '../../src/trackers/list-job.ts';
import { REMIND_JOB } from '../../src/trackers/reminders.ts';
import { automation, every } from '../support/automations.ts';
import { sample } from '../support/routes.ts';
import { DAY, HOUR, schedulerLab } from '../support/scheduler-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What each job of the daemon hands over beside words. Whoever registers one says it here. */
const SHOWS: Readonly<Record<string, readonly CardKind[]>> = {
  [DISK_ROOM]: [],
  [REMINDER]: ['reminder'],
  [NEWS_JOB]: [],
  [FOLLOW]: [],
  [FRIDAY_JOB]: ['table'],
  [LIST_JOB]: ['table'],
  [REMIND_JOB]: ['digest'],
  [SYSTEM_JOB]: ['text'],
  house: ['house', 'notice'],
};

test('job.cards: what any job of the daemon can show is taken from code by the apps', async (t) => {
  await wholeDaemon(t, []);
  assert.deepEqual(jobNames().toSorted(), Object.keys(SHOWS).toSorted());
  for (const kind of new Set<CardKind>(['text', ...Object.values(SHOWS).flat()]))
    assert.ok(isMaker('engine', kind), kind);
});

test('job.shown: the words and the cards of a job come from code, and each reaches the owner', async (t) => {
  const cards: JobOutput = {
    result: 'report',
    cards: [
      { kind: 'table', body: { columns: ['Lamp'], rows: [['One']] } },
      { kind: 'digest', body: sample<DigestCard>('DigestCard') },
    ],
  };
  const lab = await schedulerLab(t, {
    disk: () => Promise.resolve({ free: 19e9, total: 500e9 }),
    wire() {
      registerJob('cards', () => Promise.resolve(cards));
    },
  });
  const trigger = every('0 10 * * *');
  await lab.make(automation({ slug: 'disk', trigger, job: { runner: DISK_ROOM, params: { leastGb: 20 } } }));
  await lab.make(automation({ slug: 'cards', trigger, job: { runner: 'cards', params: {} } }));
  await lab.pass(HOUR);
  assert.match(lab.told('text')[0] ?? '', /^Your Mac has 19 GB free of 500 GB\./);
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

test('job.private: what its readers may not hear of any more when it would be told, nobody is told', async (t) => {
  let mayTell = false;
  const found: JobOutput = {
    ...{ result: 'report', text: 'The lamp is on.', state: { seen: 1 } },
    mayTell: () => mayTell,
  };
  const lab = await schedulerLab(t, {
    wire() {
      registerJob('of_a_talk', () => Promise.resolve(found));
    },
  });
  const job = { runner: 'of_a_talk', params: {} };
  await lab.make(automation({ slug: 'lamp', trigger: every('0 10 * * *'), job }));
  const state = () => lab.b.read((r) => stateOf(r, { bot: 'primary', slug: 'lamp' }));
  await lab.pass(HOUR);
  assert.deepEqual([lab.states('lamp'), lab.told('text'), state()], [['gated_out'], [], null]);
  mayTell = true;
  await lab.pass(DAY, HOUR);
  assert.deepEqual(lab.told('text'), ['The lamp is on.']);
  assert.deepEqual(state(), { seen: 1 });
});
