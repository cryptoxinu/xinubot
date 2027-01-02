import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Page } from 'playwright-core';
import { TabFiles } from '../../src/browser/files.ts';
import type { PageView } from '../../src/browser/tabs.ts';
import { HANDS, copyOf, isPlainName } from '../../src/desk/files.ts';
import { Downloads } from '../../src/engine/downloads.ts';
import { IDLE_MS } from '../../src/desk/lifecycle.ts';
import { settle } from '../support/fake-clock.ts';
import { wholeOf } from '../support/fake-guest.ts';
import { type GuestLab, guestLab } from '../support/guest-lab.ts';
import { macLease, macRun } from '../support/mac-run.ts';

const TEXT = Buffer.from('The numbers of the week.\n');
const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

type Lab = GuestLab & { ORDER: { runId: string; space: string }; quarantine: string[]; hands: string[] };
/** A run holds the Mac, and has looked at the folder: what comes there from now on is its own. */
async function begin(t: TestContext): Promise<Lab> {
  const x = await guestLab(t);
  await x.wake();
  const ORDER = x.lab.x.tx((tx) => macRun(tx));
  await x.files.list(ORDER);
  const { root } = x.lab.x.dir;
  return Object.defineProperties(Object.assign(x, { ORDER }), {
    quarantine: { get: () => names(join(root, 'quarantine')) },
    hands: { get: () => names(join(root, 'run', HANDS)).filter((n) => n !== 'names.json') },
  }) as Lab;
}

test('files_in_out: a file comes out into the quarantine, measured here, and one goes in as it was asked about', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  x.guest.folder.set('week.txt', TEXT);
  const { gen, files, others } = await x.files.list(ORDER);
  assert.deepEqual([files, others], [[{ name: 'week.txt', bytes: TEXT.byteLength }], 0]);
  const got = await x.files.get(ORDER, 'week.txt');
  const { sha256, bytes } = wholeOf(TEXT);
  assert.deepEqual([got.name, got.size, got.sha256], ['week.txt', bytes, sha256]);
  assert.match(got.mediaType, /^text\/plain/);
  assert.deepEqual(readFileSync(got.path), TEXT);
  assert.equal(statSync(got.path).mode & 0o777, 0o600);
  assert.equal(x.quarantine.length, 1);
  assert.deepEqual(x.hands, [], 'nothing stays on its way');

  await x.files.put(ORDER, gen, { name: 'answer.txt', data: TEXT, sha256 });
  assert.deepEqual(x.guest.folder.get('answer.txt'), TEXT);
  assert.deepEqual(x.hands, []);
  // Another file than the one that the owner said yes to never leaves.
  await assert.rejects(x.files.put(ORDER, gen, { name: 'b.txt', data: Buffer.from('other'), sha256 }), {
    code: 'approval_mismatch',
  });
  await assert.rejects(x.files.put(ORDER, gen - 1, { name: 'b.txt', data: TEXT, sha256 }), {
    code: 'stale_control',
  });
  assert.equal(x.guest.folder.has('b.txt'), false);
});

test('files.names: no name leads to another place, hides itself or cannot be read', async (t) => {
  const bad = ['', '.', '..', '../up', 'a/b', 'a\\b', 'a:b', '.hidden', 'a\nb', 'a\u0000b', 'a\u202eb', ' a'];
  for (const name of [...bad, 'é'.repeat(128)]) assert.equal(isPlainName(name), false, JSON.stringify(name));
  for (const name of ['Report 1.pdf', 'Año.txt', '数字.csv']) assert.equal(isPlainName(name), true, name);
  const x = await begin(t);
  const { ORDER } = x;
  x.guest.says = [
    ...bad.map((name) => ({ name: name === '' ? '/' : name, kind: 'file' as const, bytes: 1 })),
    { name: 'folder', kind: 'other', bytes: 0 },
    { name: 'good.txt', kind: 'file', bytes: 1 },
  ];
  const { files, others } = await x.files.list(ORDER);
  assert.deepEqual([files.map((f) => f.name), others], [['good.txt'], bad.length + 1]);
  for (const name of bad) {
    await assert.rejects(x.files.get(ORDER, name), { code: 'invalid_argument' });
    const { sha256 } = wholeOf(TEXT);
    await assert.rejects(x.files.put(ORDER, 0, { name, data: TEXT, sha256 }), { code: 'invalid_argument' });
  }
  assert.equal(x.guest.orders.filter((o) => /^(get|put)/.test(o)).length, 0, 'nobody inside was asked');
});

