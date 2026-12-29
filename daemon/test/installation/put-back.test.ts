import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { InstallationView, JsonObject, RestoreFile, RestoreStaging } from '@xinu/proto';
import type { BackupManifest } from '../../src/backup/manifest.ts';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { work } from '../../src/backup/work.ts';
import { partHead } from '../../src/installation/incoming.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import type { FixtureMap } from '../support/fake-helper.ts';
import { joins, signs } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import type { Answer, ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested, says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const [ONE, OTHER] = ['Robin', 'Kim'];
const PLACE = '/restore/staging';
const PART = 64 * 1024;

const newDisk = (t: TestContext): string => {
  const disk = join(dirname(tempRoot(t)), `disk-${randomBytes(4).toString('hex')}`);
  mkdirSync(disk);
  return disk;
};

interface Copy {
  folder: string;
  set: string;
  key: KeyBundle;
  paper: Uint8Array;
}
/** What a person has taken along from the computer of one operator: the sealed files of one set, and the key on paper. */
async function takenAlong(t: TestContext): Promise<Copy> {
  const [disk, folder, paper] = [newDisk(t), newDisk(t), randomBytes(32)];
  const key = await deriveBundle(paper);
  const d = await wholeDaemon(t, [says('It is noted.')], {
    ...{ hosted: { operatorName: ONE }, backup: { root: disk, key: JSON.stringify(key) } },
  });
  const thread = await d.thread();
  const text = Buffer.from('a list that the person has sent\n');
  await d.phone.raw('POST', '/blobs', new Uint8Array(text), { headers: { 'content-type': 'text/plain' } });
  await d.ask(thread, 'remember the word marzipan');
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(d)).sets;
  await d.host.port('backupService').idle();
  await d.stop();
  cpSync(disk, folder, { recursive: true });
  return { folder, set: set?.name ?? assert.fail('no set'), key, paper };
}

interface Joined {
  d: WholeDaemon;
  disk: string;
  /** The place and the key that the person's phone has handed over. */
  ready(key: KeyBundle): Promise<void>;
}
/** A new bot of the same person with another operator. Nothing was said to it yet. */
async function newBot(t: TestContext, fixtures: FixtureMap = {}): Promise<Joined> {
  const disk = newDisk(t);
  const d = await wholeDaemon(t, [says('Hello.')], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: '' } },
    fixtures: { 'backup.place_back': { ok: true }, ...fixtures },
  });
  d.mac.secrets.delete('backup.key');
  return {
    ...{ d, disk },
    async ready(key) {
      await d.phone.change('POST', '/secrets/backup.key', { value: JSON.stringify(key) });
      await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    },
  };
}

const state = async (phone: ScriptedDevice): Promise<RestoreStaging> =>
  (await phone.call('GET', PLACE)) as unknown as RestoreStaging;
const said = (
  phone: ScriptedDevice,
  step: 'open' | 'place',
  c: Copy,
  change: JsonObject = {},
): JsonObject => ({
  authority: signs(phone, {
    ...{ set: c.set, fingerprint: c.key.fingerprint, without: 0 },
    ...change,
    kind: 'restore',
    step,
  }),
});
const open = (phone: ScriptedDevice, c: Copy, change: JsonObject = {}): Promise<JsonObject> =>
  phone.change('POST', PLACE, said(phone, 'open', c, change));

