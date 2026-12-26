import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import { noteNight } from '../../src/retention/night.ts';
import { cardRecord } from '../../src/store/index.ts';
import { cardWaits } from '../../src/store/inbox.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { words } from '../support/core-tools.ts';
import { ownerRoot } from '../support/folders.ts';
import { FOLDER, keeperOf } from '../support/kept-lab.ts';
import { hostOfFiles, oneDisk } from '../support/mac-disk.ts';
import { type Papers, isFree, papers } from '../support/papers.ts';
import { swapFiles } from '../support/swap-files.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const DAY = 24 * 60 * 60_000;
const textOf = (path: string): string => readFileSync(path, 'utf8');
const said = (x: Papers, code: string): string[] => x.notices(code).map((c) => textAt(c.body, 'text'));
const kept = (x: Papers) => x.p.port('fileParts').kept;
/** One file of the owner that a bot has changed from `one` to `two`. */
async function changed(t: TestContext, o: Parameters<typeof papers>[1] = {}) {
  const x = await papers(t, o);
  x.put('papers/a.txt', 'one');
  const w = await x.p.atWork();
  isFree(await x.write(w, 'a.txt', 'two'));
  return { x, w, file: x.path('a.txt') };
}

test('undo.reason: a file that cannot be put back now waits, with the true reason, and goes back later', async (t) => {
  const cases: Record<string, [RegExp, (x: Papers) => () => void]> = {
    'its folder is away, as with a disk': [
      /Not back yet: .*a\.txt\. Its folder is not there now\. Xinu Bot tries again by itself\./,
      (x) => {
        renameSync(x.path(''), join(x.owner, 'away'));
        return () => renameSync(join(x.owner, 'away'), x.path(''));
      },
    ],
    'the file is away': [
      /Not back yet: Papers\/a\.txt\. It is not there now\./,
      (x) => {
        renameSync(x.path('a.txt'), join(x.owner, 'a'));
        return () => renameSync(join(x.owner, 'a'), x.path('a.txt'));
      },
    ],
    'the version before cannot be read': [
      /Not back yet: Papers\/a\.txt\. The version before could not be read\./,
      (x) => {
        const m = t.mock.method(x.p.port('blobs'), 'open', () => {
          throw new Error('no disk');
        });
        return () => m.mock.restore();
      },
    ],
  };
  for (const [what, [text, breaks]] of Object.entries(cases))
    await t.test(what, async (t) => {
      const { x, file } = await changed(t);
      const mend = breaks(x);
      await x.undo();
      assert.equal(x.rows()[0]?.['state'], 'undo');
      assert.match(said(x, 'files_put_back').join('|'), text);
      const actions = x.notices('files_changed')[0]?.body['actions'];
      assert.deepEqual(actions, ['undo', 'ack'], 'Undo stays on the card');
      // Trying again in vain tells nothing new.
      await kept(x).resume();
      assert.equal(said(x, 'files_put_back').length, 1);
      mend();
      await kept(x).resume();
      assert.equal(textOf(file), 'one');
      assert.deepEqual(said(x, 'files_put_back'), ['As before: Papers/a.txt.']);
      assert.deepEqual(x.notices('files_changed')[0]?.body['actions'], ['ack'], 'nothing is left to undo');
    });

  for (const [code, text] of [
    ['disk_low', /There was no room on the disk\./],
    ['permission_missing', /macOS did not let Xinu Bot write it\./],
    ['tool_failed', /It could not be written\./],
  ] as const)
    await t.test(`${code} when it is written`, async (t) => {
      let isBroken = false;
      const helper = hostOfFiles({
        'system.file_publish': (p) => {
          if (isBroken) throw new XinuError(code, 'no');
          swapFiles(p);
          return { ok: true };
        },
      });
      const { x, file } = await changed(t, { helper });
      isBroken = true;
      await x.undo();
      assert.equal(textOf(file), 'two');
      assert.match(said(x, 'files_put_back').join('|'), text);
      isBroken = false;
      await kept(x).resume();
      assert.equal(textOf(file), 'one');
      assert.deepEqual(readdirSync(x.path('')), ['a.txt']);
    });
});

test('undo.left: only a file that was read and holds other bytes is left as it is', async (t) => {
  const { x, w, file } = await changed(t);
  isFree(await x.write(w, 'a.txt', 'three'));
  writeFileSync(file, 'by the owner');
  await x.undo();
  assert.equal(textOf(file), 'by the owner');
  assert.deepEqual(said(x, 'files_put_back'), ['Left as it is: Papers/a.txt. It was changed since.']);
  assert.deepEqual([...new Set(x.rows().map((r) => r['state']))], ['left']);
});

