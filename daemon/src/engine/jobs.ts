import type { Engine } from './engine.ts';
import { SCHEDULE, jobs } from './registry.ts';
import { nextLocal, ownerZone } from './zone.ts';

const FAILURES_TOLD = 3;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MINUTE = 60_000;
/** A job that runs more often than this keeps its due time in memory: written each time, it would be a commit a minute. */
const WRITTEN_FROM_MS = 10 * MINUTE;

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
 * so that no due time runs twice, whatever happens in the middle. That of a job of a few minutes is only kept: after a
 * start its old row counts as missed, so it runs once then, and that costs less than a write each minute all day.
 */
export class SystemJobs {
  readonly #e: Engine;
  readonly #ready = new Set<string>();
  /** The due times that are in no row. */
  readonly #kept = new Map<string, number>();
  #running = false;

  constructor(e: Engine) {
    this.#e = e;
  }

  /** At a start: a row for each registered job, with its due time kept when it was missed. */
  reconcile(): void {
    const e = this.#e;
    e.store.tx((t) => {
      const now = e.clock.now();
      const zone = ownerZone(t);
      for (const name of jobs.keys()) {
        const schedule = jobs.get(name)?.schedule ?? '';
        const row = t.prepare('SELECT schedule FROM system_jobs WHERE name = ?').get([name]);
        if (row?.['schedule'] === schedule) continue;
        t.prepare(
          `INSERT INTO system_jobs (name, schedule, next_due_at, failure_count, created_at) VALUES (?, ?, ?, 0, ?)
           ON CONFLICT (name) DO UPDATE SET schedule = excluded.schedule, next_due_at = excluded.next_due_at`,
        ).run([name, schedule, nextDue(schedule, now, zone), now]);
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

  #next(): void {
    const e = this.#e;
    if (this.#running || e.stopping || this.#ready.size === 0) return;
    const rows = e.store.readTx((r) =>
      r
        .prepare(
          'SELECT name, next_due_at FROM system_jobs WHERE name IN (SELECT value FROM json_each(?)) ORDER BY name',
        )
        .all([JSON.stringify([...this.#ready])]),
    );
    const [next] = rows
      .map((r) => ({
        name: String(r['name']),
        at: this.#kept.get(String(r['name'])) ?? Number(r['next_due_at']),
      }))
      .sort((a, b) => a.at - b.at);
    if (next === undefined) return;
    e.wakes.set('job', next.at, () => {
      this.#running = true;
      void this.#run(next.name).finally(() => {
        this.#running = false;
        this.#next();
      });
    });
  }

  async #run(name: string): Promise<void> {
    const e = this.#e;
    const job = jobs.get(name);
    if (job === undefined) return;
    const now = e.clock.now();
    const every = Number(SCHEDULE.exec(job.schedule)?.[1]) * MINUTE;
    try {
      if (every < WRITTEN_FROM_MS) this.#kept.set(name, now + every);
      else
        e.store.tx((t) => {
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
      const last = e.store.readTx((r) =>
        r.prepare('SELECT last_result, failure_count FROM system_jobs WHERE name = ?').get([name]),
      );
      // One that ends as it did before has nothing to say.
      if (!failed && last?.['last_result'] === 'done' && last['failure_count'] === 0) return;
      e.store.tx((t) => {
        t.prepare(
          `UPDATE system_jobs SET last_run_at = ?, last_result = ?,
             failure_count = CASE WHEN ? THEN failure_count + 1 ELSE 0 END WHERE name = ?`,
        ).run([now, failed ? 'failed' : 'done', failed ? 1 : 0, name]);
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