function send(
  phone: ScriptedDevice,
  name: string,
  bytes: Uint8Array,
  range: string,
  signedBody?: string,
): Promise<Answer> {
  return phone.raw('PUT', `${PLACE}/${name.replaceAll('/', ':')}`, bytes, {
    headers: { 'content-range': range },
    ...(signedBody === undefined ? {} : { signedBody }),
  });
}
/** One file as the app sends it, from where the computer says that it stands. */
async function sendFile(phone: ScriptedDevice, c: Copy, { name, held }: RestoreFile): Promise<void> {
  const whole = readFileSync(join(c.folder, name));
  for (let from = held; from < whole.length; from += PART) {
    const part = whole.subarray(from, from + PART);
    const got = await send(phone, name, part, `bytes ${from}-${from + part.length - 1}/${whole.length}`);
    assert.equal(got.status, 200, `${name} ${got.bytes.toString()}`);
    assert.deepEqual(got.body, { held: from + part.length, whole: from + part.length === whole.length });
  }
}
/** As the app does it: it asks what is wanted, sends that, and asks again. */
async function sendAll(phone: ScriptedDevice, c: Copy): Promise<RestoreStaging> {
  for (let i = 0; i < 20; i++) {
    const now = await state(phone);
    const there = now.wanted.filter((f) => existsSync(join(c.folder, f.name)));
    if (now.state !== 'open' || there.length === 0) return now;
    for (const file of there) await sendFile(phone, c, file);
  }
  return assert.fail('it never ends');
}
const reasonOf = (a: Answer): unknown => (a.body['details'] as JsonObject | undefined)?.['reason'];

/** The same phone at a daemon that has started again. */
function phoneAt(d: WholeDaemon, was: ScriptedDevice): ScriptedDevice {
  const { sign, approve, id, epoch, daemonPub } = was;
  return Object.assign(d.device('phone'), { sign, approve, id, epoch, daemonPub });
}

test('restore.staging: a copy goes back in parts, and with the second signature Xinu Host puts it in place', async (t) => {
  const c = await takenAlong(t);
  const { d, disk, ready } = await newBot(t);
  assert.equal((await state(d.phone)).state, 'none');
  await open(d.phone, c);
  // The operator has given no place yet.
  assert.deepEqual([(await state(d.phone)).state, (await state(d.phone)).reason], ['open', 'not_configured']);
  await ready(c.key);

  const first = await state(d.phone);
  assert.deepEqual(first.wanted, [{ name: `sets/${c.set}/manifest.age`, held: 0 }]);
  const early = await send(d.phone, `sets/${c.set}/db.age`, new Uint8Array(1), 'bytes 0-0/1');
  assert.equal(reasonOf(early), 'no_manifest');
  await assert.rejects(
    d.phone.change('POST', `${PLACE}/place`, said(d.phone, 'place', c)),
    { code: 'conflict' },
    'nothing is there yet',
  );

  await sendFile(d.phone, c, first.wanted[0] ?? assert.fail());
  const known = await state(d.phone);
  assert.ok(known.left >= 2 && known.leftBytes > 0);
  // No one takes half of it for a set, and no backup is made meanwhile.
  assert.ok(!existsSync(join(disk, 'sets', c.set, 'manifest.age')));
  await assert.rejects(d.host.port('backupService').run('owner'), (e: { details?: JsonObject }) => {
    assert.equal(e.details?.['reason'], 'restore_open');
    return true;
  });

  const all = await sendAll(d.phone, c);
  assert.deepEqual([all.set, all.fingerprint], [c.set, c.key.fingerprint]);
  assert.deepEqual([all.state, all.left, all.lost], ['whole', 0, 0]);
  assert.deepEqual(
    readdirSync(join(d.root, 'restore', 'incoming', 'half')),
    [],
    'one file at most lies here',
  );
  assert.ok(!existsSync(join(disk, 'sets', c.set, 'manifest.age')));

  await assert.rejects(d.phone.change('POST', `${PLACE}/place`, said(d.phone, 'place', c, { without: 1 })), {
    code: 'approval_mismatch',
  });
  await assert.rejects(d.phone.change('POST', `${PLACE}/place`, said(d.phone, 'open', c)), {
    code: 'approval_mismatch',
  });
  const placed = await d.phone.change('POST', `${PLACE}/place`, said(d.phone, 'place', c));
  assert.equal(placed['state'], 'placing');
  const asked = (): JsonObject | undefined =>
    d.mac.calls.find((x) => x.method === 'backup.place_back')?.params as JsonObject | undefined;
  await until('Xinu Host is asked', () => asked() !== undefined);
  assert.deepEqual(asked()?.['without'], []);
  const { body } = asked()?.['authority'] as { body: string };
  const signed = JSON.parse(body) as JsonObject;
  assert.deepEqual([signed['step'], signed['set']], ['place', c.set]);
  const names = [
    'format.json',
    'claim.age',
    'ledger.age',
    `sets/${c.set}/manifest.age`,
    `sets/${c.set}/db.age`,
  ];
  for (const name of names)
    assert.deepEqual(readFileSync(join(disk, name)), readFileSync(join(c.folder, name)), name);

  // Xinu Host ends the daemon, puts aside what is here, and starts it with the journal of a restore.
  await d.stop();
  const root = join(tempRoot(t), 'placed');
  mkdirSync(join(root, 'restore'), { recursive: true, mode: 0o700 });
  new RestoreFiles(root).write({
    ...{ v: 1, kind: 'restore', set: c.set, minEpoch: 2, step: 'begun', startedAt: Date.now(), without: [] },
  });
  const back = await wholeDaemon(t, [], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: JSON.stringify(c.key) } },
    again: { root, secrets: {} },
  });
  const words = back
    .rows("SELECT blocks FROM messages WHERE source = 'owner'")
    .map((r) => String(r['blocks']));
  assert.ok(words.some((w) => w.includes('marzipan')));
  // The person comes in with the code at the host and the key on their paper, and signs anew who runs the computer.
  const phone = back.device('phone');
  await joins(phone, back.host.port('pairing').begin().qr, c.paper);
  const view = (await phone.call('GET', '/installation')) as unknown as InstallationView;
  assert.deepEqual([view.hosted, view.operatorName, view.notice], [true, OTHER, 'pending']);
});

