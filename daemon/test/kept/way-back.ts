import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, UpdateSeen, UpdateStatus } from '@xinu/proto';
import { openKeep } from '../../../tools/src/released/xkeep.ts';
import { FOR_UNDO, TABLES_OUT } from '../../src/backup/set.ts';
import { snapshotOf } from '../../src/restore/fetch.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { HELD } from '../../src/update/folders.ts';
import { turnBack } from '../../src/update/listener.ts';
import { until } from '../support/model-lab.ts';
import { step3 } from '../support/new-mac.ts';
import { REPOSITORY, Shelf } from '../support/update-lab.ts';
import { provesWith } from '../support/update-proof.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { OFF_MS, type Opened, openFolder, readBeside, secretsOf } from './beside.ts';
import { type Fault, triesParts } from './tries.ts';
import { ready, signsAgain } from './world.ts';

/**
 * Rule 11 (h) in three acts on one folder. The first and the last are done by the build of the release, from its own tag,
 * and the one between them by the build of today. So all that they hand on is the folder, and what stands here stays as
 * it is once a release has it.
 */
const TO = '9999.0.0';
const MINUTE = 60_000;
/** What the build of today does before the owner goes back: it changes rows, tasks and files. */
const USES = ['bots', 'memory', 'tasks', 'files'];
/** A backup lies between the yes of the owner and the change, and a slow machine takes its time for it. */
const LONG_MS = 120_000;

/** What was there when the older build let go. */
interface Was {
  v: 1;
  version: string;
  /** Each table and each file of the copy, by its name, with its digest. */
  copy: Record<string, string>;
}
const wasIn = (folder: string): string => join(folder, 'was.json');
const readWas = (folder: string): Was => JSON.parse(readFileSync(wasIn(folder), 'utf8')) as Was;

function digestsIn(folder: string): Record<string, string> {
  if (!existsSync(folder)) return {};
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  return Object.fromEntries(
    files
      .map((e) => join(e.parentPath, e.name))
      .sort()
      .map((path) => [
        path.slice(folder.length + 1),
        createHash('sha256').update(readFileSync(path)).digest('hex'),
      ]),
  );
}
/** What the copy leaves out on its way back, and the counts that change with that. */
const LEFT_OUT = [...Object.keys(TABLES_OUT).filter((name) => !FOR_UNDO.includes(name)), 'blobs'];
/** The rows of each table. The file itself is written anew on its way. */
function tablesIn(database: string): Record<string, string> {
  const db = new DatabaseSync(database, { readOnly: true, readBigInts: true });
  try {
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
    const text = (_: string, value: unknown): unknown => (typeof value === 'bigint' ? String(value) : value);
    return Object.fromEntries(
      names
        .map((row) => String(row['name']))
        .filter((name) => !LEFT_OUT.includes(name))
        .map((name) => {
          const rows = db.prepare(`SELECT * FROM "${name}"`).all();
          const lines = rows.map((row) => JSON.stringify(row, text)).sort();
          return [`xinu.db/${name}`, createHash('sha256').update(lines.join('\n')).digest('hex')];
        }),
    );
  } finally {
    db.close();
  }
}
const under = (name: string, all: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(all).map(([path, digest]) => [join(name, path), digest]));

/** A Xinu Host that says of an update what `seen` says, and notes what it is asked. */
async function hostOf(t: TestContext, version: string, seen: Partial<UpdateSeen>) {
  const shelf = await Shelf.open(t);
  const asked: string[] = [];
  const takes = (name: string) => (): Json => {
    asked.push(name);
    return { ok: true };
  };
  return {
    ...{ shelf, asked },
    options: {
      web: shelf.web,
      update: {
        ...{ version, proves: provesWith(shelf.pub), free: () => Promise.resolve(1000 ** 4) },
        fixtures: {
          'system.update.state': () => ({
            ...{ state: 'none' as const, updater: true, repository: REPOSITORY },
            ...seen,
          }),
          ...{ 'system.update.order': takes('order'), 'system.update.verify': takes('verify') },
          ...{ 'system.update.install': takes('install'), 'system.update.back': takes('back') },
        },
      },
    },
  };
}
const statusOf = async (d: WholeDaemon): Promise<UpdateStatus> =>
  (await d.phone.call('GET', '/update')) as unknown as UpdateStatus;