test('files.kinds: a link, a second name, a folder and a pipe are no file, and nothing of them is kept', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  const { root } = x.lab.x.dir;
  const secret = join(root, 'secret-of-the-host.txt');
  writeFileSync(secret, 'of the host');
  x.guest.folder.set('a.txt', TEXT);
  const said = wholeOf(Buffer.from('of the host'));
  const lays: Record<string, (path: string) => void> = {
    link: (path) => symlinkSync(secret, path),
    'second name': (path) => linkSync(secret, path),
    folder: (path) => mkdirSync(path),
    pipe: (path) => void execFileSync('mkfifo', [path]),
  };
  for (const [what, lay] of Object.entries(lays)) {
    x.guest.lays = (path) => {
      lay(path);
      return said;
    };
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'unsupported' }, what);
    assert.deepEqual([x.quarantine, x.hands], [[], []], what);
  }
  assert.equal(readFileSync(secret, 'utf8'), 'of the host');
});

test('files.lies: another size, another digest, nothing at all or a program under the name of a document', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  const { guest } = x;
  guest.folder.set('a.txt', TEXT);
  const whole = wholeOf(TEXT);
  const other = wholeOf(Buffer.from('x'.repeat(TEXT.byteLength)));
  const cases = [
    { lays: true, says: { ...whole, bytes: whole.bytes + 1 }, code: 'tool_failed' },
    { lays: true, says: other, code: 'tool_failed' },
    { lays: false, says: whole, code: 'tool_failed' },
    { lays: true, says: { ...whole, bytes: 100 * 1024 ** 2 + 1 }, code: 'unsupported' },
  ];
  for (const { lays, says, code } of cases) {
    guest.lays = (path, data) => {
      if (lays) writeFileSync(path, data);
      return says;
    };
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code });
    assert.deepEqual([x.quarantine, x.hands], [[], []]);
  }
  guest.lays = null;
  const machO = Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.alloc(64)]);
  for (const [name, data] of [
    ['report.pdf', machO],
    ['setup.command', Buffer.from('#!/bin/sh\necho hi\n')],
  ] as const) {
    guest.folder.set(name, data);
    await assert.rejects(x.files.get(ORDER, name), { code: 'unsupported' }, name);
    assert.deepEqual(x.quarantine, [], name);
  }
});

test('files.most: a run takes 500 MB, whatever it took them from', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  x.guest.folder.set('a.txt', TEXT);
  const folder = join(x.lab.x.dir.root, 'quarantine');
  mkdirSync(folder, { recursive: true });
  // A file with a hole: it has the size and takes no room.
  const full = join(folder, `${ORDER.runId}-of-the-browser`);
  writeFileSync(full, '');
  truncateSync(full, 500 * 1024 ** 2);
  await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'unsupported' });
  assert.ok(!x.guest.orders.includes('get a.txt'));
  // What another one makes itself still comes out.
  const other = x.lab.x.tx((tx) => macRun(tx, { n: 1 }));
  await x.files.list(other);
  x.guest.folder.set('b.txt', TEXT);
  assert.equal((await x.files.get(other, 'b.txt')).size, TEXT.byteLength);
});