test('restore.staging: a part that is wrong changes nothing, and the next one goes on after what is held', async (t) => {
  const c = await takenAlong(t);
  const { d, disk, ready } = await newBot(t);
  await open(d.phone, c);
  await ready(c.key);
  const manifest = `sets/${c.set}/manifest.age`;
  const whole = readFileSync(join(c.folder, manifest));
  const [size, half] = [whole.length, Math.floor(whole.length / 2)];

  const forged = await send(
    d.phone,
    manifest,
    whole.subarray(0, half),
    `bytes 0-${half - 1}/${size}`,
    'ab'.repeat(32),
  );
  assert.equal(forged.body['code'], 'bad_signature');
  assert.equal((await state(d.phone)).wanted[0]?.held, 0, 'none of it stays');

  assert.equal(
    (await send(d.phone, manifest, whole.subarray(0, half), `bytes 0-${half - 1}/${size}`)).status,
    200,
  );
  assert.equal((await state(d.phone)).wanted[0]?.held, half);
  const again = await send(d.phone, manifest, whole.subarray(0, half), `bytes 0-${half - 1}/${size}`);
  assert.deepEqual([reasonOf(again), (again.body['details'] as JsonObject)['held']], ['offset', half]);
  const other = await send(d.phone, 'claim.age', new Uint8Array(4), 'bytes 0-3/4');
  assert.equal(reasonOf(other), 'other_file');

  // The rest is of another file: the seal does not hold, and it begins anew.
  const bad = await send(d.phone, manifest, new Uint8Array(size - half), `bytes ${half}-${size - 1}/${size}`);
  assert.equal(reasonOf(bad), 'not_as_sent');
  assert.equal((await state(d.phone)).wanted[0]?.held, 0);

  await sendFile(d.phone, c, { name: manifest, held: 0 });
  const db = `sets/${c.set}/db.age`;
  const { length } = readFileSync(join(c.folder, db));
  const large = await send(d.phone, db, new Uint8Array(1), `bytes 0-0/${length + 1}`);
  assert.equal(large.body['code'], 'invalid_argument');
  for (let from = 0; from < length; from += PART) {
    const to = Math.min(from + PART, length) - 1;
    const got = await send(d.phone, db, new Uint8Array(to - from + 1), `bytes ${from}-${to}/${length}`);
    assert.equal(reasonOf(got), to === length - 1 ? 'not_as_sent' : undefined);
  }
  assert.ok(!existsSync(join(disk, db)), 'nothing that is damaged gets to the place of the backups');
  for (const name of ['blobs/../x.age', `blobs/${'0'.repeat(64)}.age`, 'format.json'])
    assert.equal(
      (await send(d.phone, name, new Uint8Array(1), 'bytes 0-0/1')).body['code'],
      'not_found',
      name,
    );
  assert.equal((await sendAll(d.phone, c)).state, 'whole');
});