const metaOf = (d: WholeDaemon, key: string): string =>
  String(d.rows('SELECT value FROM meta WHERE key = ?', key)[0]?.['value']);
const isIn = (d: WholeDaemon, state: string): Promise<void> =>
  until(state, () => metaOf(d, 'update_state').includes(`"${state}"`));

/** The older build runs on the installation, and the owner signs the update to a newer one. */
export async function leaves(
  t: TestContext,
  o: { packed: Buffer; version: string; folder: string },
): Promise<void> {
  const { packed, version, folder } = o;
  mkdirSync(folder);
  openKeep(packed, folder);
  const { shelf, asked, options } = await hostOf(t, version, {});
  const { entry } = shelf.put(TO);
  const { w, leave } = await openFolder(t, folder, { version, off: 5 * MINUTE, ...options });
  const { d } = w;
  await statusOf(d);
  await until('the offer', () => metaOf(d, 'update_offer').includes(TO));
  const { commit, sha256: digest } = entry;
  await d.phone.change('POST', '/update/start', {
    authority: d.phone.own({ kind: 'release', version: TO, commit, digest }) as unknown as JsonObject,
  });
  await until('install', () => asked.includes('install'), LONG_MS);
  await leave();
  const { database, folders } = snapshotOf(d.root);
  const was: Was = { v: 1, version, copy: { ...tablesIn(database), ...digestsIn(folders) } };
  writeFileSync(wasIn(folder), JSON.stringify(was));
}

/** The build of today takes over, is used, and the owner signs the way back. */
export async function uses(t: TestContext, folder: string): Promise<Fault[]> {
  const { version } = readWas(folder);
  const path = join(folder, 'data', 'update', 'journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { migrations: number };
  const { length } = shippedMigrations();
  // Only a build with a new migration gives the data back. One without counts here as if it had brought one.
  if (journal.migrations === length)
    writeFileSync(path, JSON.stringify({ ...journal, migrations: length - 1 }));
  const seen = { state: 'good', from: version, to: TO, previous: version } as const;
  const { asked, options } = await hostOf(t, TO, seen);
  const { w, found, leave } = await openFolder(t, folder, {
    ...{ version: TO, off: MINUTE, isPaused: true },
    ...options,
  });
  const { d } = w;
  await isIn(d, 'good');
  await ready(d);
  const faults = await triesParts({ w, found }, { version, only: USES });
  const { previous } = await statusOf(d);
  if (previous?.dataFrom === undefined) throw new Error(`no way back: ${JSON.stringify(previous)}`);
  const { dataFrom } = previous;
  await d.phone.change('POST', '/update/back', {
    authority: d.phone.own({ kind: 'rollback', version, dataFrom }) as unknown as JsonObject,
  });
  await until('back', () => asked.includes('back'));
  await leave();
  return faults;
}

/** The older build is there again, and its data. Gives what is not as it was, by the table or file, and lets the owner go on. */
export async function returns(t: TestContext, folder: string): Promise<Opened & { differs: string[] }> {
  const { version, copy } = readWas(folder);
  const { seed, mac } = readBeside(folder);
  const { backup, identity } = await secretsOf(seed);
  const root = join(folder, 'data');
  // The first that a start does, by itself: once the daemon runs its data is no longer that of the copy.
  await turnBack(root, version);
  await step3({
    ...{ root, backup: { root: join(folder, 'disk'), data: root } },
    secrets: { ...mac.secrets, 'backup.key': backup, 'daemon.identity': identity },
  });
  const now: Record<string, string> = {
    ...tablesIn(dataDir(root).database),
    ...Object.fromEntries(
      Object.keys(HELD).flatMap((name) => Object.entries(under(name, digestsIn(join(root, name))))),
    ),
  };
  const differs = Object.keys(copy).filter((name) => now[name] !== copy[name]);
  const { options } = await hostOf(t, version, {});
  const { w, found } = await openFolder(t, folder, { version, off: OFF_MS, isPaused: true, ...options });
  const { d } = w;
  await isIn(d, 'went_back');
  // A way back always begins paused.
  await d.phone.change('POST', '/resume', {
    authority: d.phone.own({ kind: 'resume' }) as unknown as JsonObject,
  });
  await ready(d);
  await signsAgain(d);
  return { ...{ w, found, differs } };
}
