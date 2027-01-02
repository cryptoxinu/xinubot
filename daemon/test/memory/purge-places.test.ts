import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { noteUpload } from '../../src/gateway/files.ts';
import { addLines, addMeeting, readMeeting } from '../../src/meetings/rows.ts';
import { digests } from '../../src/memory/tombstones.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { filesBelow } from '../../src/store/datadir.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { type CacheKey, WebCache } from '../../src/web/cache.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { night, withNights } from '../support/nights.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { DEVICE, NO_LABELS, tempRoot } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const SAID = 'The boathouse at quokkatown is for rent.';
const HOLDS = `A line before.\n${SAID}\n`;

const ids = (x: MemoryTest): string[] =>
  x.store.readTx((r) =>
    r
      .prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n")
      .all()
      .map((m) => String(m['id'])),
  );
async function purge(x: MemoryTest, refs: string[], keepsOldSets = false): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  await p.written(x.tx((t) => p.begin(t, g, keepsOldSets)));
  await p.idle();
}
const notice = (x: MemoryTest): string =>
  textAt(x.openCards('notice').find((c) => c.body['code'] === 'purge_done')?.body ?? {}, 'text');
/** The owner has said it in a chat. */
async function told(t: TestContext): Promise<{ x: MemoryTest; message: string }> {
  const x = await memoryStart(t);
  await x.tell(x.chat(), SAID);
  const [message = ''] = ids(x);
  return { x, message };
}
/** The owner names the message and ticks every place in these folders. */
async function purgeIn(x: MemoryTest, message: string, folder: string): Promise<void> {
  const { places } = await x.port('purger').card([message], '');
  await purge(x, [message, ...places.flatMap((p) => (p.place === folder ? [p.ref] : []))]);
}

// -- What a night has let go (OA-10)

/** A bot that reads the message in its first step and tells it in its own words in the second, beside a call. */
async function retold(t: TestContext) {
  const tool = (name: string, forgets: string[]) =>
    fakeTool(name, { go: { does: () => words('Done.') } }, { forgets });
  const x = await memoryStart(t, {
    tools: [tool('desk', ['text']), tool('atlas', [])],
    modules: withNights,
    extend: () => ['desk', 'atlas'].forEach((name) => registerFacts(name, '*', [])),
  });
  const call = (name: string, more: Turn['events'] = []): Turn => ({
    events: [...more, { tool_call: { name, args: { op: 'go', text: 'x' } } }, { stop: 'tool_calls' }],
  });
  const thread = x.chat();
  await x.tell(
    thread,
    'I am off to see small marsupials.',
    ...[call('atlas'), call('desk', [{ text: 'A trip to the quokkas, then.' }]), says('Have fun.')],
  );
  const [message = ''] = ids(x);
  const holding = (): string[] =>
    readdirSync(x.dir.blobs).filter((f) => readFileSync(join(x.dir.blobs, f), 'latin1').includes('quokkas'));
  assert.ok(holding().length > 0);
  const named = (): Set<unknown> =>
    new Set(
      x.store
        .readTx((r) =>
          r.prepare('SELECT result_blob AS b FROM steps UNION SELECT observation_blob FROM sessions').all(),
        )
        .map((s) => s['b']),
    );
  return { x, thread, message, holding, named };
}

test('purge.let_go: a purge after a night takes the file that the night put another one in the place of (OA-10)', async (t) => {
  const { x, thread, message, holding, named } = await retold(t);
  await x.away(31 * 60_000);
  await x.tell(thread, 'Good morning.');
  await night(x);
  assert.ok(
    holding().some((f) => !named().has(f)),
    'the step as it was before the night is still there',
  );
  await purge(x, [message]);
  assert.deepEqual(holding(), []);
});

test('purge.let_go: a purge in the days after its steps have expired takes their files (OA-10)', async (t) => {
  const { x, message, holding } = await retold(t);
  await x.away(70 * DAY_MS);
  await night(x);
  assert.ok(holding().length > 0, 'they have a day of grace');
  await purge(x, [message]);
  assert.deepEqual(holding(), []);
});