test('restore.staging: only an empty bot takes one, for the key that was signed for, while it is open and there is room', async (t) => {
  const c = await takenAlong(t);
  let free: number | null = null;
  const { d, ready } = await newBot(t, {
    'backup.stat': () => ({ present: true, freeBytes: free, sameVolumeAsData: false }),
  });
  const closed = await send(d.phone, `sets/${c.set}/manifest.age`, new Uint8Array(1), 'bytes 0-0/1');
  assert.equal(reasonOf(closed), 'not_open');
  await assert.rejects(open(d.phone, c, { set: 'a-set' }), { code: 'invalid_argument' });
  await assert.rejects(open(d.phone, c, { set: '29990115T030000Z-e1-s12' }), { code: 'conflict' });
  await open(d.phone, c);
  await open(d.phone, c);
  await assert.rejects(open(d.phone, c, { fingerprint: '0'.repeat(16) }), { code: 'conflict' });

  await ready(await deriveBundle(randomBytes(32)));
  assert.equal((await state(d.phone)).reason, 'other_key');
  await ready(c.key);

  free = 1024;
  const file = { name: `sets/${c.set}/manifest.age`, held: 0 };
  const whole = readFileSync(join(c.folder, file.name));
  const full = await send(d.phone, file.name, whole, `bytes 0-${whole.length - 1}/${whole.length}`);
  assert.deepEqual([full.body['code'], reasonOf(full)], ['disk_low', 'no_room']);
  assert.equal((await state(d.phone)).wanted[0]?.held, whole.length, 'it is there, and is looked at again');
  free = 1e12;
  const looked = await send(d.phone, file.name, new Uint8Array(0), `bytes */${whole.length}`);
  assert.deepEqual(looked.body, { held: whole.length, whole: true });

  // Closing leaves nothing behind.
  assert.equal((await d.phone.change('POST', `${PLACE}/close`))['state'], 'none');
  assert.ok(!existsSync(join(d.root, 'restore', 'incoming')));
  assert.equal((await state(d.phone)).reason, undefined);
  await d.ask(await d.thread(), 'This one is in use now.');
  assert.deepEqual([(await state(d.phone)).state, (await state(d.phone)).reason], ['none', 'data_present']);
  await assert.rejects(open(d.phone, c), (e: { answer?: Answer }) => {
    assert.equal(e.answer === undefined ? undefined : reasonOf(e.answer), 'data_present');
    return true;
  });
});