test('files.cut: the owner comes: what is on its way is thrown away, and nothing begins', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  const { guest } = x;
  guest.folder.set('a.txt', TEXT);
  const { gen } = await x.files.list(ORDER);
  const phone = x.device();
  for (const way of ['out', 'in'] as const) {
    const now = way === 'in' ? (await x.files.list(ORDER)).gen : gen;
    const arrives = Promise.withResolvers<undefined>();
    guest.carrying = () => arrives.promise;
    const file = { name: 'b.txt', data: TEXT, sha256: wholeOf(TEXT).sha256 };
    const going = way === 'out' ? x.files.get(ORDER, 'a.txt') : x.files.put(ORDER, now, file);
    const refused = assert.rejects(going, { code: way === 'out' ? 'owner_in_control' : 'outcome_unknown' });
    while (!x.files.isBusy) await new Promise(setImmediate);
    await x.take(phone);
    await refused;
    assert.deepEqual([x.quarantine, x.hands, x.files.isBusy], [[], [], false], way);
    await assert.rejects(x.files.list(ORDER), { code: 'owner_in_control' });
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'owner_in_control' });
    arrives.resolve(undefined);
    guest.carrying = () => Promise.resolve();
    assert.equal(await phone.back(), null);
  }
});

test('files.who: only a run of the space that the guest was made for, and only while it is awake', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  x.guest.folder.set('a.txt', TEXT);
  await assert.rejects(x.files.get({ ...ORDER, runId: '../run' }, 'a.txt'), { code: 'invalid_argument' });
  await x.life.stop({ force: true });
  await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'node_offline' });
  assert.deepEqual(x.quarantine, []);
});

const MB = 1024 ** 2;
/** A file with a hole: it has the size and takes no room. */
function hole(path: string, bytes: number): void {
  writeFileSync(path, '', { mode: 0o600 });
  truncateSync(path, bytes);
}

test('files.whose: the store says whether a run may, whatever the caller says of it', async (t) => {
  const x = await begin(t);
  const { ORDER } = x;
  x.guest.folder.set('a.txt', TEXT);
  const { gen } = await x.files.list(ORDER);
  const file = { name: 'b.txt', data: TEXT, sha256: wholeOf(TEXT).sha256 };
  const refused = async (order: { runId: string }, code: string): Promise<void> => {
    await assert.rejects(x.files.list(order), { code });
    await assert.rejects(x.files.get(order, 'a.txt'), { code });
    await assert.rejects(x.files.put(order, gen, file), { code });
  };
  const run = (o: Parameters<typeof macRun>[1]) => x.lab.x.tx((tx) => macRun(tx, { holds: false, ...o }));
  await refused({ ...ORDER, runId: 'run_01JZ0000000000000000000009' }, 'not_found');
  await refused(
    { ...run({ n: 2, space: 'personal' }), space: 'work' } as { runId: string },
    'policy_blocked',
  );
  await refused(run({ n: 3, state: 'succeeded' }), 'conflict');
  await refused(run({ n: 4 }), 'conflict');
  assert.equal((await x.files.list(ORDER)).files.length, 1, 'the one that holds it goes on');
  // Two that hold it at once: nobody could say whose a file is.
  const beside = run({ n: 5 });
  x.lab.x.tx((tx) => macLease(tx, { ...beside, isBeside: true }));
  await refused(beside, 'conflict');
  await refused(ORDER, 'conflict');
  assert.equal(x.guest.folder.has('b.txt'), false);
});

