import { jobs } from '../../src/engine/registry.ts';
import type { DaemonModule } from '../../src/host.ts';
import { retentionModule } from '../../src/retention/module.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { rest } from './engine-start.ts';
import type { MemoryTest } from './memory-start.ts';

/** The retention beside a test of memory, for its `modules`. */
export const withNights = (dir: DataDir): DaemonModule[] => [retentionModule({ dir })];

/** A night like any other: the one before was a day ago. */
export async function night(x: MemoryTest): Promise<void> {
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO meta (key, value, created_at) VALUES ('retention_at', ?, 0)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run([String(x.clock.now() - DAY_MS)]),
  );
  await jobs.get('retention')?.fn();
  await rest();
}
