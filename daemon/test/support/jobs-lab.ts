import type { HealthChanged } from '@xinu/proto';
import { Backups, type BackupsParts } from '../../src/backup/jobs.ts';
import { noteTested, placeOf } from '../../src/backup/known.ts';
import type { BackupLab } from './backup-lab.ts';

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

/** The jobs of the backup over a lab. A test of a set is a stand-in, unless `test` is given. */
export interface Jobs {
  b: Backups;
  /** Every test that was asked for, and what it says. */
  tests: { asked: (string | undefined)[]; ok: boolean };
  /** Without the word on each choice of a place, which every test of a run begins with. */
  notices: () => string[];
  /** The words of the notices with this code. */
  words: (code: string) => string[];
  health: (component?: string) => string[];
  hour: () => Promise<void>;
}
export function jobsOf(lab: BackupLab, more: Partial<BackupsParts> = {}): Jobs {
  const tests: Jobs['tests'] = { asked: [], ok: true };
  const b = new Backups({
    ...{ clock: lab.clock, log: lab.log, store: () => lab.store, audit: () => lab.audit, runner: lab.runner },
    destination: () => (lab.store.readTx((r) => placeOf(r)) === null ? null : lab.to),
    test: () => (set) => {
      tests.asked.push(set);
      const name = lab.runner.newestGood()?.name ?? '';
      if (tests.ok) lab.store.tx((tx) => noteTested(tx, name, lab.clock.now()));
      return Promise.resolve({ set: name, ok: tests.ok });
    },
    ledger: () => 'ok',
    ...more,
  });
  const all = (sql: string): Record<string, unknown>[] => lab.store.readTx((r) => r.prepare(sql).all());
  return {
    ...{ b, tests },
    notices: () =>
      all("SELECT json_extract(body, '$.code') AS c FROM cards WHERE kind = 'notice' ORDER BY rowid")
        .map((c) => String(c['c']))
        .filter((code) => code !== 'backup_place'),
    words: (code) =>
      all(
        `SELECT json_extract(body, '$.text') AS t FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = '${code}' ORDER BY rowid`,
      ).map((c) => String(c['t'])),
    health: (component = 'backup') =>
      all("SELECT payload FROM events WHERE type = 'health.changed' ORDER BY seq")
        .map((e) => JSON.parse(String(e['payload'])) as HealthChanged)
        .filter((p) => p.component === component)
        .map((p) => p.state),
    async hour() {
      await lab.clock.advance(HOUR);
      await b.housekeeping();
      await b.idle();
    },
  };
}
