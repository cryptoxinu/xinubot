import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../../daemon/src/clock.ts';
import { Dialer } from '../../daemon/src/web/egress/dialer.ts';
import { EgressLog } from '../../daemon/src/web/egress/log.ts';
import { Http } from '../../daemon/src/web/http.ts';

/** The way out that the daemon has, with its guards, for a program that a maintainer or a job starts. */
export async function withWayOut<T>(fn: (http: Http) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-directory-'));
  try {
    const log = new EgressLog({
      ...{ path: join(folder, 'egress.jsonl'), clock: systemClock, room: () => undefined },
    });
    const dialer = new Dialer({ clock: systemClock, log, paused: () => false });
    return await fn(new Http({ dialer: () => dialer, clock: systemClock }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