test('files.private: what a run left whose thread is for one device alone is not there for another', async (t) => {
  const x = await guestLab(t);
  await x.wake();
  const daemon = x.lab.x;
  x.guest.folder.set('from-before.txt', TEXT);
  const shown = async (order: { runId: string }): Promise<string[]> =>
    (await x.files.list(order)).files.map((f) => f.name);
  const { sha256 } = wholeOf(TEXT);

  const closed = daemon.tx((d) => macRun(d, { n: 1, privateTo: 'dev_1' }));
  const { gen, files } = await x.files.list(closed);
  assert.deepEqual(files, [], 'nobody knows whose that one is');
  await x.files.put(closed, gen, { name: 'of the private one.txt', data: TEXT, sha256 });
  x.guest.folder.set('made inside.txt', TEXT);
  assert.deepEqual(await shown(closed), ['of the private one.txt', 'made inside.txt']);

  const open = daemon.tx((d) => macRun(d, { n: 2 }));
  assert.deepEqual(await shown(open), []);
  await assert.rejects(x.files.get(open, 'made inside.txt'), { code: 'not_found' });
  assert.ok(!x.guest.orders.includes('get made inside.txt'));
  x.guest.folder.set('open.txt', TEXT);
  assert.deepEqual(await shown(open), ['open.txt']);
  // Its bytes are known from now on.
  await x.files.get(open, 'open.txt');

  // Another thread for the same device sees both, one for another device what is open.
  assert.deepEqual(await shown(daemon.tx((d) => macRun(d, { n: 3, privateTo: 'dev_1' }))), [
    ...['of the private one.txt', 'made inside.txt', 'open.txt'],
  ]);
  const second = daemon.tx((d) => macRun(d, { n: 4, privateTo: 'dev_2' }));
  assert.deepEqual(await shown(second), ['open.txt']);
  assert.equal((await x.files.get(second, 'open.txt')).sha256, sha256, 'as nobody has written into it');
});

test('files.rewritten: while a run for one device alone has the Mac, each file there may become its own', async (t) => {
  const x = await begin(t);
  const { ORDER, guest } = x;
  const tx = x.lab.x.tx.bind(x.lab.x);
  const SAME_SIZE = Buffer.from(TEXT.toString().replace('week', 'keys'));
  const all = ['kept.txt', 'longer.txt', 'other words.txt', 'never read.txt'];
  for (const name of all) guest.folder.set(name, TEXT);
  assert.equal((await x.files.list(ORDER)).files.length, 4);
  for (const name of all.slice(0, 3)) await x.files.get(ORDER, name);
  const taken = x.quarantine.length;

  // It never asks for the folder, so nothing but its lease says that it was inside.
  tx((d) => macRun(d, { n: 1, privateTo: 'dev_1' }));
  guest.folder.set('longer.txt', Buffer.concat([TEXT, Buffer.from('and more')]));
  guest.folder.set('other words.txt', SAME_SIZE);

  const open = tx((d) => macRun(d, { n: 2 }));
  const shown = async (): Promise<string[]> => (await x.files.list(open)).files.map((f) => f.name);
  assert.deepEqual(await shown(), ['kept.txt', 'other words.txt']);
  for (const name of ['longer.txt', 'never read.txt'])
    await assert.rejects(x.files.get(open, name), { code: 'not_found' }, name);
  // As long as before and with other words: only its bytes show that, and nothing of it is kept.
  await assert.rejects(x.files.get(open, 'other words.txt'), { code: 'not_found' });
  assert.deepEqual([x.quarantine.length, x.hands], [taken, []]);
  assert.equal((await x.files.get(open, 'kept.txt')).sha256, wholeOf(TEXT).sha256);
  assert.deepEqual(await shown(), ['kept.txt']);

  // The one for that device sees what it may have written.
  const again = tx((d) => macRun(d, { n: 3, privateTo: 'dev_1' }));
  assert.equal((await x.files.list(again)).files.length, 4);
});