test('purge.let_go: what waits for the sweep goes with every purge, and an upload that is not sent yet stays (OA-10)', async (t) => {
  const { x, message } = await told(t);
  const blobs = x.port('blobs');
  const put = (text: string, mediaType: string, origin: 'owner' | 'agent', isUsed: boolean): string => {
    const { sha256 } = x.tx((tx) => {
      const file = blobs.putIn(tx, Buffer.from(text), { mediaType, origin, labels: NO_LABELS });
      if (isUsed) blobs.addRef(tx, file.sha256);
      return file;
    });
    if (isUsed) x.tx((tx) => blobs.dropRef(tx, sha256));
    return sha256;
  };
  const goes = [
    put('{"a call": "as it waited"}', 'application/json', 'agent', true),
    put('{"a step": "that never came to be"}', 'application/json', 'agent', false),
    put('a long answer', 'text/plain', 'agent', true),
  ];
  const stays = [
    put('{"an upload": "of the owner"}', 'application/json', 'owner', false),
    put('an upload of the owner', 'text/plain', 'owner', false),
    put('a picture that a tool has just made', 'image/png', 'agent', false),
  ];
  // The bytes of an upload can have been here before, from a tool.
  const again = put('{"an upload": "that a tool had brought before"}', 'application/json', 'agent', true);
  const upload = { deviceId: DEVICE, sha256: again, mediaType: 'application/json', at: x.clock.now() };
  x.tx((tx) => {
    noteUpload(tx, upload);
  });
  stays.push(again);
  await purge(x, [message]);
  const there = (all: string[]): boolean[] => all.map((sha256) => existsSync(join(x.dir.blobs, sha256)));
  assert.deepEqual(
    [there(goes), there(stays)],
    [
      [false, false, false],
      [true, true, true, true],
    ],
  );
});

// -- Folders and files that cannot be opened (OA-13)

/** Folders without rights, which have them again when the test ends, so that they can be removed. */
async function without(rights: [path: string, mode: number][], fn: () => Promise<void>): Promise<void> {
  for (const [path, mode] of rights) chmodSync(path, mode);
  try {
    await fn();
  } finally {
    for (const [path] of rights) if (existsSync(path)) chmodSync(path, 0o700);
  }
}

test('purge.closed: a folder of a command that nobody may open or change is opened and cleaned (OA-13)', async (t) => {
  const { x, message } = await told(t);
  const folder = (name: string): string => join(x.dir.root, 'workspaces', 'run_1', name);
  const files = [
    join(folder('closed'), 'a.txt'),
    join(folder('read-only'), 'b.txt'),
    join(folder('no-way-in'), 'deeper', 'c.txt'),
  ];
  for (const name of ['closed', 'read-only', join('no-way-in', 'deeper')])
    mkdirSync(folder(name), { recursive: true });
  for (const path of files) writeFileSync(path, HOLDS);
  await without(
    [
      [folder('closed'), 0],
      [folder('read-only'), 0o555],
      [folder('no-way-in'), 0o400],
    ],
    async () => {
      await purgeIn(x, message, 'workspaces/');
      assert.deepEqual(files.map(existsSync), [false, false, false]);
      assert.match(notice(x), /^Purged from this Mac\./);
    },
  );
});

