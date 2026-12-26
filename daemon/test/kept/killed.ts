import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { type DaemonProcess, startDaemon } from '../support/daemon-process.ts';
import { HostMemory } from '../support/host-memory.ts';
import { GONE } from '../support/on-end.ts';
import { type Opened, openFolder, readBeside, secretsOf, vaultOf } from './beside.ts';
import { NOW, unpacked } from './installation.ts';

const LATE = new URL('./late.ts', import.meta.url).href;
/** Before the backup of the night is due, so that only the last start finds it left out. */
const SOON_MS = 5 * 60_000;
/** The steps of a start behind the migrations, at whose end the power goes. */
const STEPS = ['store', 'serve', 'work'];

/** What Xinu Host gives a daemon that runs as a process of its own on this folder. */
async function hostOf(folder: string) {
  const { seed, mac } = readBeside(folder);
  const { identity, backup } = await secretsOf(seed);
  const data = join(folder, 'data');
  return {
    data,
    helper: {
      ...{ fixtures: {}, appVersion: NOW, memory: HostMemory.from(mac.memory) },
      vault: vaultOf(seed, mac.vault),
      secrets: { ...mac.secrets, 'daemon.identity': identity, 'backup.key': backup },
      backup: { root: join(folder, 'disk'), data },
    },
  };
}

function migrationsIn(database: string): number {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return db.prepare("SELECT 1 FROM meta WHERE key LIKE 'migration:%'").all().length;
  } finally {
    db.close();
  }
}

/** (g) The Mac loses its power in every new migration, behind each of them, and at the end of three steps of the start. */
export async function openKilled(t: TestContext, packed: Buffer): Promise<Opened> {
  const { folder, database } = unpacked(t, packed);
  const start = async (point?: string): Promise<DaemonProcess> =>
    startDaemon(t, {
      ...(await hostOf(folder)),
      runtime: ['--import', LATE],
      env: {
        XINU_TEST_OFF: String(readBeside(folder).at + SOON_MS - Date.now()),
        ...(point === undefined ? {} : { XINU_FAULT: `${point}:1` }),
      },
    });
  for (let left = shippedMigrations().length - migrationsIn(database); left > 0; left -= 1)
    for (const point of ['migration_run', 'migration_done']) {
      const d = await start(point);
      const { signal } = await d.ended;
      if (signal !== 'SIGKILL')
        throw new Error(`${point} was not reached: ${d.lines().slice(-5).join('\n')}`);
    }
  for (const step of STEPS) {
    const d = await start();
    await d.logged('start.step', { step });
    d.child.kill('SIGKILL');
    await d.ended;
  }
  return openFolder(t, folder, { version: NOW });
}

/** The program as a release has it, started with what Xinu Host gives and nothing else: which of its parts do not work. */
export async function startsAsRelease(t: TestContext, packed: Buffer): Promise<string[]> {
  const { folder } = unpacked(t, packed);
  const outDir = mkdtempSync(join(tmpdir(), 'xinu-release-'));
  t.after(() => rmSync(outDir, GONE));
  await buildBundles({ kind: 'release', outDir });
  const d = await startDaemon(t, {
    ...(await hostOf(folder)),
    ...{ main: join(outDir, 'xinud.mjs'), release: true },
  });
  await d.logged('start.step', { step: 'work' });
  const { serving, components = [] } = await d.helper.call('daemon.status', {});
  const broken = components.filter((c) => c.state === 'failed').map((c) => c.component);
  d.child.kill('SIGTERM');
  const { code } = await d.ended;
  return [...broken, ...(serving === true ? [] : ['it does not serve']), ...(code === 0 ? [] : ['its end'])];
}