test('restore.staging: it goes on after a stop, and what could not be put in place is as it was', async (t) => {
  const c = await takenAlong(t);
  const { d, disk, ready } = await newBot(t);
  await open(d.phone, c);
  await ready(c.key);
  await sendFile(d.phone, c, { name: `sets/${c.set}/manifest.age`, held: 0 });
  const db = `sets/${c.set}/db.age`;
  const whole = readFileSync(join(c.folder, db));
  await send(d.phone, db, whole.subarray(0, PART), `bytes 0-${PART - 1}/${whole.length}`);
  await d.stop();

  const starts = async (o: { fixtures?: FixtureMap } = {}): Promise<[WholeDaemon, ScriptedDevice]> => {
    const next = await wholeDaemon(t, [], {
      ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: JSON.stringify(c.key) } },
      ...{
        again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
        fixtures: { 'backup.place_back': { ok: true }, ...o.fixtures },
      },
    });
    return [next, phoneAt(next, d.phone)];
  };
  const [second, phone] = await starts({ fixtures: { 'backup.place_back': { error: 'conflict' } } });
  assert.deepEqual((await state(phone)).wanted[0], { name: db, held: PART, size: whole.length });
  assert.equal((await sendAll(phone, c)).state, 'whole');
  const place = (by: ScriptedDevice): Promise<JsonObject> =>
    by.change('POST', `${PLACE}/place`, said(by, 'place', c));
  await place(phone);
  await until('the refusal', () => !isPlacing(second));
  assert.deepEqual([(await state(phone)).state, (await state(phone)).reason], ['whole', 'conflict']);
  await second.stop();

  // Xinu Host has tried it, and has brought back what was here.
  const [third, at] = await starts();
  await place(at);
  await until('Xinu Host is asked', () => third.mac.calls.some((x) => x.method === 'backup.place_back'));
  await third.stop();
  writeFileSync(join(d.root, 'restore', 'given-up.json'), JSON.stringify({ v: 1, error: 'set_damaged' }));
  const [fourth, last] = await starts();
  assert.deepEqual([(await state(last)).state, (await state(last)).reason], ['whole', 'set_damaged']);
  assert.ok(existsSync(join(disk, 'claim.age')));
  await last.change('POST', `${PLACE}/close`);
  assert.ok(!existsSync(join(disk, 'sets', c.set, 'manifest.age')), 'no set is left there');
  await until('a backup of its own', () => fourth.host.port('backupService').state() === 'ok', 120_000);
});
const isPlacing = (d: WholeDaemon): boolean =>
  String(d.rows("SELECT value FROM meta WHERE key = 'restore_staging'")[0]?.['value']).includes(
    '"isPlacing":true',
  );

/** Set it to 9 for the size that R-725 names. That needs 25 GB of room, and a quarter of an hour. */
const COPY_GB = Number(process.env['XINU_COPY_GB'] ?? 0.0625);
const MB = 1024 * 1024;
/** As large as a part of the app. */
const PIECE = 8 * MB;
/** The memory that a copy of any size may cost. */
const MOST_MEMORY = 700 * MB;

