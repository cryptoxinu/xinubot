import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { newestSchema, shippedMigrations } from '../../src/store/migrate.ts';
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
  const { identity, backup, forms } = await secretsOf(seed);
  const data = join(folder, 'data');
  return {
    data,
    helper: {
      ...{ fixtures: {}, appVersion: NOW, memory: HostMemory.from(mac.memory) },
      vault: vaultOf(seed, mac.vault),
      secrets: {
        ...mac.secrets,
        ...{ 'daemon.identity': identity, 'backup.key': backup, 'errands.key': forms },
      },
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

/**
 * A build whose installation is opened by itself has no migration outstanding, so this one is always the last to run. It
 * takes rows to another place, as a real one does, and a second time it would fail.
 */
const OWN = 9999;
const MOVES = `CREATE TABLE test_moved (seq INTEGER NOT NULL, type TEXT NOT NULL);
INSERT INTO test_moved SELECT seq, type FROM events;
`;
/** Whether each row was moved once, and nothing of it is left behind for the build of today, which does not know it. */
function takesBack(database: string, rows: number): void {
  const db = new DatabaseSync(database);
  try {
    const its = db.prepare('SELECT count(*) AS n, count(DISTINCT seq) AS each FROM test_moved').get();
    if (its?.['n'] !== rows || its['each'] !== rows)
      throw new Error(`${rows} rows were to be moved: ${JSON.stringify(its)}`);
    // A migration is never forgotten, and this one never was.
    const guard = String(
      db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'meta_no_delete'").get()?.['sql'],
    );
    db.exec(`DROP TABLE test_moved; DROP TRIGGER meta_no_delete;
      DELETE FROM meta WHERE key = 'migration:${OWN}'; ${guard}`);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(newestSchema()));
  } finally {
    db.close();
  }
}
function eventsIn(database: string): number {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return Number(db.prepare('SELECT count(*) AS n FROM events').get()?.['n']);
  } finally {
    db.close();
  }
}

/**
 * (g) The Mac loses its power in every new migration, behind each of them, and at the end of three steps of the start.
 * `fault`: what a migration would leave behind that is not all or nothing.
 */
export async function openKilled(t: TestContext, packed: Buffer, fault?: string): Promise<Opened> {
  const { folder, database } = unpacked(t, packed);
  if (fault !== undefined) {
    const db = new DatabaseSync(database);
    db.exec(fault);
    db.close();
  }
  const own = join(folder, `${OWN}_test_moved.sql`);
  writeFileSync(own, MOVES);
  const rows = eventsIn(database);
  const start = async (point?: string): Promise<DaemonProcess> =>
    startDaemon(t, {
      ...(await hostOf(folder)),
      runtime: ['--import', LATE],
      env: {
        XINU_TEST_OFF: String(readBeside(folder).at + SOON_MS - Date.now()),
        XINU_TEST_MIGRATION: own,
        ...(point === undefined ? {} : { XINU_FAULT: `${point}:1` }),
      },
    });
  for (let left = shippedMigrations().length + 1 - migrationsIn(database); left > 0; left -= 1)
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
  takesBack(database, rows);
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
