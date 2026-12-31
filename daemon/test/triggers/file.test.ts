import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { type Folder, layered } from '../../src/tools/paths/folders.ts';
import { rest } from '../support/engine-start.ts';
import { HOUR, MINUTE, id, tells } from '../support/scheduler-lab.ts';
import { NO_LABELS, tempRoot } from '../support/temp-store.ts';
import { hostOfFiles } from '../support/mac-disk.ts';
import { triggersLab, watches } from '../support/triggers-lab.ts';

const at = (relPath = ''): Trigger => ({ kind: 'file', path: { folderId: 'fol_1', relPath } });

/** A folder `Post` of the owner that is open, one of another space in it, and the files on a real disk. */
async function lab(t: TestContext) {
  const made = tempRoot(t);
  mkdirSync(made, { recursive: true });
  const root = realpathSync.native(made);
  const own = join(root, 'post');
  for (const f of ['post/work', 'elsewhere']) mkdirSync(join(root, f), { recursive: true });
  const folder = (o: Partial<Folder>): Folder => ({
    ...{ id: 'fol_1', space: 'personal', label: 'Post', path: own, access: 'read', ...o },
  });
  const work = folder({ id: 'fol_2', space: 'work', label: 'Work', path: join(own, 'work') });
  let open = [folder({}), work];
  let isAway = false;
  const listeners = new Map<string, () => void>();
  const x = await triggersLab(
    t,
    {},
    {
      wire: (h) =>
        h.provide('folders', {
          list: (space: string) => open.filter((f) => f.space === space),
          layers: (space: string) =>
            layered(
              open.map((f) => ({ folder: f, counts: true })),
              space,
            ),
          isAway: () => isAway,
        } as never),
      watchFolder(path, changed) {
        listeners.set(path, changed);
        return { close: () => void listeners.delete(path) };
      },
    },
  );
  const put = (name: string, text = name): void => writeFileSync(join(own, name), text);
  return {
    ...{ x, root, own, put, listeners },
    close: () => void (open = []),
    away: (yes: boolean) => {
      isAway = yes;
      open = yes ? [] : [folder({}), work];
    },
    /** The system says that something has happened there, and then nothing for a while. */
    quiet: async (ms = 3000) => {
      listeners.get(own)?.();
      await x.pass(ms, 250);
    },
    events: (slug: string): JsonObject[] =>
      x.scripts.seen.filter((j) => j.input.automation === slug).flatMap((j) => j.input.events),
  };
}

test('file.places: a burst is one firing after two quiet seconds, with what is new, changed and gone', async (t) => {
  const { x, own, put, quiet, events } = await lab(t);
  put('old.txt');
  put('gone.txt');
  await x.make(watches('post', at()));
  await x.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(events('post'), [], 'what lay there starts nothing');

  for (const part of ['a', 'ab', 'abc']) {
    put('scan.pdf', part);
    await quiet(1500);
  }
  assert.deepEqual(events('post'), [], 'somebody still writes');
  put('old.txt', 'other words');
  rmSync(join(own, 'gone.txt'));
  for (const passing of ['.DS_Store', '.env', 'film.mp4.crdownload', '~$letter.docx']) put(passing);
  await quiet();
  assert.deepEqual(events('post'), [
    {
      folder: own,
      changes: [
        { name: 'gone.txt', change: 'gone' },
        { name: 'old.txt', change: 'changed' },
        { name: 'scan.pdf', change: 'new' },
      ],
      count: 3,
    },
  ]);
  assert.deepEqual(x.all('post')[0]?.labels, {
    ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: ['folder:fol_1'] },
  });

  // Another name is one that is gone and one that is new. What lies in a folder of it is no child of it.
  renameSync(join(own, 'scan.pdf'), join(own, 'bill.pdf'));
  await quiet();
  assert.deepEqual(events('post')[1]?.['changes'], [
    { name: 'bill.pdf', change: 'new' },
    { name: 'scan.pdf', change: 'gone' },
  ]);
  put('work/deep.txt');
  await quiet();
  renameSync(join(own, 'bill.pdf'), join(own, 'scan.pdf'));
  await quiet();
  renameSync(join(own, 'scan.pdf'), join(own, 'bill.pdf'));
  await quiet();
  assert.equal(events('post').length, 4, 'there and back again are two');
  // Of what the system never told, the next look hears.
  put('silent.txt');
  await x.pass(6 * MINUTE, 1000);
  assert.equal(events('post').length, 5);
});