test('swap.save_between: a save of the owner at the last moment is never lost', async (t) => {
  t.after(() => watchFaults(null));
  const at = (points: Record<string, () => void>) => watchFaults((point) => points[point]?.());
  await t.test('it stays in its place, and the bot is told to read again', async (t) => {
    const { x, w, file } = await changed(t);
    at({ file_before_rename: () => writeFileSync(file, 'by the owner') });
    const c = await x.write(w, 'a.txt', 'three');
    watchFaults(null);
    assert.match(words(c), /^conflict: .*changed meanwhile/);
    assert.equal(textOf(file), 'by the owner');
    assert.deepEqual([readdirSync(x.path('')), x.rows().length], [['a.txt'], 1]);
  });
  await t.test('a new file does not take a name that the owner has just used', async (t) => {
    const { x, w } = await changed(t);
    at({ file_before_rename: () => writeFileSync(x.path('new.txt'), 'by the owner') });
    const c = await x.write(w, 'new.txt', 'by the bot');
    watchFaults(null);
    assert.equal(c.isError, true, words(c));
    assert.equal(textOf(x.path('new.txt')), 'by the owner');
    assert.deepEqual(readdirSync(x.path('')).sort(), ['a.txt', 'new.txt']);
  });
  await t.test('two saves are both there', async (t) => {
    const { x, w, file } = await changed(t);
    at({
      file_before_rename: () => writeFileSync(file, 'first save'),
      file_after_rename: () => writeFileSync(file, 'second save'),
    });
    const c = await x.write(w, 'a.txt', 'three');
    watchFaults(null);
    assert.equal(c.isError, true);
    assert.deepEqual([textOf(file), textOf(x.path('a (saved).txt'))], ['second save', 'first save']);
    assert.match(said(x, 'files_saved_beside').join('|'), /Both are there: .*a\.txt and .*a \(saved\)\.txt/);
  });
  await t.test('also while Undo puts a file back', async (t) => {
    const { x, file } = await changed(t);
    at({ file_before_rename: () => writeFileSync(file, 'by the owner') });
    await x.undo();
    watchFaults(null);
    assert.equal(textOf(file), 'by the owner');
    assert.deepEqual(said(x, 'files_put_back'), ['Left as it is: Papers/a.txt. It was changed since.']);
    assert.deepEqual(readdirSync(x.path('')), ['a.txt']);
  });
  await t.test('also where a disk cannot exchange two files', async (t) => {
    const helper = hostOfFiles({
      'system.file_publish': () => {
        throw new XinuError('unsupported', 'no such step');
      },
    });
    const { x, w, file } = await changed(t, { helper, volumes: oneDisk('exfat', 'local') });
    assert.equal(textOf(file), 'two');
    at({ file_before_rename: () => writeFileSync(file, 'by the owner') });
    const c = await x.write(w, 'a.txt', 'three');
    watchFaults(null);
    assert.match(words(c), /^conflict: /);
    assert.equal(textOf(file), 'by the owner');
    assert.deepEqual(readdirSync(x.path('')), ['a.txt']);
  });
  await t.test('a disk that could, with an older Xinu Host, gets no lesser step', async (t) => {
    const helper = hostOfFiles({
      'system.file_publish': () => {
        throw new XinuError('unsupported', 'of different versions');
      },
    });
    const x = await papers(t, { helper });
    x.put('papers/a.txt', 'one');
    const c = await x.write(await x.p.atWork(), 'a.txt', 'two');
    assert.match(words(c), /^tool_failed: .*Nothing was changed/);
    assert.deepEqual([textOf(x.path('a.txt')), readdirSync(x.path('')), x.rows()], ['one', ['a.txt'], []]);
  });
  await t.test('an answer that came too late counts by what the file holds', async (t) => {
    const helper = hostOfFiles({
      'system.file_publish': (p) => {
        swapFiles(p);
        throw new XinuError('outcome_unknown', 'late');
      },
    });
    const { x, file } = await changed(t, { helper });
    assert.equal(textOf(file), 'two');
    assert.deepEqual([x.rows()[0]?.['state'], readdirSync(x.path(''))], ['written', ['a.txt']]);
  });
});