test('files.unknown: a run that is gone counts as one for a device, and a list that cannot be read shows nothing', async (t) => {
  const x = await begin(t);
  const { ORDER, guest } = x;
  const { dir } = x.lab.x;
  const tx = x.lab.x.tx.bind(x.lab.x);
  guest.folder.set('a.txt', TEXT);
  const shown = async (order: { runId: string }): Promise<number> => (await x.files.list(order)).files.length;
  assert.equal(await shown(ORDER), 1);
  tx((d) => {
    d.prepare("DELETE FROM leases WHERE kind = 'vm'").run([]);
    d.prepare(
      "INSERT INTO leases (id, kind, run_id, resource, pinned, expires_at, created_at) VALUES ('lse_01JZGONE000000000000000000', 'vm', NULL, 'vm:work', 0, 9, 1)",
    ).run([]);
  });
  const next = tx((d) => macRun(d, { n: 1 }));
  assert.equal(await shown(next), 0);

  guest.folder.set('b.txt', TEXT);
  assert.equal(await shown(next), 1);
  const list = join(dir.root, 'run', HANDS, 'names.json');
  for (const [i, broken] of ['{', '{"b.txt":"run_1"}', '{"seq":0,"names":[["b.txt",{"by":[]}]]}'].entries()) {
    writeFileSync(list, broken);
    assert.equal(await shown(tx((d) => macRun(d, { n: 2 + i }))), 0, broken);
  }
});

for (const how of ['the run ends', 'another run gets the Mac'] as const)
  test(`files.lost: when ${how} while a file is on its way, nothing of it is kept and nothing is called done`, async (t) => {
    const x = await begin(t);
    const { ORDER, guest } = x;
    const tx = x.lab.x.tx.bind(x.lab.x);
    guest.folder.set('a.txt', TEXT);
    const { gen } = await x.files.list(ORDER);
    const { sha256 } = wholeOf(TEXT);
    const file = { name: 'b.txt', data: TEXT, sha256 };
    const lose = (n: number): void => {
      if (how === 'the run ends')
        tx((d) => d.prepare("UPDATE runs SET state = 'cancelled' WHERE id = ?").run([ORDER.runId]));
      else tx((d) => macRun(d, { n }));
    };
    guest.carrying = () => Promise.resolve(lose(1));
    await assert.rejects(x.files.get(ORDER, 'a.txt'), { code: 'conflict' });
    assert.deepEqual([x.quarantine, x.hands], [[], []]);

    tx((d) => d.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([ORDER.runId]));
    tx((d) => macLease(d, ORDER));
    guest.carrying = () => Promise.resolve(lose(2));
    // It lies there, and nobody can say what the next one has done with it.
    await assert.rejects(x.files.put(ORDER, gen, file), { code: 'outcome_unknown' });
    assert.ok(guest.folder.has('b.txt'));
  });

test('files.labels: names and files of the Mac carry its space, both marks and where they come from', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('a.txt', TEXT);
  const labels = {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: ['computer:cmp_mac_work'] },
  };
  assert.deepEqual((await x.files.list(x.ORDER)).labels, labels);
  assert.deepEqual((await x.files.get(x.ORDER, 'a.txt')).labels, labels);
});

for (const how of ['pause', 'silence'] as const)
  test(`files.away: a ${how} cuts what is on its way, and no late answer counts`, async (t) => {
    const x = await begin(t);
    const { ORDER, guest } = x;
    guest.folder.set('a.txt', TEXT);
    const { gen } = await x.files.list(ORDER);
    const file = { name: 'b.txt', data: TEXT, sha256: wholeOf(TEXT).sha256 };
    for (const way of ['get', 'put'] as const) {
      const arrives = Promise.withResolvers<undefined>();
      guest.carrying = () => arrives.promise;
      const going = way === 'get' ? x.files.get(ORDER, 'a.txt') : x.files.put(ORDER, gen, file);
      const refused = assert.rejects(going, { code: way === 'get' ? 'node_offline' : 'outcome_unknown' });
      while (!guest.orders.some((o) => o.startsWith(way))) await new Promise(setImmediate);
      if (how === 'pause') await x.life.pause();
      else {
        x.mac.reach('started');
        await x.lab.clock.advance(10_000);
      }
      const isBusy = x.files.isBusy;
      arrives.resolve(undefined);
      await refused;
      await settle();
      assert.deepEqual([isBusy, x.quarantine, x.hands], [false, [], []], way);
      if (how === 'silence') x.mac.reach('ready');
      await x.lab.clock.advance(20_000);
      if (how === 'pause') await x.wake();
      assert.equal(x.life.state, 'awake');
    }
  });