test('purge.closed: a place that cannot be opened ends no purge, and the owner is told of it (OA-13)', async (t) => {
  const { x, message } = await told(t);
  const logs = join(x.dir.root, 'logs');
  const [closed, telling, locked] = ['closed', 'The boathouse at quokkatown is for rent', 'locked'].map(
    (name) => join(logs, name),
  ) as [string, string, string];
  for (const path of [closed, telling, locked]) mkdirSync(path);
  writeFileSync(join(locked, 'a.txt'), HOLDS);
  chmodSync(join(locked, 'a.txt'), 0o400);
  writeFileSync(join(logs, 'b.txt'), HOLDS);
  await without(
    [
      [closed, 0],
      [telling, 0],
      [locked, 0o500],
    ],
    async () => {
      const card = await x.port('purger').card([message], '');
      assert.deepEqual(card.notOpened.toSorted(), [
        'logs/The boathouse at quokkatown is for rent',
        'logs/closed',
      ]);
      await purgeIn(x, message, 'logs/');
      assert.equal(x.count("SELECT count(*) FROM messages WHERE blocks LIKE '%quokkatown%'"), 0);
      assert.equal(readFileSync(join(logs, 'b.txt'), 'utf8'), '');
      assert.equal(x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done'"), 1);
      assert.ok(!x.f.lines.some((l) => l.includes('purge.waits')), 'nothing is tried again');
      const text = notice(x);
      assert.doesNotMatch(text, /Purged from this Mac/);
      assert.match(text, /could not be opened or changed.*logs\/closed/);
      assert.doesNotMatch(text, /quokkatown/, 'a name that holds the words is not written down again');
      assert.equal(x.count("SELECT count(*) FROM tombstones WHERE match LIKE '%quokkatown%'"), 0);
    },
  );
});

test('store.files_below: a folder that goes while it is listed is empty (OA-13)', (t) => {
  const root = tempRoot(t);
  mkdirSync(join(root, 'there'), { recursive: true });
  writeFileSync(join(root, 'there', 'a'), 'x');
  assert.deepEqual(filesBelow(join(root, 'gone')), []);
  assert.equal(filesBelow(root).length, 1);
});

test('purge.old_backups: the card does not say that all is gone while older backups stay (OA-10)', async (t) => {
  const { x, message } = await told(t);
  await purge(x, [message], true);
  assert.match(notice(x), /^Purged, but not all of it is gone from this Mac\. You kept the older backups/);
});

// -- Links (OA-14, OA-15)

test('purge.second_name: a file that has a name outside our folders as well is not emptied, and is named (OA-14)', async (t) => {
  const { x, message } = await told(t);
  const outside = tempRoot(t);
  mkdirSync(outside, { recursive: true });
  const mine = join(outside, 'lease.txt');
  writeFileSync(mine, HOLDS);
  const inside = (name: string): string => join(x.dir.root, 'logs', name);
  linkSync(mine, inside('copy.txt'));
  linkSync(mine, inside('copy-2.txt'));
  // Both names of this one are ours.
  writeFileSync(inside('one.txt'), HOLDS);
  linkSync(inside('one.txt'), inside('two.txt'));
  await purgeIn(x, message, 'logs/');
  assert.equal(readFileSync(mine, 'utf8'), HOLDS);
  const left = ['copy.txt', 'copy-2.txt', 'one.txt', 'two.txt'].filter(
    (name) => existsSync(inside(name)) && readFileSync(inside(name), 'utf8') !== '',
  );
  assert.deepEqual(left, []);
  const text = notice(x);
  assert.doesNotMatch(text, /Purged from this Mac/);
  assert.match(text, /another name outside.*logs\/copy-2\.txt, logs\/copy\.txt/);
  assert.doesNotMatch(text, /one\.txt/);
});

test('purge.links: the card says that no linked file was searched (OA-15)', async (t) => {
  const { x, message } = await told(t);
  assert.ok((await x.port('purger').card([message], '')).notSearched.includes('linked_files'));
});

// -- What a search leaves out, and whom it tells what (ME-5, ME-19, ME-21, ME-22)

const MIB = 1024 * 1024;
const LINE = 'A line of a long list.\n';
const long = (bytes: number): string => LINE.repeat(Math.ceil(bytes / LINE.length)).slice(0, bytes);
/** A stored file that something here has, and no conversation is made of. */
const stored = (x: MemoryTest, text: string, mediaType = 'text/plain'): string =>
  x.tx((tx) => {
    const blobs = x.port('blobs');
    const { sha256 } = blobs.putIn(tx, Buffer.from(text), { mediaType, origin: 'agent', labels: NO_LABELS });
    blobs.addRef(tx, sha256);
    return sha256;
  });
/** A folder of a run, and files in it. */
function inWorkspace(x: MemoryTest, run: string, files: Record<string, string>): (name: string) => string {
  const folder = join(x.dir.root, 'workspaces', run);
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return (name) => join(folder, name);
}
const runIn = (x: MemoryTest, thread: string): string =>
  x.store.readTx((r) => String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']));

test('purge.meeting: copies of the transcript in files are offered even when the notes omit the words', async (t) => {
  const x = await memoryStart(t);
  const threadId = x.chat();
  const id = 'mtg_01JZ0000000000000000000001';
  x.tx((tx) => {
    addMeeting(
      tx,
      {
        id,
        threadId,
        deviceId: DEVICE,
        bot: 'primary',
        space: 'work',
        title: 'Monday',
        sound: 'both',
        startedAt: 1,
      },
      1,
    );
    const meeting = readMeeting(tx, id);
    assert.ok(meeting);
    addLines(tx, meeting, [{ n: 1, at: 0, who: 'mac', text: SAID }], 2);
  });
  const at = inWorkspace(x, 'run_1', { 'copy.txt': HOLDS, 'other.txt': 'Leave this one.' });
  const blob = stored(x, SAID);
  const { places } = await x.port('purger').card([id], '');
  const files = places.filter((p) => p.place === 'workspaces/' || p.place === 'blobs/');
  assert.deepEqual(files.map((p) => p.place).sort(), ['blobs/', 'workspaces/']);
  await purge(x, [id, ...files.map((p) => p.ref)]);
  assert.equal(existsSync(at('copy.txt')), false);
  assert.equal(existsSync(join(x.dir.blobs, blob)), false);
  assert.equal(existsSync(at('other.txt')), true);
});

test('purge.long_files: a text of more than eight megabytes is searched to its end (ME-22)', async (t) => {
  const { x, message } = await told(t);
  const at = inWorkspace(x, 'run_1', {
    'first.txt': `${SAID}\n${long(9 * MIB)}`,
    'last.txt': `${long(17 * MIB)}\n${SAID}`,
    // Its middle stands where the first piece ends.
    'across.txt': `${long(8 * MIB - 20)}\n${SAID}\n${long(MIB)}`,
    'other.txt': long(9 * MIB),
  });
  const json = stored(
    x,
    JSON.stringify([long(9 * MIB), 'The boathouse at quokkatown\nis for rent.']),
    'application/json',
  );
  const { places } = await x.port('purger').card([message], '');
  assert.deepEqual(places.map((p) => p.place).sort(), [
    'blobs/',
    ...['workspaces/', 'workspaces/', 'workspaces/'],
  ]);
  await purge(x, [message, ...places.map((p) => p.ref)]);
  assert.deepEqual(
    ['first.txt', 'last.txt', 'across.txt', 'other.txt'].map((name) => existsSync(at(name))),
    [false, false, false, true],
  );
  assert.equal(existsSync(join(x.dir.blobs, json)), false);
  assert.match(notice(x), /^Purged from this Mac\./);
});

test('purge.unread: a stored file that nobody can read is named, and a damaged one is searched as it is (ME-22)', async (t) => {
  const { x, message } = await told(t);
  const [closed, damaged] = [stored(x, 'Something else.'), stored(x, 'A list of names.')];
  const step = x.store.readTx((r) =>
    String(r.prepare('SELECT result_blob FROM steps WHERE result_blob IS NOT NULL').get()?.['result_blob']),
  );
  const at = (sha256: string): string => join(x.dir.blobs, sha256);
  writeFileSync(at(damaged), HOLDS);
  await without(
    [
      [at(closed), 0],
      [at(step), 0],
    ],
    async () => {
      const card = await x.port('purger').card([message], '');
      assert.deepEqual(card.notOpened.toSorted(), [closed, step].map((sha) => `blobs/${sha}`).toSorted());
      await purgeIn(x, message, 'blobs/');
      // The step is of the chat where it was said, so it goes unread, and nothing speaks of it any more.
      assert.deepEqual([closed, damaged, step].map(at).map(existsSync), [true, false, false]);
      const text = notice(x);
      assert.match(text, new RegExp(`could not be opened or changed.*blobs/${closed}`));
      assert.ok(!text.includes(step));
      assert.equal(x.count('SELECT count(*) FROM tombstones WHERE instr(match, ?) > 0', step), 0);
    },
  );
});

test('purge.private_files: what lies in the folder of a private talk is on no card of another device (ME-5)', async (t) => {
  const { x, message } = await told(t);
  const [open] = x.store.readTx((r) => r.prepare('SELECT id FROM runs').all()).map((r) => String(r['id']));
  const secret = x.chat({ privateTo: 'dev_phone' });
  await x.tell(secret, 'Good morning.');
  const run = runIn(x, secret);
  inWorkspace(x, open ?? '', { 'open.txt': `Open: ${SAID}` });
  const at = inWorkspace(x, run, { 'secret.txt': `Secret: ${SAID}`, 'closed.txt': 'x' });
  writeFileSync(join(x.dir.root, 'logs', 'job.txt'), `Of any talk: ${SAID}`);
  await without([[at('closed.txt'), 0]], async () => {
    const seenBy = async (device: string) => {
      const { places, notOpened } = await x.port('purger').card([message], device);
      return [places.map((p) => p.preview.split(':')[0]).sort(), notOpened];
    };
    assert.deepEqual(await seenBy('dev_phone'), [
      ['Of any talk', 'Open', 'Secret'],
      [`workspaces/${run}/closed.txt`],
    ]);
    assert.deepEqual(await seenBy('dev_tablet'), [['Open'], ['workspaces/']]);
  });
});

test('purge.link_cards: a card of a page goes with the words in it, and one of a private talk is told to its device alone', async (t) => {
  const { x, message } = await told(t);
  const cache = new WebCache({ store: () => x.store, blobs: () => x.port('blobs'), clock: x.clock });
  const keyOf = (privateTo: string): CacheKey => ({
    ...{ kind: 'fetch', space: 'personal', privateTo, url: 'https://example.org/', part: 'card' },
  });
  for (const [privateTo, title] of [
    ['dev_phone', `Own: ${SAID}`],
    ['', `All: ${SAID}`],
  ] as const)
    cache.put(keyOf(privateTo), { value: { title }, labels: NO_LABELS, ttl: DAY_MS });
  const seenBy = async (device: string): Promise<string> =>
    JSON.stringify((await x.port('purger').card([message], device)).places);
  // Whether there is a private talk or not, each copy says itself for whom it was read.
  for (const before of [() => undefined, () => void x.chat({ privateTo: 'dev_phone' })]) {
    before();
    const [phone, tablet] = [await seenBy('dev_phone'), await seenBy('dev_tablet')];
    assert.match(phone, /Own: /);
    assert.match(phone, /All: /);
    assert.match(tablet, /All: /, 'what was read for all is told to all');
    assert.doesNotMatch(tablet, /Own: /);
  }
  const { places } = await x.port('purger').card([message], 'dev_phone');
  await purge(x, [message, ...places.map((p) => p.ref)]);
  assert.deepEqual(await Promise.all(['dev_phone', ''].map((d) => cache.get(keyOf(d)))), [null, null]);
});

test('purge.one_file: of two names that differ in a mark only the ticked file goes, and an older ref still finds its own (ME-19)', async (t) => {
  const { x, message } = await told(t);
  const names = ["Lena's list.txt", 'Lenas list.txt', 'old.txt'];
  const at = inWorkspace(x, 'run_1', Object.fromEntries(names.map((name, i) => [name, `${i}: ${SAID}`])));
  const { places } = await x.port('purger').card([message], '');
  const ticked = places.find((p) => p.preview.startsWith('0:'));
  const older = `file:${x.store.readTx(digests)('workspaces/run_1/old.txt')}`;
  await purge(x, [message, ticked?.ref ?? '', older]);
  assert.deepEqual(names.map(at).map(existsSync), [false, true, false]);
});

test('purge.apostrophe: a name with one is found in a file, whichever sign it is written with (ME-21)', async (t) => {
  const x = await memoryStart(t);
  await x.tell(x.chat(), "O'Brien rents the boathouse at quokkatown.");
  const at = inWorkspace(x, 'run_1', {
    'same.txt': "O'Brien rents the boathouse at quokkatown.",
    'curly.txt': 'O’Brien rents the boathouse at quokkatown.',
  });
  await purgeIn(x, ids(x)[0] ?? '', 'workspaces/');
  assert.deepEqual(['same.txt', 'curly.txt'].map(at).map(existsSync), [false, false]);
});