/** Files of the copy that nobody has to keep: any part of them is made again from its place. */
class MadeFile {
  static readonly #base = randomBytes(PIECE);
  readonly #salt = randomBytes(8);
  readonly size: number;
  readonly sha256: string;
  constructor(size: number) {
    this.size = size;
    const hash = createHash('sha256');
    for (let from = 0; from < size; from += PIECE) hash.update(this.part(from));
    this.sha256 = hash.digest('hex');
  }
  get name(): string {
    return `blobs/${this.sha256}.age`;
  }
  part(from: number): Buffer {
    const bytes = Buffer.from(MadeFile.#base.subarray(0, Math.min(PIECE, this.size - from)));
    bytes.set(this.#salt);
    bytes.writeBigUInt64BE(BigInt(from), 8);
    return bytes;
  }
}

/** The same copy with these files in its manifest. */
async function withFiles(c: Copy, files: readonly MadeFile[]): Promise<void> {
  const path = join(c.folder, 'sets', c.set, 'manifest.age');
  const m = JSON.parse(await work.openText({ from: path, key: c.key, most: MB })) as BackupManifest;
  const blobs = [
    ...m.blobs,
    ...files.map((f) => ({ plain: randomBytes(32).toString('hex'), stored: f.sha256, size: f.size })),
  ];
  await work.sealText({ text: JSON.stringify({ ...m, blobs }), to: `${path}.new`, key: c.key });
  renameSync(`${path}.new`, path);
}

/** From where the computer says that it stands, as the app does it: without an answer it asks again. `stopAt`: no further. */
async function sendMade(
  phone: ScriptedDevice,
  f: MadeFile,
  { stopAt = Infinity, sent = () => undefined }: { stopAt?: number; sent?: () => void } = {},
): Promise<void> {
  const last = `bytes */${f.size}`;
  let held = (await state(phone)).wanted.find((w) => w.name === f.name)?.held ?? f.size;
  for (let quiet = 0; held < stopAt;) {
    const part = held < f.size ? f.part(held) : new Uint8Array(0);
    const range = part.length === 0 ? last : `bytes ${held}-${held + part.length - 1}/${f.size}`;
    const got = await send(phone, f.name, part, range).catch(() => null);
    sent();
    if (got?.status === 200) {
      const { held: now, whole } = got.body as unknown as { held: number; whole: boolean };
      if (whole) return;
      held = now;
      quiet = 0;
      continue;
    }
    // It reads the whole file once more, and that can take longer than an answer may.
    assert.ok(got === null || ['busy', 'offset'].includes(String(reasonOf(got))), got?.bytes.toString());
    assert.ok(++quiet < 600, 'it never answers');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    held = (await state(phone)).wanted.find((w) => w.name === f.name)?.held ?? f.size;
  }
}

test('copy.carried: a copy of many gigabytes comes back in parts, over a stop, and costs no memory', async (t) => {
  const c = await takenAlong(t);
  const whole = COPY_GB * 1024 * MB;
  // The first of nine gigabytes is longer than 32 bits can count.
  const files = [2, 4, 4].map((n) => new MadeFile(Math.ceil(whole / n / (2 * PIECE)) * 2 * PIECE));
  const [large, ...others] = files as [MadeFile, ...MadeFile[]];
  await withFiles(c, files);
  const { d, disk, ready } = await newBot(t);
  await open(d.phone, c);
  await ready(c.key);
  const before = process.memoryUsage.rss();
  let most = 0;
  const sent = (): void => {
    most = Math.max(most, process.memoryUsage.rss() - before);
  };
  const began = Date.now();
  await sendFile(d.phone, c, { name: `sets/${c.set}/manifest.age`, held: 0 });
  assert.ok((await state(d.phone)).leftBytes > files.reduce((sum, f) => sum + f.size, 0));
  await sendMade(d.phone, large, { stopAt: large.size / 2, sent });
  await d.stop();

  const next = await wholeDaemon(t, [], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: JSON.stringify(c.key) } },
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
  });
  const phone = phoneAt(next, d.phone);
  assert.deepEqual((await state(phone)).wanted[0], {
    ...{ name: large.name, held: large.size / 2, size: large.size },
  });
  await sendMade(phone, large, { sent });
  for (const f of others) await sendMade(phone, f, { sent });
  assert.equal((await sendAll(phone, c)).state, 'whole');
  for (const f of files) {
    assert.equal(statSync(join(disk, f.name)).size, f.size);
    assert.equal(await work.digest({ path: join(disk, f.name) }), f.sha256);
  }
  assert.deepEqual(readdirSync(join(d.root, 'restore', 'incoming', 'half')), []);
  t.diagnostic(
    `${COPY_GB} GB in ${Math.round((Date.now() - began) / 1000)} s, ${Math.round(most / MB)} MB more memory`,
  );
  assert.ok(most < MOST_MEMORY, `${Math.round(most / MB)} MB more memory`);
});

test('restore.staging: on a computer of the own there is no such way', async (t) => {
  const d = await wholeDaemon(t, []);
  await assert.rejects(d.phone.call('GET', PLACE), { code: 'unsupported' });
  const got = await send(d.phone, 'claim.age', new Uint8Array(1), 'bytes 0-0/1');
  assert.equal(got.body['code'], 'unsupported');
});

test('restore.staging: the head of a part says which part it is, or it is none', () => {
  assert.deepEqual(partHead('bytes 0-9/20', 10), { from: 0, length: 10, total: 20 });
  assert.deepEqual(partHead('bytes */20', 0), { from: 20, length: 0, total: 20 });
  const wrong: [string | undefined, number][] = [
    [undefined, 10],
    ['bytes 0-9/20', 9],
    ['bytes 15-24/20', 10],
    ['bytes */20', 1],
    ['bytes 9-0/20', 10],
    ['bytes 0-9/*', 10],
  ];
  for (const [range, length] of wrong)
    assert.throws(() => partHead(range, length), { code: 'invalid_argument' }, String(range));
});