test('kept.simple_disk: on exFAT the mark of a program says nothing, and tags that cannot go along make it ask', async (t) => {
  const run = async (kind: string, more: string[] = []): Promise<boolean> => {
    const x = await papers(t, { volumes: oneDisk(kind, 'local') });
    for (const name of ['a.txt', ...more]) x.put(`papers/${name}`, 'one');
    chmodSync(x.path('a.txt'), 0o777);
    return (await x.write(await x.p.atWork(), 'a.txt', 'two')).wait === undefined;
  };
  assert.deepEqual(
    [await run('apfs'), await run('exfat'), await run('msdos'), await run('exfat', ['._a.txt'])],
    [false, true, true, false],
  );
});

test('kept.one_notice: later runs of a chat add to its open notice, and it is in no badge', async (t) => {
  const x = await papers(t);
  x.put('papers/a.txt', 'one');
  const thread = x.p.thread();
  const run = async (files: Record<string, string>): Promise<void> => {
    const w = await x.p.atWork({ thread });
    for (const [name, text] of Object.entries(files)) isFree(await x.write(w, name, text));
    await w.end();
  };
  await run({ 'a.txt': 'two', 'b.txt': 'b' });
  await run({ 'a.txt': 'three' });
  await run({ 'c.txt': 'c', 'a.txt': 'four' });
  const [notice, ...others] = x.notices('files_changed');
  assert.equal(others.length, 0);
  assert.deepEqual(notice?.body['actions'], ['undo', 'undo_all', 'ack']);
  assert.match(
    textAt(notice.body, 'text'),
    /^3 files changed since \d+:\d\d\. The last time: Changed Papers\/a\.txt\. Made Papers\/c\.txt\. Undo takes back the last time, "Undo all" everything since \d+:\d\d\./,
  );
  const card = x.p.read((r) => r.prepare('SELECT * FROM cards WHERE id = ?').get([notice.id]));
  assert.equal(cardWaits(cardRecord(card ?? assert.fail())), false);

  await x.undo();
  assert.deepEqual([textOf(x.path('a.txt')), existsSync(x.path('c.txt'))], ['three', false]);
  assert.equal(x.notices('files_changed')[0]?.state, 'open', 'there is more to take back');
  await x.undo({ all: true });
  assert.deepEqual([textOf(x.path('a.txt')), existsSync(x.path('b.txt'))], ['one', false]);
  assert.equal(x.notices('files_changed')[0]?.state, 'resolved');
  assert.equal(said(x, 'files_put_back').length, 2);

  // Another chat has a notice of its own.
  isFree(await x.write(await x.p.atWork(), 'd.txt', 'd'));
  assert.equal(x.notices('files_changed').length, 2);
});

test('kept.after_ok: Undo works on the closed notice too, and what comes next is told of anew', async (t) => {
  const { x, w, file } = await changed(t);
  await w.end();
  const [notice] = x.notices('files_changed');
  x.p.tx((tx) => tx.updateCard(notice?.id ?? '', { state: 'resolved', resolvedBy: x.p.phone.deviceId }));
  await x.p.clock.jump(20 * DAY);
  await x.undo();
  assert.equal(textOf(file), 'one');
  assert.deepEqual(x.notices('files_changed')[0]?.body['actions'], ['ack']);
  await assert.rejects(x.undo(), codeIs('not_found'));
  isFree(await x.write(await x.p.atWork({ thread: w.run.threadId }), 'a.txt', 'again'));
  assert.equal(x.notices('files_changed').length, 2);
});

