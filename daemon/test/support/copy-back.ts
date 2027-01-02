import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, RestoreFile, RestoreStaging } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { BackupManifest } from '../../src/backup/manifest.ts';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { work } from '../../src/backup/work.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { sessionAt } from '../../src/restore/session.ts';
import type { FixtureMap } from './fake-helper.ts';
import { signs } from './hosted.ts';
import type { NewMac } from './new-mac.ts';
import type { Answer, ScriptedDevice } from './scripted-client.ts';
import { tempRoot } from './temp-store.ts';
import { rested, says } from './used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** Who runs the computer that the copy comes from, and the one that it goes to. */
export const [ONE, OTHER] = ['Robin', 'Kim'];
export const PLACE = '/restore/staging';
/** Of a part, so that also a small file goes in several. */
export const PART = 64 * 1024;

export const newDisk = (t: TestContext): string => {
  const disk = join(dirname(tempRoot(t)), `disk-${randomBytes(4).toString('hex')}`);
  mkdirSync(disk);
  return disk;
};

/** Every file in these folders, by its path and the digest of its bytes. */
export const bytesIn = (...folders: string[]): Record<string, string> =>
  Object.fromEntries(
    folders.flatMap((folder) =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name))
        .sort()
        .map((path) => [path, sha256Hex(readFileSync(path))]),
    ),
  );

export interface Copy {
  folder: string;
  set: string;
  key: KeyBundle;
  paper: Uint8Array;
}
/**
 * What a person has taken along from the computer of one operator: the sealed files of one set, and the key on paper. The
 * bot stays where it was, and has ended.
 */
export async function takenAlong(
  t: TestContext,
  o: { word?: string; operatorName?: string } = {},
): Promise<Copy & { root: string; disk: string }> {
  const { word = 'marzipan', operatorName = ONE } = o;
  const [disk, folder, paper] = [newDisk(t), newDisk(t), randomBytes(32)];
  const key = await deriveBundle(paper);
  const d = await wholeDaemon(t, [says('It is noted.')], {
    ...{ hosted: { operatorName }, backup: { root: disk, key: JSON.stringify(key) } },
  });
  const thread = await d.thread();
  const text = Buffer.from(`a list about ${word} that the person has sent\n`);
  await d.phone.raw('POST', '/blobs', new Uint8Array(text), { headers: { 'content-type': 'text/plain' } });
  await d.ask(thread, `remember the word ${word}`);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(d)).sets;
  await d.host.port('backupService').idle();
  await d.stop();
  cpSync(disk, folder, { recursive: true });
  return { folder, set: set?.name ?? assert.fail('no set'), key, paper, root: d.root, disk };
}

/** The same copy with another manifest. */
export async function changeManifest(
  c: Copy,
  change: (m: BackupManifest) => Partial<BackupManifest>,
): Promise<void> {
  const path = join(c.folder, 'sets', c.set, 'manifest.age');
  const m = JSON.parse(await work.openText({ from: path, key: c.key, most: 1024 * 1024 })) as BackupManifest;
  const text = JSON.stringify({ ...m, ...change(m) });
  await work.sealText({ text, to: `${path}.new`, key: c.key });
  renameSync(`${path}.new`, path);
}

export interface Joined {
  d: WholeDaemon;
  /** Where the one who runs the computer lets the backups of this bot go. */
  disk: string;
  /** The person's own backups begin there, under this key. */
  backsUp(key: KeyBundle): Promise<void>;
}
/** A new bot of the same person with another operator. Nothing was said to it yet, and it has no recovery key. */
export async function newBot(
  t: TestContext,
  o: { fixtures?: FixtureMap; freeForCopy?: () => Promise<number> } = {},
): Promise<Joined> {
  const disk = newDisk(t);
  const { fixtures, ...more } = o;
  const d = await wholeDaemon(t, [says('Hello.')], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: '' } },
    fixtures: { 'backup.place_back': { ok: true }, ...fixtures },
    ...more,
  });
  d.mac.secrets.delete('backup.key');
  return {
    ...{ d, disk },
    async backsUp(key) {
      await d.phone.change('POST', '/secrets/backup.key', { value: JSON.stringify(key) });
      await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
      await rested(d);
      await d.host.port('backupService').idle();
    },
  };
}
/** The same bot after a stop, and its phone. */
export async function startedAgain(
  t: TestContext,
  { d, disk }: Pick<Joined, 'd' | 'disk'>,
  o: { fixtures?: FixtureMap; clockOff?: number } = {},
): Promise<[WholeDaemon, ScriptedDevice]> {
  const { fixtures, ...more } = o;
  const next = await wholeDaemon(t, [], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: '' }, ...more },
    ...{
      again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
      fixtures: { 'backup.place_back': { ok: true }, ...fixtures },
    },
  });
  if (!d.mac.secrets.has('backup.key')) next.mac.secrets.delete('backup.key');
  const { sign, approve, id, epoch, daemonPub } = d.phone;
  return [next, Object.assign(next.device('phone'), { sign, approve, id, epoch, daemonPub })];
}

export const stateOf = async (phone: ScriptedDevice): Promise<RestoreStaging> =>
  (await phone.call('GET', PLACE)) as unknown as RestoreStaging;

