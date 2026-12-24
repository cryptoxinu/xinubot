import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { type DaemonProcess, startDaemon } from './daemon-process.ts';
import type { FakeVault } from './fake-vault.ts';
import { freePort } from './program.ts';
import { ScriptedClients, type ScriptedDevice } from './scripted-client.ts';
import { tempRoot } from './temp-store.ts';

export interface Lived {
  phone: ScriptedDevice;
  threadId: string;
  data: string;
  /** Starts the daemon once more with the same Xinu Host, killed at this point. */
  start(fault?: string): Promise<DaemonProcess>;
  /** The daemon ends as Xinu Host ends it. */
  end(d: DaemonProcess): Promise<void>;
  vault: () => FakeVault;
}

/** A started daemon of its own process, as Xinu Host starts it, with a paired phone and a thread. */
export async function live(t: TestContext): Promise<Lived> {
  const data = tempRoot(t);
  const port = await freePort();
  let last: DaemonProcess | null = null;
  const start: Lived['start'] = async (fault) => {
    const secrets = last === null ? {} : Object.fromEntries(last.helper.secrets);
    const vault = last === null ? {} : { vault: last.helper.vault };
    const d = await startDaemon(t, {
      ...{ data, port, env: fault === undefined ? {} : { XINU_FAULT: fault } },
      helper: { fixtures: {}, secrets, ...vault },
    });
    last = d;
    await d.logged('module.ready');
    return d;
  };
  const end: Lived['end'] = async (d) => {
    await d.helper.call('daemon.shutdown', {});
    await d.ended;
  };
  const d = await start();
  const phone = new ScriptedClients(t, { port, clock: systemClock }).device('phone');
  const { qr } = await d.helper.call('daemon.pairing_begin', {});
  await phone.pair(qr);
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await end(d);
  return {
    ...{ phone, data, start, end, threadId: (thread as { id: string }).id },
    vault: () => last?.helper.vault as FakeVault,
  };
}

export const onDisk = (root: string): string =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .join('\n');

/** What the database holds, once nobody has it open. */
export function rowsOf(data: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(join(data, 'xinu.db'));
  try {
    return db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
