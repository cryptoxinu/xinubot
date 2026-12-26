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
import { jobs } from '../../src/engine/registry.ts';
import { noteUpload } from '../../src/gateway/files.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { retentionModule } from '../../src/retention/module.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { dataDir, filesBelow } from '../../src/store/datadir.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { rest } from '../support/engine-start.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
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
  let root = '';
  const own = retentionModule({
    get dir() {
      return dataDir(root);
    },
  });
  const tool = (name: string, forgets: string[]) =>
    fakeTool(name, { go: { does: () => words('Done.') } }, { forgets });
  const x = await memoryStart(t, {
    tools: [tool('desk', ['text']), tool('atlas', [])],
    modules: [own],
    extend: () => ['desk', 'atlas'].forEach((name) => registerFacts(name, '*', [])),
  });
  root = x.dir.root;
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
  const night = async (): Promise<void> => {
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO meta (key, value, created_at) VALUES ('retention_at', ?, 0)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run([String(x.clock.now() - DAY_MS)]),
    );
    await jobs.get('retention')?.fn();
    await rest();
  };
  const named = (): Set<unknown> =>
    new Set(
      x.store
        .readTx((r) =>
          r.prepare('SELECT result_blob AS b FROM steps UNION SELECT observation_blob FROM sessions').all(),
        )
        .map((s) => s['b']),
    );
  return { x, thread, message, holding, night, named };
}

test('purge.let_go: a purge after a night takes the file that the night put another one in the place of (OA-10)', async (t) => {
  const { x, thread, message, holding, night, named } = await retold(t);
  await x.away(31 * 60_000);
  await x.tell(thread, 'Good morning.');
  await night();
  assert.ok(
    holding().some((f) => !named().has(f)),
    'the step as it was before the night is still there',
  );
  await purge(x, [message]);
  assert.deepEqual(holding(), []);
});

test('purge.let_go: a purge in the days after its steps have expired takes their files (OA-10)', async (t) => {
  const { x, message, holding, night } = await retold(t);
  await x.away(70 * DAY_MS);
  await night();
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