test('files.late: what Xinu Host still writes for one that was cut off does not stay', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('a.txt', TEXT);
  const arrives = Promise.withResolvers<undefined>();
  x.guest.carrying = () => arrives.promise;
  const refused = assert.rejects(x.files.get(x.ORDER, 'a.txt'), { code: 'owner_in_control' });
  while (!x.guest.orders.includes('get a.txt')) await new Promise(setImmediate);
  await x.take(x.device());
  await refused;
  let written = 0;
  x.guest.lays = (path, data) => {
    writeFileSync(path, data);
    written = x.hands.length;
    return undefined;
  };
  arrives.resolve(undefined);
  await settle();
  assert.deepEqual([written, x.hands], [1, []]);
});

test('files.tidy: what an earlier daemon left goes, and what is on its way by then stays', async (t) => {
  const x = await begin(t);
  const { ORDER, guest } = x;
  const { gen } = await x.files.list(ORDER);
  const tidied: Promise<void>[] = [];
  guest.carrying = async () => {
    tidied.push(x.files.tidy());
    for (let i = 0; i < 500 && x.hands.length > 0; i += 1) await new Promise(setImmediate);
  };
  await x.files.put(ORDER, gen, { name: 'b.txt', data: TEXT, sha256: wholeOf(TEXT).sha256 });
  assert.ok(guest.folder.has('b.txt'));
  await Promise.all(tidied);
  writeFileSync(join(x.lab.x.dir.root, 'run', HANDS, '00000000-0000-4000-8000-000000000007'), 'half');
  assert.equal(x.hands.length, 1);
  await x.files.tidy();
  assert.deepEqual(x.hands, []);
  assert.equal((await x.files.list(ORDER)).files.length, 1, 'and whose each file is stays known');
});

test('files.limit_below: Xinu Host is told how much may come', async (t) => {
  const x = await begin(t);
  const { ORDER, guest } = x;
  guest.folder.set('a.txt', TEXT);
  await x.files.get(ORDER, 'a.txt');
  const other = x.lab.x.tx((tx) => macRun(tx, { n: 1 }));
  const folder = join(x.lab.x.dir.root, 'quarantine');
  hole(join(folder, `${other.runId}-00000000-0000-4000-8000-000000000001`), 480 * MB);
  await x.files.list(other);
  guest.folder.set('b.txt', TEXT);
  await x.files.get(other, 'b.txt');
  assert.deepEqual(guest.most, [100 * MB, 20 * MB]);
});

test('files.taken: a name that is there already is a conflict, also in other capitals, and nothing is replaced', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('Plan.txt', Buffer.from('the first'));
  const { gen } = await x.files.list(x.ORDER);
  const { sha256 } = wholeOf(TEXT);
  await assert.rejects(x.files.put(x.ORDER, gen, { name: 'plan.txt', data: TEXT, sha256 }), {
    code: 'conflict',
  });
  assert.deepEqual([...x.guest.folder.keys()], ['Plan.txt']);
});

test('files.unfinished: half a copy never has the name of a file, and one from before a crash goes and counts for nobody', async (t) => {
  const x = await begin(t);
  const { ORDER, guest } = x;
  const folder = join(x.lab.x.dir.root, 'quarantine');
  mkdirSync(folder, { recursive: true });
  const half = `${ORDER.runId}-mac-00000000-0000-4000-8000-000000000001.part`;
  hole(join(folder, half), 500 * MB);
  const large = Buffer.alloc(24 * MB, 'a line of text\n');
  guest.folder.set('large.txt', large);
  let isOver = false;
  const partial: number[] = [];
  const watching = (async () => {
    while (!isOver) {
      for (const name of x.quarantine.filter((n) => !n.endsWith('.part'))) {
        const { size } = statSync(join(folder, name));
        if (size !== large.byteLength) partial.push(size);
      }
      await new Promise(setImmediate);
    }
  })();
  const got = await x.files.get(ORDER, 'large.txt').finally(() => {
    isOver = true;
  });
  await watching;
  assert.deepEqual(partial, []);
  assert.deepEqual(x.quarantine, [basename(got.path)]);
});

