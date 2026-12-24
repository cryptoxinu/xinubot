import type { Engine } from './engine.ts';
import { archiveHooks, registerSystemJob } from './registry.ts';

const AFTER_MS = 7 * 24 * 60 * 60_000;

/** Hands each run that ended a week ago to whoever keeps something for it, once (rule 27). */
export async function archiveRuns(e: Engine): Promise<void> {
  const due = e.store.readTx((r) =>
    r
      .prepare('SELECT id FROM runs WHERE archived_at IS NULL AND ended_at <= ? ORDER BY ended_at')
      .all([e.clock.now() - AFTER_MS])
      .map((x) => String(x['id'])),
  );
  let failure: unknown;
  for (const id of due) {
    if (e.stopping) return;
    try {
      for (const hook of archiveHooks()) await hook(id);
      e.store.tx((t) => t.prepare('UPDATE runs SET archived_at = ? WHERE id = ?').run([e.clock.now(), id]));
    } catch (error) {
      // The others go on. This one stays for tomorrow.
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure as Error;
}

export function registerArchive(e: () => Engine): void {
  registerSystemJob('run-archive', 'daily@04:10', () => archiveRuns(e()));
}
