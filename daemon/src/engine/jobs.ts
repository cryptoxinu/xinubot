import type { Engine } from './engine.ts';
import { SCHEDULE, jobs } from './registry.ts';
import { nextLocal, ownerZone } from './zone.ts';

const FAILURES_TOLD = 3;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MINUTE = 60_000;

/** The first due time after `at`. */
export function nextDue(schedule: string, at: number, zone: string): number {
  const m = SCHEDULE.exec(schedule);
  if (m === null) throw new RangeError(`no such schedule: ${schedule}`);
  const [, every, dailyHour, dailyMinute, day, weeklyHour, weeklyMinute] = m;
  if (every !== undefined) return at + Number(every) * MINUTE;
  if (day === undefined) return nextLocal(at, zone, Number(dailyHour), Number(dailyMinute));
  return nextLocal(at, zone, Number(weeklyHour), Number(weeklyMinute), DAYS.indexOf(day) + 1);
}

/**
 * The jobs of the daemon itself (rule 26): plain code, one at a time. The next due time is written before a job runs,
 * so that no due time runs twice, whatever happens in the middle.
 */
export class SystemJobs {
  readonly #e: Engine;
  readonly #ready = new Set<string>();
  #running = false;

  constructor(e: Engine) {
    this.#e = e;
  }

  /**
   * At a start, and when the clock was put back: a row for each registered job, with its due time kept when it was missed.
   * One later than the next time from now on was counted from a clock that ran ahead, and is counted anew.
   */
  reconcile(): void {
    const e = this.#e;
    e.store.tx((t) => {
      const now = e.clock.now();
      const zone = ownerZone(t);
      for (const name of jobs.keys()) {
        const schedule = jobs.get(name)?.schedule ?? '';
        const due = nextDue(schedule, now, zone);
        const row = t.prepare('SELECT schedule, next_due_at FROM system_jobs WHERE name = ?').get([name]);
        if (row?.['schedule'] === schedule && Number(row['next_due_at']) <= due) continue;
        t.prepare(
          `INSERT INTO system_jobs (name, schedule, next_due_at, failure_count, created_at) VALUES (?, ?, ?, 0, ?)
           ON CONFLICT (name) DO UPDATE SET schedule = excluded.schedule, next_due_at = excluded.next_due_at`,
        ).run([name, schedule, due, now]);
      }
    });
  }

  /** In `work`: a job may run once the module that registered it has had its first try, ready or off. */
  begin(): void {
    for (const name of jobs.keys()) {
      const module = this.#e.h.moduleOf('job', name);
      const own = module === null || module === 'engine';
      (own ? Promise.resolve({}) : this.#e.h.settled([module])).then(
        () => {
          this.#ready.add(name);
          this.#next();
        },
        (error: unknown) => this.#e.log.error('engine.job', error, { job: name }),
      );
    }
  }

  /** Whether a due time is later than the next one from now on. */
  #isAhead(): boolean {
    const now = this.#e.clock.now();
    return this.#e.store.readTx((r) => {
      const zone = ownerZone(r);
      return r
        .prepare(
          'SELECT schedule, next_due_at FROM system_jobs WHERE name IN (SELECT value FROM json_each(?))',
        )
        .all([JSON.stringify([...jobs.keys()])])
        .some((j) => Number(j['next_due_at']) > nextDue(String(j['schedule']), now, zone));
    });
  }

  #next(): void {
    const e = this.#e;
    if (this.#running || e.stopping || this.#ready.size === 0) return;
    if (this.#isAhead()) this.reconcile();
    const row = e.store.readTx((r) =>
      r
        .prepare(
          // A last run in the future: the clock was set back, and the due time was counted from the wrong one.
          `SELECT name, CASE WHEN last_run_at > ?2 THEN 0 ELSE next_due_at END AS due FROM system_jobs
           WHERE name IN (SELECT value FROM json_each(?1)) ORDER BY due, name LIMIT 1`,
        )
        .get([JSON.stringify([...this.#ready]), e.clock.now()]),
    );
    if (row === undefined) return;
    const due = Number(row['due']);
    e.wakes.set('job', due, () => {
      if (due > e.clock.now()) return this.#next();
      this.#running = true;
      void this.#run(String(row['name'])).finally(() => {
        this.#running = false;
        this.#next();
      });
    });
  }

  async #run(name: string): Promise<void> {
    const e = this.#e;
    const job = jobs.get(name);
    if (job === undefined) return;
    try {
      e.store.tx((t) => {
        const now = e.clock.now();
        t.prepare('UPDATE system_jobs SET next_due_at = ?, last_run_at = ? WHERE name = ?').run([
          ...[nextDue(job.schedule, now, ownerZone(t)), now, name],
        ]);
      });
      let failed = false;
      try {
        await job.fn();
      } catch (error) {
        failed = true;
        e.log.error('engine.job', error, { job: name });
      }
      e.store.tx((t) => {
        t.prepare(
          `UPDATE system_jobs SET last_result = ?, failure_count = CASE WHEN ? THEN failure_count + 1 ELSE 0 END
           WHERE name = ?`,
        ).run([failed ? 'failed' : 'done', failed ? 1 : 0, name]);
        const failures = Number(
          t.prepare('SELECT failure_count AS n FROM system_jobs WHERE name = ?').get([name])?.['n'],
        );
        if (failures === 0) e.health.report(t, `job.${name}`, 'ok');
        else if (failures >= FAILURES_TOLD)
          e.health.report(t, `job.${name}`, 'degraded', 'it failed three times');
      });
    } catch (error) {
      e.log.error('engine.job', error, { job: name });
      // Without its row it must not run: it would run again and again.
      await e.sleep('job-retry', MINUTE);
    }
  }
}
