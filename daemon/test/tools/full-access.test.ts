import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import type { Manifest } from '../../src/access/manifest.ts';
import { MAX_KEPT_BYTES } from '../../src/tools/files/kept.ts';
import type { Quarantined } from '../../src/tools/files/outside.ts';
import type { Called } from '../../src/tools/types.ts';
import { OwnStores } from '../fakes/own-stores.ts';
import { words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { manifests, onRow, turnOn, wireAccess } from '../support/full-access.ts';
import { type Papers, isFree, papers } from '../support/papers.ts';
import { ruleIds } from '../support/policy-table.ts';

const DAY = 24 * 60 * 60_000;
/** The manifest of this build, with the mailbox of a later lane. */
const WITH_MAIL: Manifest = {
  ...PRESENT,
  on: [...PRESENT.on, onRow('mail.trash', 'own', 'files.trash')],
};
const lists = manifests(WITH_MAIL);

interface Full extends Papers {
  s: OwnStores;
  move: (w: AtWork, from: string, to: string) => Promise<Called>;
  trashAll: (w: AtWork, ...names: string[]) => Promise<Called>;
}
async function full(
  t: TestContext,
  isOn = true,
  quarantined: Quarantined = () => Promise.resolve(false),
): Promise<Full> {
  let account = '';
  const s = new OwnStores(() => account);
  const x = await papers(t, {
    quarantined,
    wire(h) {
      wireAccess(h, lists);
      s.wire(h);
    },
  });
  account = x.p.mail;
  if (isOn) turnOn(x.p, [], WITH_MAIL);
  return Object.assign(x, {
    s,
    move: (w: AtWork, from: string, to: string) =>
      x.call(w, 'files_write', { op: 'move', from: x.path(from), to: x.path(to) }),
    trashAll: (w: AtWork, ...names: string[]) =>
      x.call(w, 'files_write', { op: 'trash', paths: names.map(x.path) }),
  });
}
/** One act in a run of its own. A few runs are at work at a time, so each ends. */
async function alone(x: Full, act: (w: AtWork) => Promise<Called>): Promise<Called> {
  const w = await x.p.atWork({ mode: 'ask' });
  const c = await act(w);
  await w.end();
  return c;
}
const textIn = (card: { body: JsonObject } | undefined): string => JSON.stringify(card?.body['text']);
const text = (path: string): string => readFileSync(path, 'utf8');
const rules = (x: Papers, c: Called): string[] => ruleIds(x.actionOf(c).decision);
const isAsked = (c: Called): void => assert.equal(c.wait?.needs, 'approval', words(c));

test('access.own: files in a folder of the owner are changed, moved and put into the Trash unasked', async (t) => {
  const x = await full(t);
  const w = await x.p.atWork({ mode: 'ask', attended: 0 });
  x.put('papers/tool.py', 'print(1)');
  // A program is no plain document, so it is not on the free list.
  const c = await x.write(w, 'tool.py', 'print(2)');
  isFree(c);
  assert.deepEqual(rules(x, c), ['full_access.own']);
  isFree(await x.move(w, 'tool.py', 'other.py'));
  assert.equal(text(x.path('other.py')), 'print(2)');
  isFree(await x.trashAll(w, 'other.py'));
  assert.equal(existsSync(x.path('other.py')), false);
  assert.equal(readdirSync(x.trash).length, 1);
  // From its own workspace into the folder, too.
  isFree(await x.call(w, 'files_write', { op: 'write', path: 'made.py', content: 'x' }));
  isFree(await x.call(w, 'files_write', { op: 'move', from: 'made.py', to: x.path('made.py') }));
  assert.equal(x.p.cards('approval').length, 0);
});

test('access.own: without it all of these ask as before', async (t) => {
  const x = await full(t, false);
  x.put('papers/a.py', 'a');
  for (const act of [
    (w: AtWork) => x.write(w, 'a.py', 'b'),
    (w: AtWork) => x.move(w, 'a.py', 'b.py'),
    (w: AtWork) => x.trashAll(w, 'a.py'),
  ]) {
    const c = await alone(x, act);
    isAsked(c);
    assert.deepEqual(rules(x, c), ['mode.ask']);
  }
});

/** What a bot does before it tidies a folder: it looks. */
const LOOKS = {
  list: (x: Full, w: AtWork) => x.call(w, 'files', { op: 'list', path: x.path('') }),
  read: (x: Full, w: AtWork) => x.call(w, 'files', { op: 'read', path: x.path('plan.txt') }),
  search: (x: Full, w: AtWork) => x.call(w, 'files', { op: 'search', path: x.path(''), query: 'print' }),
};
/** A script, a move and the Trash, each in a run of its own that has done `before`. */
async function acts(x: Full, before: (w: AtWork) => unknown): Promise<Record<string, Called>> {
  const done: Record<string, Called> = {};
  const all: Record<string, (w: AtWork) => Promise<Called>> = {
    document: (w) => x.write(w, 'plan.txt', 'new'),
    office: (w) => x.write(w, 'letter.docx', 'new'),
    script: (w) => x.write(w, 'tool.py', 'print(2)'),
    move: (w) => x.move(w, 'tool.py', 'other.py'),
    trash: (w) => x.trashAll(w, 'other.py'),
  };
  x.put('papers/plan.txt', 'old');
  x.put('papers/letter.docx', 'old');
  x.put('papers/tool.py', 'print(1)');
  for (const [name, act] of Object.entries(all)) {
    const w = await x.p.atWork({ mode: 'ask' });
    await before(w);
    done[name] = await act(w);
    await w.end();
    if (done[name].wait === undefined) continue;
    // The next one needs what this would have made.
    if (name === 'move') renameSync(x.path('tool.py'), x.path('other.py'));
  }
  return done;
}
const asked = (all: Record<string, Called>): string[] =>
  Object.entries(all).flatMap(([name, c]) => (c.wait?.needs === 'approval' ? [name] : []));

test('access.looked: what a bot has seen in the opened folders does not make it ask (R-535)', async (t) => {
  for (const [name, look] of Object.entries(LOOKS))
    await t.test(name, async (t) => {
      const x = await full(t);
      const all = await acts(x, async (w) => isFree(await look(x, w)));
      assert.deepEqual(asked(all), []);
      assert.equal(x.p.cards('approval').length, 0);
    });
  await t.test('for anything that leaves it still counts as text from outside', async (t) => {
    const x = await full(t);
    x.put('papers/plan.txt', 'print');
    const w = await x.p.atWork({ mode: 'ask' });
    for (const look of Object.values(LOOKS)) isFree(await look(x, w));
    const { labels } = x.labels.read(w.run.threadId);
    assert.deepEqual([labels.untrusted, labels.private, labels.ownFiles], [true, true, true]);
  });
});

test('access.outside: after text from outside a script asks; documents, moves and the Trash do not', async (t) => {
  const x = await full(t);
  const all = await acts(x, (w) => x.taint(w));
  assert.deepEqual(asked(all), ['script']);
  assert.ok(rules(x, all['script'] ?? assert.fail()).includes('tight.untrusted'));
  await t.test('also when the bot has looked at its own folder first or after', async () => {
    for (const first of [true, false]) {
      const w = await x.p.atWork({ mode: 'ask' });
      if (first) isFree(await LOOKS.list(x, w));
      x.taint(w);
      if (!first) isFree(await LOOKS.list(x, w));
      x.put('papers/tool.py', 'print(1)');
      isAsked(await x.write(w, 'tool.py', 'print(2)'));
      await w.end();
    }
  });
});

test('access.brought: a file that came from outside is text from outside wherever it lies', async (t) => {
  const marked = new Set<string>();
  const asksAfter = async (x: Full, name: string): Promise<boolean> => {
    const w = await x.p.atWork({ mode: 'ask' });
    isFree(await x.call(w, 'files', { op: 'read', path: x.path(name) }));
    const c = await x.write(w, `made-${name.replaceAll('/', '-')}.sh`, 'echo 1');
    await w.end();
    return c.wait?.needs === 'approval';
  };
  await t.test('what macOS marked', async (t) => {
    const x = await full(t, true, (paths) => Promise.resolve(paths.some((p) => marked.has(p))));
    x.put('papers/mine.txt', 'mine');
    marked.add(x.put('papers/saved.txt', 'theirs'));
    assert.deepEqual([await asksAfter(x, 'mine.txt'), await asksAfter(x, 'saved.txt')], [false, true]);
  });
  await t.test('what a bot saved there after it had read a page, also under another name', async (t) => {
    const x = await full(t);
    const w = await x.p.atWork({ mode: 'ask' });
    x.taint(w);
    isFree(await x.write(w, 'page.txt', 'their words'));
    isFree(await alone(x, (w) => x.move(w, 'page.txt', 'notes.txt')));
    assert.equal(await asksAfter(x, 'notes.txt'), true);
    // The owner gave it a name that nobody told Xinu Bot of.
    renameSync(x.path('notes.txt'), x.path('renamed.txt'));
    assert.equal(await asksAfter(x, 'renamed.txt'), true);
  });
  await t.test('what came as an attachment and was put there out of the workspace', async (t) => {
    const x = await full(t);
    const w = await x.p.atWork({ mode: 'ask' });
    await x.placed(w, 'letter.txt', 'their words');
    isFree(await x.call(w, 'files_write', { op: 'move', from: 'letter.txt', to: x.path('letter.txt') }));
    assert.equal(await asksAfter(x, 'letter.txt'), true);
  });
  await t.test('somebody who could not find out', async (t) => {
    const x = await full(t, true, () => Promise.resolve(true));
    x.put('papers/mine.txt', 'mine');
    assert.equal(await asksAfter(x, 'mine.txt'), true);
  });
});

test('access.starts: what starts by itself asks, whatever was read; what somebody runs does not', async (t) => {
  const x = await full(t);
  mkdirSync(x.path('.git/hooks'), { recursive: true });
  for (const name of ['.git/hooks/pre-commit', 'go.command', '.vscode/tasks.json', '.envrc']) {
    const c = await alone(x, (w) => x.write(w, name, 'echo 1'));
    isAsked(c);
    assert.deepEqual(rules(x, c), ['full_access.asks.starts'], name);
    assert.match(String(x.p.card(x.actionOf(c).id).body.rule), /could start this file by itself/);
  }
  for (const name of ['Makefile', 'package.json', 'run.sh'])
    isFree(await alone(x, (w) => x.write(w, name, '{}')));
  const c = await alone(x, (w) => x.move(w, 'run.sh', 'run.command'));
  isAsked(c);
  assert.deepEqual(rules(x, c), ['full_access.asks.starts']);
});

test('access.undo: a move, the Trash and every kind of file go back with one press', async (t) => {
  const x = await full(t);
  x.put('papers/data.json', '{"a":1}');
  x.put('papers/deep/photo.png', 'a picture');
  x.put('papers/old.zip', 'an archive');
  const w = await x.p.atWork({ mode: 'ask' });
  isFree(await x.write(w, 'data.json', '{}'));
  isFree(await x.move(w, 'deep/photo.png', 'pictures/photo.png'));
  isFree(await x.trashAll(w, 'old.zip', 'pictures'));
  assert.deepEqual(readdirSync(x.path('')).sort(), ['data.json', 'deep']);
  const [notice] = x.notices('files_changed');
  const said = textIn(notice);
  for (const part of [
    /Changed Papers\/data\.json/,
    /Moved Papers\/deep\/photo\.png to Papers\/pictures\/photo\.png/,
    /Moved to the Trash: Papers\/old\.zip/,
  ])
    assert.match(said, part);
  assert.deepEqual(notice?.body['actions'], ['undo', 'ack']);
  await x.undo();
  assert.deepEqual(
    [text(x.path('data.json')), text(x.path('deep/photo.png')), text(x.path('old.zip'))],
    ['{"a":1}', 'a picture', 'an archive'],
  );
  assert.equal(existsSync(x.path('pictures/photo.png')), false);
  assert.match(
    textIn(x.notices('files_put_back')[0]),
    /As before: .*Still in the Trash as well: Papers\/old\.zip, Papers\/pictures\."$/,
  );
  assert.deepEqual(new Set(x.rows().map((r) => r['state'])), new Set(['undone']));
  assert.deepEqual(readdirSync(join(x.p.f.dir.root, 'kept')), [], 'no copy is left');
});

test('access.undo: a folder that the move had made goes with it when it is empty, and no other', async (t) => {
  const x = await full(t);
  x.put('papers/a.txt', 'a');
  const there = (): string[] => readdirSync(x.path('')).sort();
  /** Moves the file, lets the owner do something, and takes the move back. */
  const back = async (to: string, meanwhile: () => void = () => undefined): Promise<void> => {
    isFree(await alone(x, (w) => x.move(w, 'a.txt', to)));
    meanwhile();
    await x.undo();
    assert.equal(text(x.path('a.txt')), 'a', to);
  };
  await back('new/deep/a.txt');
  assert.deepEqual(there(), ['a.txt']);

  await back('new/deep/a.txt', () => x.put('papers/new/own.txt', 'of the owner'));
  assert.deepEqual([there(), readdirSync(x.path('new'))], [['a.txt', 'new'], ['own.txt']]);

  mkdirSync(x.path('empty'));
  await back('empty/a.txt');
  // The same name, and not the folder that the move had made.
  await back('again/a.txt', () => {
    renameSync(x.path('again/a.txt'), x.path('aside.txt'));
    renameSync(x.path('again'), x.path('theirs'));
    mkdirSync(x.path('again'));
    renameSync(x.path('aside.txt'), x.path('again/a.txt'));
  });
  assert.deepEqual(there(), ['a.txt', 'again', 'empty', 'new', 'theirs']);

  await t.test('also when it came out of a workspace', async () => {
    const w = await x.p.atWork({ mode: 'ask' });
    isFree(await x.call(w, 'files_write', { op: 'write', path: 'made.txt', content: 'made' }));
    isFree(await x.call(w, 'files_write', { op: 'move', from: 'made.txt', to: x.path('out/made.txt') }));
    await x.undo();
    assert.equal(existsSync(x.path('out')), false);
  });
  await t.test('a move that was not done leaves none either', async () => {
    x.put('papers/locked/deep/b.txt', 'b');
    chmodSync(x.path('locked'), 0o500);
    const c = await alone(x, (w) => x.move(w, 'locked/deep', 'never/deep'));
    chmodSync(x.path('locked'), 0o700);
    assert.equal(c.isError, true, words(c));
    assert.deepEqual([existsSync(x.path('never')), text(x.path('locked/deep/b.txt'))], [false, 'b']);
  });
});

test('access.undo: nothing of the owner is replaced by it', async (t) => {
  const x = await full(t);
  x.put('papers/a.txt', 'a');
  x.put('papers/b.txt', 'b');
  const w = await x.p.atWork({ mode: 'ask' });
  isFree(await x.move(w, 'a.txt', 'c.txt'));
  isFree(await x.trashAll(w, 'b.txt'));
  x.put('papers/a.txt', 'a new one of the owner');
  x.put('papers/b.txt', 'another one');
  await x.undo();
  assert.deepEqual(
    [text(x.path('a.txt')), text(x.path('b.txt')), text(x.path('c.txt'))],
    ['a new one of the owner', 'another one', 'a'],
  );
  assert.match(textIn(x.notices('files_put_back')[0]), /Something else is in its old place now/);
});

test('access.workspace: out of a folder goes a copy, and the only one left is never thrown away', async (t) => {
  const x = await full(t);
  x.put('papers/letter.txt', 'dear all');
  x.put('papers/other.txt', 'stays');
  const w = await x.p.atWork({ mode: 'ask' });
  for (const name of ['letter.txt', 'other.txt'])
    isFree(await x.call(w, 'files_write', { op: 'move', from: x.path(name), to: name }));
  assert.deepEqual([text(x.path('letter.txt')), text(x.ws(w, 'letter.txt'))], ['dear all', 'dear all']);
  await w.end();
  // The owner deletes theirs, and then the workspace is cleaned.
  rmSync(x.path('letter.txt'));
  await x.p.port('workspace').remove(w.run.id);
  assert.equal(existsSync(x.ws(w)), false);
  const [saved, ...more] = readdirSync(x.trash);
  assert.deepEqual([saved, more], ['1-letter.txt', []]);
  assert.equal(text(join(x.trash, saved ?? '')), 'dear all');
  assert.match(textIn(x.notices('files_rescued')[0]), /in the Trash now: .*letter\.txt/);
  assert.equal(text(x.path('other.txt')), 'stays');
});

test('access.many: a large move counts as the Trash does, and what cannot be kept asks', async (t) => {
  const x = await full(t);
  const put = (folder: string, n: number): void => {
    for (let i = 0; i < n; i++) x.put(`papers/${folder}/${i}.txt`, `${i}`);
  };
  // The folder counts too.
  put('small', 19);
  put('large', 20);
  isFree(await alone(x, (w) => x.move(w, 'small', 'kept')));
  const c = await alone(x, (w) => x.move(w, 'large', 'elsewhere'));
  isAsked(c);
  assert.ok(rules(x, c).includes('floor.bulk_move'), rules(x, c).join());
  for (const n of [1, 2, 3, 4])
    isFree(await alone(x, (w) => (n % 2 === 1 ? x.move(w, 'kept', 'small') : x.move(w, 'small', 'kept'))));
  x.put('papers/one.txt', '1');
  isAsked(await alone(x, (w) => x.move(w, 'one.txt', 'two.txt')));
  await x.p.clock.advance(DAY);
  isFree(await alone(x, (w) => x.move(w, 'one.txt', 'two.txt')));

  // As if the copies that are kept took all the room there is.
  x.put('papers/song.mp3', 'a song');
  isFree(await alone(x, (w) => x.trashAll(w, 'song.mp3')));
  x.p.tx((t) => t.prepare("UPDATE kept_files SET bytes = ? WHERE kind = 'trash'").run([MAX_KEPT_BYTES]));
  x.put('papers/film.mov', 'a film');
  const big = await alone(x, (w) => x.trashAll(w, 'film.mov'));
  isAsked(big);
  assert.deepEqual(rules(x, big), ['full_access.asks.not_kept']);
  assert.match(String(x.p.card(x.actionOf(big).id).body.rule), /cannot be undone/);
});

test("access.own: a folder that others can read is no longer the owner's alone", async (t) => {
  const x = await full(t);
  // A name that a service gives its folder.
  mkdirSync(x.path('Dropbox'));
  x.put('papers/Dropbox/a.py', 'a');
  const c = await alone(x, (w) => x.write(w, 'Dropbox/a.py', 'b'));
  isAsked(c);
  assert.ok(!rules(x, c).includes('full_access.own'), rules(x, c).join());
});

test('access.trash: 20 in one move and 100 in the day of the owner', async (t) => {
  const x = await full(t);
  let n = 0;
  const trash = (w: AtWork, items: number | null): Promise<Called> =>
    x.call(w, 'mail', {
      ...{ op: 'trash', store: 'my mail', title: `Move ${++n}` },
      ...(items === null ? {} : { items }),
    });
  const w = await x.p.atWork({ mode: 'ask' });
  isFree(await trash(w, 5));
  const unsaid = await alone(x, (w) => trash(w, null));
  isAsked(unsaid);
  assert.ok(rules(x, unsaid).includes('floor.bulk_trash'), 'nobody says how many');
  const many = await alone(x, (w) => trash(w, 21));
  isAsked(many);
  assert.ok(rules(x, many).includes('floor.bulk_trash'));
  for (const items of [20, 20, 20, 20, 15]) isFree(await trash(w, items));
  const over = await alone(x, (w) => trash(w, 1));
  isAsked(over);
  assert.ok(rules(x, over).includes('floor.bulk_trash'));
  await x.p.clock.advance(DAY);
  isFree(await alone(x, (w) => trash(w, 20)));
});
