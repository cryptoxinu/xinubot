import assert from 'node:assert/strict';
import disk, {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { OwnCopy } from '../../src/tools/files/own-copy.ts';
import { words } from '../support/core-tools.ts';
import { type Full, alone, full, isAsked, rules, text, textIn } from '../support/full-files.ts';
import type { AtWork } from '../support/engine-start.ts';
import { isFree } from '../support/papers.ts';

/** What the audit of the join found: where Undo or the cleaning of a workspace could have lost a file of the owner. */
const kept = (x: Full) => x.p.port('fileParts').kept;
const names = (x: Full, folder = ''): string[] => readdirSync(x.path(folder)).sort();
/** Puts a file into the Trash by a bot and gives the number of its row. */
async function trashed(x: Full, name: string): Promise<number> {
  isFree(await alone(x, (w) => x.trashAll(w, name)));
  return Number(x.rows().at(-1)?.['id']);
}

test('access.undo_beside: nothing of the owner that lies beside the old place is touched', async (t) => {
  const x = await full(t);
  x.put('papers/report', 'the report');
  x.put('papers/photos/a.png', 'a picture');
  const [file, folder] = [await trashed(x, 'report'), await trashed(x, 'photos')];
  x.put(`papers/.report.${file}.back`, 'of the owner');
  x.put(`papers/.photos.${folder}.back/deep/own.txt`, 'of the owner, too');
  const all = ['photos', 'report', `.photos.${folder}.back`, `.report.${file}.back`].sort();

  await t.test('also when the first try fails, which leaves nothing of its own', async (t) => {
    watchFaults((point) => {
      if (point === 'kept_beside') throw new Error('no disk');
    });
    t.after(() => {
      watchFaults(null);
    });
    for (const { id } of x.notices('files_changed')) await x.undo({ card: id });
    assert.deepEqual(names(x), all.slice(0, 2));
    assert.deepEqual(new Set(x.rows().map((r) => r['temporary'])), new Set([null]));
  });
  await kept(x).resume();
  assert.deepEqual(names(x), all);
  assert.deepEqual([text(x.path('report')), text(x.path('photos/a.png'))], ['the report', 'a picture']);
  assert.equal(text(x.path(`.report.${file}.back`)), 'of the owner');
  assert.equal(text(x.path(`.photos.${folder}.back/deep/own.txt`)), 'of the owner, too');
});

test('access.undo_beside: what a kill left goes by what stands in the row, and nothing else does', async (t) => {
  const x = await full(t);
  const note = (id: number, temporary: string): void =>
    x.p.tx((tx) => {
      tx.prepare('UPDATE kept_files SET temporary = ? WHERE id = ?').run([temporary, id]);
    });
  const folder = x.path('.a.txt.0.back');
  let last = '';
  const begun = (): OwnCopy => OwnCopy.make({ folder, notes: (said) => void (last = said) });
  x.put('papers/a.txt', 'a');
  let id = await trashed(x, 'a.txt');
  const whole = begun();
  writeFileSync(whole.path, 'a');
  whole.noteCopy();
  note(id, last);
  await x.undo();
  assert.deepEqual([names(x), text(x.path('a.txt'))], [['a.txt'], 'a']);

  // The kill came before the copy was noted, so what lies in our folder can be anybody's.
  id = await trashed(x, 'a.txt');
  writeFileSync(begun().path, 'of the owner');
  note(id, last);
  await x.undo();
  assert.deepEqual([names(x), text(x.path('a.txt'))], [['.a.txt.0.back', 'a.txt'], 'a']);
  assert.equal(text(x.path('.a.txt.0.back/copy')), 'of the owner');
  rmSync(folder, { recursive: true });

  // A folder of the owner that has this name by now is another one, whatever is in it.
  id = await trashed(x, 'a.txt');
  begun();
  renameSync(folder, `${x.trash} ours`);
  x.put('papers/.a.txt.0.back/copy', 'of the owner');
  note(id, last);
  await x.undo();
  assert.deepEqual([names(x), text(x.path('a.txt'))], [['.a.txt.0.back', 'a.txt'], 'a']);
  assert.equal(text(x.path('.a.txt.0.back/copy')), 'of the owner');
  rmSync(folder, { recursive: true });

  // It had both names when the kill came.
  id = await trashed(x, 'a.txt');
  x.put('papers/a.txt', 'a');
  const both = begun();
  linkSync(x.path('a.txt'), both.path);
  both.noteCopy();
  note(id, last);
  await x.undo();
  assert.deepEqual([names(x), text(x.path('a.txt'))], [['a.txt'], 'a']);
  assert.deepEqual([x.rows().at(-1)?.['state'], x.rows().at(-1)?.['temporary']], ['undone', null]);
});

/** A disk that gives a file no second name, as exFAT. `meanwhile` happens right before it says so. */
function withoutLinks(t: TestContext, meanwhile: () => void = () => undefined): void {
  const m = t.mock.method(disk, 'linkSync', () => {
    meanwhile();
    throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
  });
  syncBuiltinESMExports();
  t.after(() => {
    m.mock.restore();
    syncBuiltinESMExports();
  });
}
test('access.undo_no_links: a file goes back on a disk that gives none a second name', async (t) => {
  const inTheTrash = async (t: TestContext): Promise<Full> => {
    const x = await full(t);
    x.put('papers/a.txt', 'a');
    x.put('papers/b.txt', 'b');
    await trashed(x, 'a.txt');
    return x;
  };
  await t.test('and a save that comes at that moment stays', async (t) => {
    const x = await inTheTrash(t);
    withoutLinks(t, () => x.put('papers/a.txt', 'saved by the owner'));
    await x.undo();
    assert.equal(text(x.path('a.txt')), 'saved by the owner');
  });
  await t.test('from the Trash, and from another name', async (t) => {
    const x = await inTheTrash(t);
    withoutLinks(t);
    await x.undo();
    assert.deepEqual([names(x), text(x.path('a.txt'))], [['a.txt', 'b.txt'], 'a']);
    isFree(await alone(x, (w) => x.move(w, 'b.txt', 'c.txt')));
    assert.deepEqual([names(x), text(x.path('c.txt'))], [['a.txt', 'c.txt'], 'b']);
  });
});

/** The bytes of all that lies in the Trash. */
const inTrash = (x: Full): string[] =>
  readdirSync(x.trash)
    .map((name) => text(join(x.trash, name)))
    .sort();

test('access.rescue: two files of one name both get into the Trash, also after a try that failed', async (t) => {
  const x = await full(t);
  x.put('papers/one/note.txt', 'the first');
  x.put('papers/two/note.txt', 'the second');
  const w = await x.p.atWork({ mode: 'ask' });
  for (const [from, to] of [
    ['one/note.txt', 'note.txt'],
    ['two/note.txt', 'rescued-0/note.txt'],
  ] as const)
    isFree(await x.call(w, 'files_write', { op: 'move', from: x.path(from), to }));
  await w.end();
  for (const folder of ['one', 'two']) rmSync(x.path(folder), { recursive: true });

  const aside = `${x.trash} away`;
  renameSync(x.trash, aside);
  await assert.rejects(x.p.port('workspace').remove(w.run.id));
  assert.equal(existsSync(x.ws(w)), true, 'what could not be saved stays');
  renameSync(aside, x.trash);
  await x.p.port('workspace').remove(w.run.id);
  assert.equal(existsSync(x.ws(w)), false);
  assert.deepEqual(inTrash(x), ['the first', 'the second']);
});

test('access.rescue: a file is known to be safe by its bytes and not by its old name', async (t) => {
  const x = await full(t);
  const taken = async (name: string) => {
    const w = await x.p.atWork({ mode: 'ask' });
    isFree(await x.call(w, 'files_write', { op: 'move', from: x.path(name), to: name }));
    await w.end();
    return w;
  };
  x.put('papers/a.txt', 'the old one');
  const old = await taken('a.txt');
  await trashed(x, 'a.txt');
  x.put('papers/a.txt', 'the new one');
  const now = await taken('a.txt');
  rmSync(x.path('a.txt'));

  await x.p.port('workspace').remove(old.run.id);
  assert.deepEqual(inTrash(x), ['the old one'], 'it is there already, so there is no second copy');
  await x.p.port('workspace').remove(now.run.id);
  assert.deepEqual(inTrash(x), ['the new one', 'the old one']);
});

test('access.rescue: nor by a folder of that name that went to the Trash before it was made again', async (t) => {
  const x = await full(t);
  x.put('papers/trip/plan.txt', 'the old plan');
  await trashed(x, 'trip');
  x.put('papers/trip/plan.txt', 'the new plan');
  x.put('papers/trip/new.txt', 'was never in the old one');
  const w = await x.p.atWork({ mode: 'ask' });
  for (const name of ['plan.txt', 'new.txt'])
    isFree(await x.call(w, 'files_write', { op: 'move', from: x.path(`trip/${name}`), to: name }));
  await w.end();
  rmSync(x.path('trip'), { recursive: true });
  await x.p.port('workspace').remove(w.run.id);
  assert.deepEqual(readdirSync(x.trash).length, 3, 'the old folder, and each of the two');
  const files = readdirSync(x.trash, { withFileTypes: true }).filter((at) => at.isFile());
  assert.deepEqual(files.map((at) => text(join(x.trash, at.name))).sort(), [
    'the new plan',
    'was never in the old one',
  ]);
});

test('access.rescue_newer: a newer save of the owner is theirs, and a folder or a link is no file (R-588)', async (t) => {
  const x = await full(t);
  for (const name of ['folder.txt', 'link.txt', 'saved.txt']) x.put(`papers/${name}`, `of ${name}`);
  const w = await x.p.atWork({ mode: 'ask' });
  for (const name of ['folder.txt', 'link.txt', 'saved.txt'])
    isFree(await x.call(w, 'files_write', { op: 'move', from: x.path(name), to: name }));
  await w.end();
  x.put('papers/saved.txt', 'saved anew');
  for (const name of ['folder.txt', 'link.txt']) rmSync(x.path(name));
  mkdirSync(x.path('folder.txt'));
  symlinkSync('saved.txt', x.path('link.txt'));
  await x.p.port('workspace').remove(w.run.id);
  assert.equal(existsSync(x.ws(w)), false);
  assert.deepEqual(inTrash(x), ['of folder.txt', 'of link.txt']);
  assert.doesNotMatch(textIn(x.notices('files_rescued')[0]), /saved\.txt/);
  assert.equal(text(x.path('saved.txt')), 'saved anew');
});

test('access.copy_beside: a copy that fails takes nothing with it that it has not made', async (t) => {
  const x = await full(t);
  const mac = x.p.device('The Mac');
  x.put('loose/a.txt', 'of the owner');
  await x.addFolder(join(x.owner, 'loose'), 'read', { by: mac, label: 'Loose' });
  x.put('papers/a.txt', 'of the owner');
  x.put('papers/pack/a.txt', 'of the owner');
  const { workspaces } = x.p.port('fileParts');
  const w = await x.p.atWork({ mode: 'ask' });
  const take = workspaces.take.bind(workspaces);
  for (const [name, from, to, closes] of [
    ['a file', x.path('a.txt'), 'one.txt', false],
    ['a folder', x.path('pack'), 'two', false],
    ['from a folder that is closed meanwhile', join(x.owner, 'loose/a.txt'), 'three.txt', true],
  ] as const)
    await t.test(name, async (t) => {
      // Another call of the run writes there while this one is still at it.
      t.mock.method(workspaces, 'take', (...given: Parameters<typeof take>) => {
        take(...given);
        mkdirSync(join(x.ws(w, to), '..'), { recursive: true });
        writeFileSync(x.ws(w, to), 'of the bot');
        if (closes) x.p.port('devices').dropApproval(mac.deviceId, mac.keyId, x.p.phone.deviceId);
      });
      const c = await x.call(w, 'files_write', { op: 'move', from, to });
      assert.equal(c.isError, true, words(c));
      assert.equal(existsSync(x.ws(w, to)), true, 'what the other call wrote is there');
      assert.equal(text(x.ws(w, to)), 'of the bot');
      assert.deepEqual(
        readdirSync(x.ws(w)).filter((there) => there.startsWith('.')),
        [],
        'nothing of the copy is left',
      );
    });
  await w.end();
});

test('access.opened_inside: a folder that the owner opened by itself stays where it is, whatever lies around it', async (t) => {
  const x = await full(t);
  x.put('papers/project/archive/note.txt', 'only to read');
  x.put('papers/project/plan.txt', 'a plan');
  await x.addFolder(x.path('project/archive'), 'read', { label: 'Archive' });
  for (const c of [
    await alone(x, (w) => x.move(w, 'project', 'old')),
    await alone(x, (w) => x.trashAll(w, 'project')),
  ]) {
    assert.equal(c.isError, true, words(c));
    assert.match(words(c), /has opened by itself/);
  }
  assert.deepEqual([names(x), readdirSync(x.trash)], [['project'], []]);
  assert.equal(text(x.path('project/archive/note.txt')), 'only to read');
  // What lies beside it goes, and a copy takes nothing away.
  isFree(await alone(x, (w) => x.move(w, 'project/plan.txt', 'plan.txt')));
  const copy = await x.p.atWork({ mode: 'ask' });
  isFree(await x.call(copy, 'files_write', { op: 'move', from: x.path('project'), to: 'project' }));
  assert.equal(text(x.ws(copy, 'project/archive/note.txt')), 'only to read');
});

test('access.each_time: no word given before answers for what runs by itself, with full access or without', async (t) => {
  for (const [scope, isOn, mode] of [
    ['standing', true, 'ask'],
    ['task', true, 'ask'],
    ['standing', false, 'ask'],
    ['task', false, 'ask'],
    ['standing', false, 'run_everything'],
  ] as const)
    await t.test(`${scope}, ${isOn ? 'full access' : mode}`, async (t) => {
      const x = await full(t, isOn);
      mkdirSync(x.path('.git/hooks'), { recursive: true });
      const subject = { kind: 'folder', folderId: x.folderId } as const;
      for (const [operation, free, act] of [
        [
          'write',
          (w: AtWork) => x.write(w, 'run.sh', 'echo 1'),
          (w: AtWork) => x.write(w, '.git/hooks/pre-commit', 'echo 1'),
        ],
        [
          'move',
          (w: AtWork) => x.move(w, 'run.sh', 'go.sh'),
          (w: AtWork) => x.move(w, 'go.sh', 'go.command'),
        ],
      ] as const) {
        const w = await x.p.atWork({ mode });
        x.p.grant({
          ...{ tool: 'files_write', operation, subject, scope },
          ...(scope === 'task' ? { runId: w.run.id } : {}),
        });
        isFree(await free(w));
        const c = await act(w);
        await w.end();
        isAsked(c);
        assert.deepEqual(rules(x, c), ['full_access.asks.starts']);
        assert.deepEqual(x.p.card(x.actionOf(c).id).body.choices, ['once', 'never', 'deny']);
      }
      assert.equal(existsSync(x.path('.git/hooks/pre-commit')), false);
      assert.deepEqual(names(x), ['.git', 'go.sh']);
    });
});

test('access.undo_apart: two presses in one moment are told of apart, each in its own conversation', async (t) => {
  const x = await full(t);
  for (const name of ['a', 'b']) {
    x.put(`papers/${name}.txt`, name);
    await trashed(x, `${name}.txt`);
  }
  const cards = x.notices('files_changed');
  assert.equal(cards.length, 2, 'one for each conversation');
  for (const { id } of cards) await x.undo({ card: id });
  assert.deepEqual(names(x), ['a.txt', 'b.txt']);
  const threads = x.p.read((r) =>
    r
      .prepare(
        "SELECT thread_id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'files_put_back'",
      )
      .all(),
  );
  assert.equal(new Set(threads.map((r) => r['thread_id'])).size, 2);
  const told = x.notices('files_put_back').map(textIn).sort();
  assert.equal(told.length, 2);
  for (const [n, name] of ['a', 'b'].entries()) {
    assert.match(told[n] ?? '', new RegExp(`Papers/${name}\\.txt`));
    assert.doesNotMatch(told[n] ?? '', new RegExp(`Papers/${name === 'a' ? 'b' : 'a'}\\.txt`));
  }
});

test('access.undo_again_there: a folder that is made again at once does not end Undo of the Trash', async (t) => {
  const x = await full(t);
  t.after(() => watchFaults(null));
  x.put('papers/site/index.txt', 'old');
  watchFaults((point) => {
    if (point === 'kept_after_place') x.put('papers/site/index.txt', 'new');
  });
  await trashed(x, 'site');
  watchFaults(null);
  assert.equal(x.rows().at(-1)?.['state'], 'written');
  await x.undo();
  assert.deepEqual(names(x), ['site', 'site (new)']);
  assert.deepEqual([text(x.path('site/index.txt')), text(x.path('site (new)/index.txt'))], ['old', 'new']);

  await t.test(
    'and one that could not go there has no Undo, though another one stands there now',
    async () => {
      const before = x.rows().length;
      x.beforeTrash = () => {
        renameSync(x.path('site'), x.path('elsewhere'));
        x.put('papers/site/index.txt', 'changed');
        return Promise.reject(new Error('no'));
      };
      const c = await alone(x, (w) => x.trashAll(w, 'site'));
      assert.equal(c.isError, true, words(c));
      assert.equal(x.rows().length, before);
    },
  );
});

test('access.undo_whole: a copy that is not whole any more is not said to be what was there', async (t) => {
  const x = await full(t);
  for (const name of ['a.txt', 'b.txt']) x.put(`papers/site/${name}`, name);
  const id = await trashed(x, 'site');
  const root = join(x.p.f.dir.root, 'kept');
  const copy = readdirSync(root).find((name) => name.startsWith(`${id}-`)) ?? assert.fail('no copy');
  rmSync(join(root, copy, 'site/b.txt'));
  x.put('papers/site/new.txt', 'a new one');
  await x.undo();
  const said = textIn(x.notices('files_put_back').at(-1));
  assert.match(said, /Not back yet: Papers\/site\. The version before could not be read\./);
  assert.doesNotMatch(said, /As before/);
  // Nothing made room for half of it.
  assert.deepEqual([names(x), names(x, 'site')], [['site'], ['new.txt']]);

  x.put('b.txt', 'b.txt');
  renameSync(join(x.owner, 'b.txt'), join(root, copy, 'site/b.txt'));
  await kept(x).resume();
  assert.deepEqual(
    [names(x), names(x, 'site')],
    [
      ['site', 'site (new)'],
      ['a.txt', 'b.txt'],
    ],
  );
});