test('file.places: one file, which may come later, and one that goes', async (t) => {
  const { x, own, put, quiet, events } = await lab(t);
  await x.make(watches('one', at('export.csv')));
  put('other.csv');
  await quiet();
  assert.deepEqual(events('one'), []);
  put('export.csv');
  await quiet();
  rmSync(join(own, 'export.csv'));
  await quiet();
  assert.deepEqual(
    events('one').map((e) => e['changes']),
    [[{ name: 'export.csv', change: 'new' }], [{ name: 'export.csv', change: 'gone' }]],
  );
});

test('file.places: a link out of the folder, a sensitive place and what is not open are refused, then and later', async (t) => {
  const { x, root, own, put, quiet, events, close, away, listeners } = await lab(t);
  symlinkSync(join(root, 'elsewhere'), join(own, 'link'));
  // A link whose end is missing, a file taken for a folder, and a guarded name that leads to something open.
  mkdirSync(join(root, '.ssh'));
  writeFileSync(join(root, '.ssh/key'), 'planted');
  symlinkSync(join(root, '.ssh/none'), join(own, 'gone'));
  symlinkSync(join(root, '.ssh/key'), join(own, 'key'));
  put('plain.txt');
  symlinkSync(join(own, 'plain.txt'), join(own, '.env'));
  const closed = ['gone', 'key', '.env'];
  for (const [path, what] of [
    ['link', /leads out of the folder/],
    ['../elsewhere', /leads out of the folder/],
    ['.ssh', /a place like this/],
    ...[...closed, 'key/x', '.env/x'].map((path) => [path, /a place like this/] as const),
    ['work', /belongs to another space/],
    ['nobody/nothing.txt', /there is nothing at/],
  ] as const)
    assert.throws(() => x.propose(watches('bad', at(path))), what, path);
  for (const name of [...closed, 'plain.txt']) rmSync(join(own, name));
  assert.throws(
    () => x.propose(watches('bad', { kind: 'file', path: { folderId: 'fol_2', relPath: '' } })),
    /not open in this space/,
  );

  await x.make(watches('post', at()));
  away(true);
  await x.pass(60 * MINUTE, MINUTE);
  assert.deepEqual(
    [x.notices('automation_failed'), x.stored('post').holds],
    [[], []],
    'its disk was taken out',
  );
  put('meanwhile.txt');
  away(false);
  await x.pass(6 * MINUTE, 1000);
  assert.equal(events('post').length, 1);

  close();
  put('later.txt');
  await quiet();
  await x.pass(30 * MINUTE, MINUTE);
  assert.equal(events('post').length, 1, 'it was taken back');
  assert.equal(x.notices('automation_failed').length, 1);
  x.b.tx((tx) => x.versions.remove(tx, id('post'), { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  listeners.get(own)?.();
  assert.deepEqual([...listeners.keys()], [], 'nobody listens for one that is gone');
});

test('file.own: what its own run wrote there starts it no more, and what the owner made of it does', async (t) => {
  const { x, own, put, quiet, events } = await lab(t);
  await x.make(watches('sort', at(), { prompt: 'Sort them.' }));
  const kept = (run: string, name: string, text: string): void =>
    x.b.tx((tx) => {
      put(name, text);
      tx.prepare(
        `INSERT INTO kept_files (run_id, folder_id, path, new_digest, not_after, state, created_at)
         VALUES (?, 'fol_1', ?, ?, 1, 'written', ?)`,
      ).run([run, join(own, name), sha256(Buffer.from(text)), x.b.clock.now()]);
    });
  x.b.worker.usual = async (ctx) => {
    kept(ctx.run.id, 'list.txt', 'a list');
    return tells('Sorted.')(ctx);
  };
  put('one.txt');
  await quiet();
  await quiet();
  assert.deepEqual(
    x.all('sort').map((o) => [o.state, o.reason]),
    [
      ['done', undefined],
      ['skipped', 'chain'],
    ],
  );
  assert.deepEqual(events('sort'), []);
  // The owner writes in the same file.
  put('list.txt', 'a list, and more');
  await quiet();
  await rest();
  assert.equal(x.states('sort').filter((s) => s === 'done').length, 2);
});

test('event_source.file: a value in a file of the owner is compared as one on a page is', async (t) => {
  const { x, put, events } = await lab(t);
  const source = {
    type: 'file',
    path: { folderId: 'fol_1', relPath: 'sales.json' },
    everyMinutes: 5,
  } as const;
  put('sales.json', '{"total": 90}');
  const extract = { type: 'json_pointer', pointer: '/total' } as const;
  const filter = [{ field: 'value', op: 'above' as const, value: 100 }];
  const trigger: Trigger = { kind: 'event_source', source, extract, state: 'crossed', filter, cooldown: 0 };
  await x.make(watches('sales', trigger));
  put('sales.json', '{"total": 12');
  await x.pass(5 * MINUTE);
  put('sales.json', '{"total": 120}');
  await x.pass(15 * MINUTE, MINUTE);
  assert.deepEqual(events('sales'), [
    { file: 'sales.json', title: 'sales.json', state: 'crossed', items: [120], count: 1 },
  ]);
  assert.equal(x.all('sales')[0]?.labels?.private, true);
  const css = { type: 'css', selector: 'p' } as const;
  assert.throws(() => x.propose(watches('css', { ...trigger, extract: css })), /read as text or as JSON/);
});

test('file.places: why the sheet of a tracker has a source of its own', async (t) => {
  const { x, put, quiet, events, close } = await lab(t);
  await x.make(watches('one', at('export.csv')));
  assert.match(
    x.b.text('bots/primary/automations/one/automation.json') ?? '',
    /export\.csv/,
    'its file names it',
  );

  const it = id('one');
  x.b.tx((tx) => x.b.port('holds').add(tx, it, 'restore'));
  put('export.csv');
  await quiet();
  x.b.tx((tx) => x.b.port('holds').end(tx, it, 'restore'));
  await quiet();
  assert.deepEqual(events('one'), [], 'after a restore it begins with what comes now');

  close();
  await x.pass(HOUR, MINUTE);
  assert.match(
    x.notices().join(' '),
    /cannot look at what starts it/,
    'a closed folder is a look that fails',
  );
});

test('file.host: watch without daemon disk access, wait during an outage and resume without a new signature', async (t) => {
  const folder: Folder = {
    id: 'fld_H123456789ABCDEFGHJKMNPQRS',
    hostChoice: 'fld_0123456789ABCDEFGHJKMNPQRS',
    path: join(tempRoot(t), 'only-on-host'),
    access: 'read',
    space: 'personal',
    label: 'Taxes',
  };
  let online = true;
  let current = true;
  let added = false;
  const helper = hostOfFiles({
    'files.stat': () => ({ kind: 'folder', modifiedAt: 1, size: 0 }),
    'files.list': ({ offset = 0, limit = 1000 }) => {
      const count = added ? 5001 : 5000;
      const entries = Array.from({ length: Math.min(limit, count - offset) }, (_, i) => ({
        path: String(offset + i) + '.pdf',
        size: added && offset + i === 4999 ? 3 : 2,
        kind: 'file',
        modifiedAt: 1,
      }));
      return { entries, truncated: offset + entries.length < count };
    },
  });
  const x = await triggersLab(
    t,
    {},
    {
      wire(h) {
        h.provide('folders', {
          list: () => (current ? [folder] : []),
          isAway: () => !current,
          layers: () => layered([{ folder, counts: current }], folder.space),
          refresh: () => {
            current = online;
            return Promise.resolve();
          },
        } as never);
        h.provide('fileParts', { host: () => helper } as never);
      },
    },
  );
  await x.make(watches('taxes', { kind: 'file', path: { folderId: folder.id, relPath: '' } }));
  await x.pass(6 * MINUTE, MINUTE);
  online = false;
  await x.pass(65 * MINUTE, MINUTE);
  assert.deepEqual(x.stored('taxes').holds, []);
  assert.equal(x.notices('automation_source').length, 1);
  added = true;
  online = true;
  await x.pass(16 * MINUTE, 1000);
  assert.deepEqual(x.stored('taxes').holds, []);
  assert.equal(x.notices('automation_source').filter((n) => n.includes('5,000')).length, 1);
  assert.equal(x.scripts.seen.filter((j) => j.input.automation === 'taxes').length, 1);
});
