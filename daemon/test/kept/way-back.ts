import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, UpdateSeen, UpdateStatus } from '@xinu/proto';
import { openKeep } from '../../../tools/src/released/xkeep.ts';
import { FOR_UNDO, TABLES_OUT } from '../../src/backup/set.ts';
import { EXPECTED_BACK } from '../../src/engine/rows.ts';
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
import { limitsBeforeSigned } from './parts/limits.ts';
import { type Fault, doesBetween, triesParts } from './tries.ts';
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
  /** Everything that has to come back, by the table or the file, with its digest (`dataIn`). */
  data: Record<string, string>;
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
      .map((path) => [path.slice(folder.length + 1), digestOf(readFileSync(path))]),
  );
}
/** What a way back never returns: it is fetched or worked out again. */
const OUT = Object.entries(TABLES_OUT).filter(([name]) => !FOR_UNDO.includes(name));
/** What the update itself writes behind its copy, while it hands over. All else that differs is a loss. */
const OF_THE_UPDATE: Readonly<Record<string, string>> = {
  events: "type NOT IN ('update.state', 'health.changed')",
  // The time that the devices are told is written anew while the copy is made, and a slow machine gets that far.
  meta: `key NOT IN ('update_state', '${EXPECTED_BACK}')`,
};
const digestOf = (of: string | Buffer): string => createHash('sha256').update(of).digest('hex');
const textOf = (row: unknown): string =>
  JSON.stringify(row, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value));

/** The rows of each table, and the files that they need. The database itself is written anew on its way. */
function rowsIn(root: string): Record<string, string> {
  const { database, blobs } = dataDir(root);
  const db = new DatabaseSync(database, { readOnly: true, readBigInts: true });
  try {
    const ask = (sql: string): Record<string, unknown>[] => db.prepare(sql).all();
    const names = ask("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .map((row) => String(row['name']))
      .filter((name) => name !== 'blobs' && !OUT.some(([out]) => out === name));
    const tables = names.map((name) => {
      const rows = ask(`SELECT * FROM "${name}" WHERE ${OF_THE_UPDATE[name] ?? '1'}`);
      return [`xinu.db/${name}`, digestOf(rows.map(textOf).sort().join('\n'))];
    });
    // A file that only a row needs which stays out is not brought back, and the count of the others goes down with it.
    const held = OUT.flatMap(([name, { blob }]) =>
      blob === undefined ? [] : [`(SELECT count(*) FROM "${name}" WHERE "${blob}" = blobs.sha256)`],
    );
    const files = ask(
      `SELECT sha256, size, media_type, origin, labels FROM blobs WHERE refs > ${held.join(' + ') || '0'}`,
    ).map((row) => {
      const name = String(row['sha256']);
      const path = join(blobs, name);
      return [`blobs/${name}`, `${textOf(row)} ${existsSync(path) ? digestOf(readFileSync(path)) : 'gone'}`];
    });
    return Object.fromEntries([...tables, ...files]) as Record<string, string>;
  } finally {
    db.close();
  }
}
/**
 * Everything of the owner that a way back has to return, as it lies in the data folder: read before the update and after
 * the way back, and never in the copy between them, as nobody would see there what the copy has missed.
 */
function dataIn(root: string): Record<string, string> {
  const of = (name: string, isOwn: (path: string) => boolean): [string, string][] =>
    Object.entries(digestsIn(join(root, name)))
      .filter(([path]) => isOwn(path))
      .map(([path, digest]) => [join(name, path), digest]);
  return {
    ...rowsIn(root),
    // The history comes back in one piece, and the files as its last commit has them. `rules/` is in no commit: it shows
    // the rows of the policy, and a daemon that finds nothing there writes it anew.
    ...Object.fromEntries(of('home', (path) => !/^(?:\.git|rules)\//.test(path))),
    ...Object.fromEntries(
      Object.entries(HELD).flatMap(([name, { stays }]) =>
        of(name, (path) => stays?.test(basename(path)) !== true),
      ),
    ),
  };
}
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
  shelf.enable(join(folder, 'data'));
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
  writesDown(folder, version);
}
export function writesDown(folder: string, version: string): void {
  const was: Was = { v: 1, version, data: dataIn(join(folder, 'data')) };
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
  const faults = [
    ...(await triesParts({ w, found }, { version, only: USES })),
    ...(await doesBetween({ w, found }, version)),
  ];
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

/** The data comes back, before any daemon runs on it. Gives what is not as it was, by the table or the file. */
export async function comesBack(folder: string): Promise<string[]> {
  const { version, data: was } = readWas(folder);
  const { seed, mac } = readBeside(folder);
  const { backup, identity, forms } = await secretsOf(seed);
  const root = join(folder, 'data');
  // The first that a start does, by itself: once the daemon runs, its data is no longer that of before.
  await turnBack(root, version);
  await step3({
    ...{ root, backup: { root: join(folder, 'disk'), data: root } },
    secrets: {
      ...mac.secrets,
      ...{ 'backup.key': backup, 'daemon.identity': identity, 'errands.key': forms },
    },
  });
  const now = dataIn(root);
  return [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .filter((name) => now[name] !== was[name])
    .sort();
}

/** The older build is there again, and its data. It says what is not as it was, and lets the owner go on. */
export async function returns(t: TestContext, folder: string): Promise<Opened & { differs: string[] }> {
  const { version } = readWas(folder);
  const differs = await comesBack(folder);
  const { options } = await hostOf(t, version, {});
  const { w, found } = await openFolder(t, folder, { version, off: OFF_MS, isPaused: true, ...options });
  const { d } = w;
  await isIn(d, 'went_back');
  // A way back always begins paused, and nothing goes on before what was switched off or put away is so again.
  await until('it rests', () => !/features|bots|automations/.test(metaOf(d, 'update_again')));
  await d.phone.change('POST', '/resume', {
    authority: d.phone.own({ kind: 'resume' }) as unknown as JsonObject,
  });
  await ready(d);
  await limitsBeforeSigned(w, found);
  await signsAgain(d);
  return { ...{ w, found, differs } };
}
