import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faultPoints, watchFaults } from '../../src/engine/fault.ts';
import type { Occurrence } from '../../src/scheduler/rows.ts';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { HOUR, MINUTE, type SchedulerLab, schedulerLab, tells } from '../support/scheduler-lab.ts';

const KILLS = 100;
/** So many of its points one firing of both comes by, from the clock until each is settled. */
const POINTS = 18;
const HALF_HOURLY = every('*/30 * * * *');
/** Each point of the scheduler, and those of the engine when it takes up a run and ends it. */
const isNear = (point: string): boolean => /_occ_|_terminal_|_lease_/.test(point);

/**
 * Lets the process die at the nth point from now: its database is closed under it, in the middle of a transaction too, so
 * nothing that it does after that is written. Says where that was.
 */
function dieAt(lab: SchedulerLab, nth: number): { where: () => string | null } {
  let where: string | null = null;
  let left = nth;
  watchFaults((point) => {
    if (where !== null || !isNear(point) || --left > 0) return;
    where = point;
    const { f } = lab.b;
    const abandon = f.abandon.bind(f);
    f.abandon();
    // It is gone, so the crash that follows has nothing to put away.
    f.abandon = () => void (f.abandon = abandon);
    throw new Error(`killed at ${point}`);
  });
  return { where: () => where };
}

test('occurrence.at_most_once: a hundred kills, and each firing is done once and none is lost', async (t) => {
  t.after(() => watchFaults(null));
  const lab = await schedulerLab(t);
  lab.scripts.answer = (j) =>
    j.script.source === 'report'
      ? { result: 'report', text: `It is ${new Date(j.input.dueAt).toISOString()}.`, state: j.input.dueAt }
      : { wake: true, context: 'There is something.' };
  const hasTold = (run: string): boolean =>
    lab.b.read((r) => r.prepare('SELECT 1 AS n FROM cards WHERE run_id = ?').get([run])) !== undefined;
  // As the real one, which finds in its steps that the card is there when it died after it.
  lab.b.worker.usual = (ctx) => (hasTold(ctx.run.id) ? { state: 'succeeded' } : tells('Seen to.')(ctx));
  const sh = 'sh' as const;
  await lab.make(
    automation({ slug: 'script', trigger: HALF_HOURLY, script: { language: sh, source: 'report' } }),
  );
  await lab.make(
    automation({
      ...{ slug: 'prompt', trigger: HALF_HOURLY, prompt: 'See to it.' },
      ...{ gate: { language: sh, source: 'gate' }, budget: { perRunMicro: 1, perDayMicro: 1000 } },
    }),
  );
  const began = lab.b.clock.now();
  const places = new Map<string, number>();
  const opened = (): void =>
    lab.b.tx((x) => void x.prepare('UPDATE automations SET unread_count = 0').run([]));
  let kills = 0;
  for (let round = 0; kills < KILLS; round++) {
    assert.ok(round < 3 * KILLS, 'it dies whenever something is done');
    const death = dieAt(lab, 1 + (round % POINTS));
    for (let i = 0; i < 6 && death.where() === null; i++) await lab.pass(6 * MINUTE).catch(() => undefined);
    const where = death.where();
    watchFaults(null);
    if (where === null) {
      opened();
      continue;
    }
    kills += 1;
    places.set(where, (places.get(where) ?? 0) + 1);
    await lab.b.crash();
    opened();
  }
  await lab.pass(10 * MINUTE, MINUTE);
  await rest();
  const never = faultPoints().filter((p) => p.includes('_occ_') && !places.has(p));
  assert.deepEqual(never, [], `it died at each point of the scheduler: ${JSON.stringify([...places])}`);

  const times = Math.floor((lab.b.clock.now() - began) / (HOUR / 2));
  for (const slug of ['script', 'prompt']) {
    const all = lab.all(slug);
    assert.equal(new Set(all.map((o) => o.key)).size, all.length);
    assert.equal(all.length, times, `${slug}: every firing has its row`);
    const strange = all.filter((o: Occurrence) => !['done', 'coalesced'].includes(o.state));
    assert.deepEqual(strange, [], slug);
  }
  const done = (slug: string): number => lab.states(slug).filter((s) => s === 'done').length;
  const texts = lab.told('text');
  const reports = texts.filter((x) => x.startsWith('It is '));
  assert.equal(new Set(reports).size, reports.length, 'no report twice');
  assert.equal(reports.length, done('script'), 'delivery.once: one card for each that ran');
  assert.equal(texts.length - reports.length, done('prompt'));
  const runs = lab.runs();
  assert.equal(new Set(runs.map((r) => r.occurrence)).size, runs.length, 'no firing has two runs');
  assert.equal(runs.length, done('prompt'));
  const deliveries = lab.b.read((r) =>
    r
      .prepare('SELECT occurrence_id FROM deliveries')
      .all([])
      .map((x) => String(x['occurrence_id'])),
  );
  assert.equal(new Set(deliveries).size, deliveries.length);
});