test('files.one_allowance: what came from the Mac counts for a page of the same run', async (t) => {
  const x = await begin(t);
  const { runId } = x.ORDER;
  const folder = join(x.lab.x.dir.root, 'quarantine');
  mkdirSync(folder, { recursive: true });
  hole(join(folder, `${runId}-mac-00000000-0000-4000-8000-000000000001`), 500 * MB);
  const downloads = new Downloads(folder);
  const files = new TabFiles({
    ...{ clock: x.lab.clock, quarantine: folder, scratch: join(x.lab.x.dir.root, 'scratch') },
    ...{ room: () => undefined, allowance: () => downloads },
  });
  let pressed = 0;
  const page = { page: {} as Page } as unknown as PageView;
  const refused = assert.rejects(
    files.take(page, runId, () => Promise.resolve((pressed += 1))),
    { code: 'unsupported' },
  );
  await x.lab.clock.advance(60_000);
  await refused;
  assert.equal(pressed, 0, 'nothing is asked for that could not be kept');
});

test('files.use: a file on its way keeps the Mac awake, and the ten minutes begin when it is there', async (t) => {
  const x = await begin(t);
  const { clock } = x.lab;
  x.guest.folder.set('a.txt', TEXT);
  await x.files.list(x.ORDER);
  await clock.advance(IDLE_MS - 60_000);
  const arrives = Promise.withResolvers<undefined>();
  x.guest.carrying = () => arrives.promise;
  const going = x.files.get(x.ORDER, 'a.txt');
  while (!x.guest.orders.includes('get a.txt')) await new Promise(setImmediate);
  await clock.advance(4 * 60_000);
  assert.equal(x.life.state, 'awake');
  arrives.resolve(undefined);
  assert.equal((await going).size, TEXT.byteLength);
  await clock.advance(IDLE_MS - 1);
  assert.equal(x.life.state, 'awake');
  await clock.advance(1);
  assert.equal(x.life.state, 'stopping');
});

test('alone.no_view: without the view no run gets at the folder', async (t) => {
  const x = await begin(t);
  x.hasView = false;
  await assert.rejects(x.files.list(x.ORDER), { code: 'unsupported' });
});

test('alone.no_room: with a full disk no file is carried in either direction', async (t) => {
  const x = await begin(t);
  x.guest.folder.set('a.txt', TEXT);
  const { gen } = await x.files.list(x.ORDER);
  x.isFull = true;
  const { sha256 } = wholeOf(TEXT);
  await assert.rejects(x.files.get(x.ORDER, 'a.txt'), { code: 'disk_low' });
  await assert.rejects(x.files.put(x.ORDER, gen, { name: 'b.txt', data: TEXT, sha256 }), {
    code: 'disk_low',
  });
  assert.equal(x.guest.orders.filter((o) => /^(get|put)/.test(o)).length, 0);
});

test('alone.grows: a file that somebody makes longer while it is copied is cut at its limit', async (t) => {
  const x = await begin(t);
  const to = join(x.lab.x.dir.root, 'copy');
  let pieces = 0;
  // Each look finds one more piece. It ends some time, so that a copy without a limit ends too.
  const file = {
    read: (piece: Buffer) =>
      Promise.resolve({ bytesRead: (pieces += 1) > 20 ? 0 : piece.length, buffer: piece }),
  };
  await assert.rejects(copyOf(file, to, 3 * MB), {
    code: 'unsupported',
  });
  assert.ok(pieces <= 4 && statSync(to).size <= 3 * MB);
});