const said = (
  phone: ScriptedDevice,
  step: 'open' | 'place',
  c: Copy,
  change: JsonObject = {},
): JsonObject => ({
  authority: signs(phone, {
    ...{ set: c.set, fingerprint: c.key.fingerprint, without: 0, step },
    ...(step === 'place'
      ? {
          manifestSha256: sha256Hex(readFileSync(join(c.folder, 'sets', c.set, 'manifest.age'))),
          missingSha256: sha256Hex(''),
        }
      : {}),
    ...change,
    kind: 'restore',
  }),
});
export const openCopy = (phone: ScriptedDevice, c: Copy, change: JsonObject = {}): Promise<JsonObject> =>
  phone.change('POST', PLACE, said(phone, 'open', c, change));
export const placeCopy = (phone: ScriptedDevice, c: Copy, change: JsonObject = {}): Promise<JsonObject> =>
  phone.change('POST', `${PLACE}/place`, said(phone, 'place', c, change));
export const closeCopy = (phone: ScriptedDevice): Promise<JsonObject> =>
  phone.change('POST', `${PLACE}/close`);

export const handKey = (phone: ScriptedDevice, key: KeyBundle): Promise<JsonObject> =>
  phone.change('POST', '/secrets/backup.incoming', { value: JSON.stringify(key) });

export const addressOf = (name: string, from: number, of: number): string =>
  `${PLACE}/${name.replaceAll('/', ':')}?from=${from}&of=${of}`;
/** `forged`: what the phone signs is something else. */
export const sendPart = (
  phone: ScriptedDevice,
  name: string,
  bytes: Uint8Array,
  { from, of }: { from: number; of: number },
  forged: { signedBody?: string; signedPath?: string } = {},
): Promise<Answer> => phone.raw('PUT', addressOf(name, from, of), bytes, forged);

/** One file as the app sends it, from where the computer says that it stands. */
export async function sendFile(
  phone: ScriptedDevice,
  c: Copy,
  { name, held }: Pick<RestoreFile, 'name' | 'held'>,
): Promise<void> {
  const whole = readFileSync(join(c.folder, name));
  for (let from = held; from < whole.length; from += PART) {
    const part = whole.subarray(from, from + PART);
    const got = await sendPart(phone, name, part, { from, of: whole.length });
    assert.equal(got.status, 200, `${name} ${got.bytes.toString()}`);
    assert.deepEqual(got.body, { held: from + part.length, whole: from + part.length === whole.length });
  }
}
/** As the app does it: it asks what is wanted, sends that and the key, and asks again. */
export async function sendAll(phone: ScriptedDevice, c: Copy): Promise<RestoreStaging> {
  for (let i = 0; i < 20; i++) {
    const now = await stateOf(phone);
    const there = now.wanted.filter((f) => existsSync(join(c.folder, f.name)));
    if (there.length === 0) {
      if (now.needsKey !== true) return now;
      await handKey(phone, c.key);
    }
    for (const file of there) await sendFile(phone, c, file);
  }
  return assert.fail('it never ends');
}
export const reasonOf = (a: Answer): unknown => (a.body['details'] as JsonObject | undefined)?.['reason'];

/** The folder of the copy that is on its way to this data folder. */
export function sessionIn(root: string): ReturnType<typeof sessionAt> & { id: string } {
  const [id, ...more] = readdirSync(join(root, 'restore', 'incoming'));
  assert.ok(id !== undefined && more.length === 0, 'one copy is on its way');
  return { id, ...sessionAt(root, id) };
}

/** What Xinu Host was asked to put in place. */
export const asked = (
  d: WholeDaemon,
): { authority: { body: string }; without: string[]; session: string } | undefined =>
  d.mac.calls.find((x) => x.method === 'backup.place_back')?.params as ReturnType<typeof asked>;

/** `Aside.stays` of Xinu Host. */
const STAYS = ['house', 'restore', 'logs', 'run', 'runtimes', 'vm', 'previous', 'tmp', 'backup', 'exports'];
/**
 * What Xinu Host does once it was asked, while no daemon runs (`OwnersCopy`, `Aside.begin`): what was here goes aside, the
 * key that came with the copy is in force with a new identity, and the journal, which is last, names the session. Up to
 * that one file nothing of the restore counts. `OwnersCopyTests` proves the same of the real one.
 */
export function switched(o: { d: WholeDaemon; disk: string; copy: Copy }): NewMac {
  const { root } = o.d;
  const { session, without } = asked(o.d) ?? assert.fail('nobody has asked for it');
  const aside = join(root, 'restore', 'aside', 'before');
  mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(root).filter((n) => !STAYS.includes(n)))
    renameSync(join(root, name), join(aside, name));
  // The sockets of the daemon that has ended.
  rmSync(join(root, 'run'), { recursive: true, force: true });
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const secrets: Record<string, string> = {
    ...Object.fromEntries(o.d.mac.secrets),
    'backup.key': o.d.mac.secrets.get('backup.incoming') ?? assert.fail('the key is not here'),
    'daemon.identity': privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
  };
  delete secrets['backup.incoming'];
  const files = new RestoreFiles(root);
  files.write({
    ...{ v: 1, kind: 'restore', set: o.copy.set, minEpoch: 2, step: 'begun', startedAt: Date.now() },
    ...{ without, session },
  });
  return { root, files, secrets, backup: { root: o.disk, data: root }, hosted: OTHER };
}

/** What Xinu Host leaves when it has brought back what was here before. */
export const givenUp = (root: string, error: string): void =>
  writeFileSync(join(root, 'restore', 'given-up.json'), JSON.stringify({ v: 1, error }));