test('kept.bound', async (t) => {
  await t.test('where there is no room for the version before, the bot asks', async (t) => {
    const { x, w, file } = await changed(t);
    t.mock.method(kept(x), 'hasRoomFor', (bytes: number) => bytes !== 3);
    const c = await x.write(w, 'a.txt', 'three');
    assert.equal(c.wait?.needs, 'approval');
    await x.answer(w, c);
    assert.deepEqual([textOf(file), x.rows().length], ['three', 1], 'and with the yes it is written');
  });
  await t.test('the oldest go first once they are older than 7 days, a run as a whole', async (t) => {
    const s = tempStore(t);
    const root = ownerRoot(t);
    const keeper = keeperOf({
      ...{ store: () => s.store, blobs: s.blobs, clock: s.clock, log: s.log },
      maxBytes: 30,
    });
    const change = async (runId: string, name: string, was: string): Promise<void> => {
      const path = join(root, name);
      writeFileSync(path, was);
      const data = Buffer.from(was);
      const old = { data, sha256: sha256(data) };
      await keeper.replace({ runId, folderId: FOLDER, path, old, next: Buffer.from(`${was}!`) });
    };
    const run = (): string => {
      const [id, thread] = [s.newId('run'), s.thread()];
      s.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane,
               budget_micro, spent_micro, generation, created_at)
             VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0)`,
          )
          .run([id, thread]),
      );
      return id;
    };
    const names = (): string[] =>
      s.store
        .readTx((r) => r.prepare('SELECT path FROM kept_files ORDER BY id').all())
        .map((r) => String(r['path']).slice(root.length + 1));
    const first = run();
    await change(first, 'a', 'aaaaaaaaaa');
    // The same bytes are there once, and each of the two files has its row.
    await change(first, 'a2', 'aaaaaaaaaa');
    assert.deepEqual(names(), ['a', 'a2']);
    assert.deepEqual([keeper.hasRoomFor(20), keeper.hasRoomFor(21)], [true, false]);
    await change(first, 'b', 'bbbbbbbbbb');
    await s.clock.jump(DAY);
    await change(run(), 'c', 'cccccccccc');
    assert.deepEqual([keeper.hasRoomFor(0), keeper.hasRoomFor(1)], [true, false]);
    // Without room for a whole version nothing is written, not even over bytes that are there already.
    await assert.rejects(change(run(), 'c2', 'cccccccccc'), codeIs('conflict'));
    assert.equal(textOf(join(root, 'c2')), 'cccccccccc');
    assert.deepEqual(names(), ['a', 'a2', 'b', 'c']);
    await s.clock.jump(6 * DAY + 1);
    assert.deepEqual(
      [keeper.hasRoomFor(0), keeper.hasRoomFor(1)],
      [true, false],
      'the clock alone frees none',
    );
    noteNight({ store: () => s.store }, s.clock.now(), s.clock.now());
    assert.deepEqual([keeper.hasRoomFor(20), keeper.hasRoomFor(21)], [true, false]);
    await change(run(), 'd', 'dddddddddd');
    assert.deepEqual(names(), ['c', 'd']);
    const gone = s.store.readTx((r) =>
      r.prepare("SELECT state, json_extract(body, '$.text') AS text FROM cards ORDER BY id").all(),
    )[0];
    assert.equal(gone?.['state'], 'resolved');
    assert.match(String(gone['text']), /What was there before is not kept any more\.$/);
  });
});

test('undo.across_presses: an earlier change waits for the later one of the same file', async (t) => {
  let isBroken = false;
  const helper = hostOfFiles({
    'system.file_publish': (p) => {
      if (isBroken) throw new XinuError('disk_low', 'no');
      swapFiles(p);
      return { ok: true };
    },
  });
  const { x, w, file } = await changed(t, { helper });
  await w.end();
  isFree(await x.write(await x.p.atWork({ thread: w.run.threadId }), 'a.txt', 'three'));
  isBroken = true;
  await x.undo();
  await x.undo({ all: true });
  assert.deepEqual(
    [...new Set(x.rows().map((r) => r['state']))],
    ['undo'],
    'nothing is taken for an edit of the owner',
  );
  isBroken = false;
  await kept(x).resume();
  await kept(x).resume();
  assert.equal(textOf(file), 'one');
});

test('undo.later_first: Undo of an older change never takes away what the owner wrote after it', async (t) => {
  for (const how of ['in two chats', 'in one chat, with an OK between'] as const)
    await t.test(how, async (t) => {
      const x = await papers(t);
      const file = x.put('papers/todo.md', 'Monday');
      const w = await x.p.atWork();
      isFree(await x.write(w, 'todo.md', '# Today'));
      await w.end();
      const [first] = x.notices('files_changed').map((c) => c.id);
      if (how !== 'in two chats')
        x.p.tx((tx) => tx.updateCard(first ?? '', { state: 'resolved', resolvedBy: x.p.phone.deviceId }));
      writeFileSync(file, 'Tuesday');
      const later = await x.p.atWork(how === 'in two chats' ? {} : { thread: w.run.threadId });
      isFree(await x.write(later, 'todo.md', '# Today'));
      await later.end();
      const second = x.notices('files_changed').find((c) => c.id !== first)?.id;

      await x.undo({ card: first });
      assert.equal(textOf(file), '# Today');
      assert.deepEqual(said(x, 'files_put_back'), ['Left as it is: Papers/todo.md. It was changed since.']);
      await x.undo({ card: second });
      assert.equal(textOf(file), 'Tuesday');
      assert.deepEqual(
        x.rows().map((r) => r['state']),
        ['left', 'undone'],
      );
    });
});
