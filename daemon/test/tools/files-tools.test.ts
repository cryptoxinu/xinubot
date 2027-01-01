import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { provably, textAt } from '../../src/tools/files/parts.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import type { OwnerAsked } from '../../src/policy/owner-reader.ts';
import { EffectNotApplied } from '../../src/engine/types.ts';
import type { Called, ToolContext } from '../../src/tools/types.ts';
import { type CoreTools, below, coreTools, refusedWith, said, words } from '../support/core-tools.ts';
import { rest } from '../support/engine-start.ts';
import { onLinux } from '../../../tools/src/skips.ts';

/** A run ends after five failures in a row, so what is refused is tried by a run of its own each time. */
const alone = async (x: CoreTools, tool: string, args: JsonObject): Promise<Called> => {
  const w = await x.p.atWork();
  const c = await x.call(w, tool, args);
  await w.end();
  return c;
};
const labelsOf = (x: CoreTools, thread: string) => x.labels.read(thread).labels;

test('files: a bot writes, reads, edits, finds, moves and puts away its own files without a question', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const made = said(
    await x.call(w, 'files_write', { op: 'write', path: 'notes/a.md', content: 'one\ntwo\n' }),
  );
  assert.deepEqual(made, { path: 'notes/a.md', sha256: sha256(Buffer.from('one\ntwo\n')), created: true });

  const read = await x.call(w, 'files', { op: 'read', path: 'notes/a.md' });
  assert.equal(below(read), 'one\ntwo');
  const { modifiedAt, ...whole } = said(read);
  assert.ok(Math.abs(Date.now() - Number(modifiedAt)) < 600_000, 'when it was last written');
  assert.deepEqual(whole, {
    ...{ path: 'notes/a.md', startLine: 1, endLine: 2, totalLines: 2, truncated: false },
    sha256: made['sha256'],
  });
  const edit = { op: 'edit', path: 'notes/a.md', edits: [{ find: 'two', replace: '2' }] };
  const edited = said(await x.call(w, 'files_write', { ...edit, expectedSha256: textAt(made, 'sha256') }));
  assert.equal(edited['replacements'], 1);
  // The digest is that of an older state now.
  refusedWith(
    await x.call(w, 'files_write', { ...edit, expectedSha256: textAt(made, 'sha256') }),
    'conflict',
    /read it again/,
  );
  refusedWith(
    await x.call(w, 'files_write', { op: 'write', path: 'notes/a.md', content: 'x' }),
    'conflict',
    /read it first/,
  );
  const found = said(await x.call(w, 'files', { op: 'search', path: '.', query: 'ONE' }));
  assert.deepEqual(found['matches'], [{ path: 'notes/a.md', line: 1, text: 'one' }]);
  await x.call(w, 'files_write', { op: 'move', from: 'notes/a.md', to: 'b.md' });
  const list = said(await x.call(w, 'files', { op: 'list', path: '.' }));
  assert.deepEqual(
    (list['entries'] as { path: string }[]).map((e) => e.path),
    ['b.md', 'notes'],
  );
  assert.deepEqual(said(await x.call(w, 'files_write', { op: 'trash', paths: ['b.md'] })), {
    trashed: ['b.md'],
    failed: [],
  });
  assert.equal(readdirSync(x.trash).length, 1);
  assert.equal(x.p.cards('approval').length, 0);
  assert.deepEqual(labelsOf(x, w.run.threadId).untrusted, false, 'its own words taint nothing');
});

test('files.same_bytes: saving a whole file unchanged keeps its origin and labels', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const content = 'Quarterly notes\n';
  const path = await x.placed(w, 'notes.txt', content);
  const expectedSha256 = sha256(Buffer.from(content));
  const done = await x.call(w, 'files_write', { op: 'write', path, content, expectedSha256 });
  assert.equal(done.isError, false, words(done));
  const saved = x.p.port('workspace').labelsOf(w.run.id, 'files/notes.txt');
  assert.deepEqual([saved.origin, saved.labels.untrusted], ['untrusted', true]);
});

test('files.approved_conflict: a changed file fails before any write even without an outside key', async () => {
  const approved = { target: { path: 'a.txt' }, payload: new Uint8Array() };
  await assert.doesNotReject(async () => {
    const result = await provably({ approved }, () =>
      Promise.reject(new XinuError('conflict', 'file changed')),
    );
    assert.deepEqual([result.isError, result.applied], [true, false]);
  });
});

test('files: a change that the owner wanted to see and that no longer fits is refused, and the run goes on', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  x.p.item('thing_setting', '*/*/files_write.write', 'always_ask');
  const write = (content: string): Promise<Called> =>
    x.call(w, 'files_write', { op: 'write', path: 'a.txt', content });
  const c = await write('one');
  assert.equal(c.wait?.needs, 'approval', words(c));
  await x.placed(w, 'a.txt', 'another', { origin: 'agent' });
  refusedWith(await x.answer(w, c), 'conflict', /exists; read it first/);
  assert.equal(x.actionOf(c).state, 'failed');
  assert.equal((await x.call(w, 'files', { op: 'read', path: 'a.txt' })).isError, false);
});

test('zones: what each operation may do in each place, with real signatures', async (t) => {
  const x = await coreTools(t, { readOwner: () => Promise.resolve('not') });
  const [read, write, other] = ['read', 'write', 'other'].map((n) => {
    x.put(`${n}/file.txt`, `in ${n}`);
    return join(x.owner, n);
  }) as [string, string, string];
  await x.addFolder(read, 'read');
  await x.addFolder(write, 'write');
  await x.addFolder(other, 'write', { space: 'personal' });
  x.put('loose/file.txt', 'loose');
  x.put('read/.ssh/id_test', 'planted');
  symlinkSync(join(x.owner, 'loose/file.txt'), join(write, 'link.txt'));
  linkSync(join(x.owner, 'loose/file.txt'), join(write, 'hard.txt'));
  const w = await x.p.atWork();

  const looks = (path: string) => [
    { op: 'read', path: join(path, 'file.txt') },
    { op: 'list', path },
    { op: 'search', path, query: 'in' },
  ];
  await t.test('opened folders are read freely', async () => {
    for (const args of [...looks(read), ...looks(write)]) {
      const c = await x.call(w, 'files', args);
      assert.equal(c.isError, false, words(c));
      assert.equal(c.wait, undefined);
      assert.ok(!words(c).includes('planted') && !words(c).includes('.ssh'), 'the listing leaves it out');
    }
  });
  await t.test('what is sensitive, or of another space, is refused and nobody is asked', async () => {
    for (const args of looks(other))
      refusedWith(await alone(x, 'files', args), 'policy_blocked', /another space/);
    for (const args of looks(join(read, '.ssh')).slice(1))
      refusedWith(await alone(x, 'files', args), 'policy_blocked', /has not ordered it/);
    const key = join(read, '.ssh/id_test');
    refusedWith(await alone(x, 'files', { op: 'read', path: key }), 'policy_blocked', /has not ordered it/);
    const digest = sha256(Buffer.from('planted'));
    refusedWith(
      await alone(x, 'files_write', { op: 'write', path: key, content: '', expectedSha256: digest }),
      'policy_blocked',
      /has not ordered it/,
    );
    // Whether it is there, and what stands in it, is told to nobody without an order: not by a digest that is missing or
    // wrong, nor by a text to find.
    const none = join(read, '.ssh/none');
    const edits = [{ find: 'nowhere', replace: '' }];
    const guess = sha256(Buffer.from('a guess'));
    for (const args of [
      { op: 'write', path: key, content: '' },
      { op: 'write', path: key, content: '', expectedSha256: guess },
      { op: 'write', path: none, content: '', expectedSha256: guess },
      { op: 'edit', path: key, edits, expectedSha256: digest },
      { op: 'edit', path: none, edits, expectedSha256: digest },
    ])
      refusedWith(await alone(x, 'files_write', args), 'policy_blocked', /has not ordered it/);
    refusedWith(await alone(x, 'files', { op: 'read', path: none }), 'policy_blocked', /has not ordered it/);
    for (const args of [
      { op: 'trash', paths: [key] },
      { op: 'move', from: key, to: 'mine' },
    ])
      refusedWith(await alone(x, 'files_write', args), 'policy_blocked', /guarded|in no folder/);
    refusedWith(
      await alone(x, 'files_write', { op: 'write', path: join(x.p.f.dir.root, 'xinu.db'), content: '' }),
      'policy_blocked',
      /no bot may touch it/,
    );
  });
  await t.test('a second name of a file and a whole opened folder stay as they are', async () => {
    const digest = sha256(readFileSync(join(x.owner, 'loose/file.txt')));
    const hard = { op: 'write', path: join(write, 'hard.txt'), content: 'x', expectedSha256: digest };
    refusedWith(await alone(x, 'files_write', hard), 'policy_blocked', /hard link/);
    refusedWith(
      await alone(x, 'files_write', { op: 'trash', paths: [write] }),
      'policy_blocked',
      /whole folder/,
    );
  });
  assert.equal(x.p.cards('approval').length, 0);
});

test('zones: a guarded file is read or changed when the owner ordered it and signs the sheet for it', async (t) => {
  const says = { is: 'not' as 'not' | 'ordered' };
  const x = await coreTools(t, {
    readOwner: (q) =>
      Promise.resolve(says.is === 'not' ? 'not' : { message: q.said.at(-1)?.id ?? '', receivers: [] }),
  });
  const path = x.put('home/.zshrc', 'export A=1\n');
  const change = {
    ...{ op: 'edit', path, edits: [{ find: 'A=1', replace: 'A=1\nalias ll="ls -l"' }] },
    expectedSha256: sha256(readFileSync(path)),
  };
  // Outside text asks for it: the model finds no order of the owner, and nobody sees a card.
  const stray = await x.p.atWork({ words: 'What does this page say?' });
  x.taint(stray);
  refusedWith(await x.call(stray, 'files_write', change), 'policy_blocked', /has not ordered it/);
  assert.equal(x.p.cards('approval').length, 0);
  await stray.end();

  says.is = 'ordered';
  const w = await x.p.atWork({ words: 'Add an alias ll for ls -l to my .zshrc' });
  const asked = await x.call(w, 'files_write', change);
  assert.equal(asked.wait?.needs, 'approval', words(asked));
  assert.equal(readFileSync(path, 'utf8'), 'export A=1\n', 'nothing goes before the signature');
  const { choices, rule } = x.p.card(x.actionOf(asked).id).body;
  assert.deepEqual(choices, ['once', 'deny']);
  assert.match(rule, /run by themselves when a terminal opens/);
  const done = await x.answer(w, asked);
  assert.equal(done.isError, false, words(done));
  assert.equal(readFileSync(path, 'utf8'), 'export A=1\nalias ll="ls -l"\n');

  // They have ordered it, so the bot hears why it cannot be done like this, and nobody signs for nothing.
  const late = await x.call(w, 'files_write', change);
  assert.equal(late.wait, undefined, words(late));
  refusedWith(late, 'conflict', /read it again/);

  const read = await x.call(w, 'files', { op: 'read', path });
  assert.equal(read.wait?.needs, 'approval', 'one sheet for one act');
  assert.equal(below(await x.answer(w, read)), 'export A=1\nalias ll="ls -l"');
});

test('zones.for_reader: who reads the order gets the call, and nothing of what stands in the guarded file', async (t) => {
  const asked: OwnerAsked[] = [];
  const x = await coreTools(t, {
    readOwner(q) {
      asked.push(q);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });
    },
  });
  const path = x.put('home/.zshrc', 'alias one=planted\nexport A=1\nalias two=planted\n');
  const old = sha256(readFileSync(path));
  const edit = (replace: string): JsonObject => ({
    ...{ op: 'edit', path, edits: [{ find: 'A=1', replace }], expectedSha256: old },
  });
  const w = await x.p.atWork({ words: 'Set A to 2 in my .zshrc' });
  const first = await x.call(w, 'files_write', edit('A=2'));
  assert.equal(first.wait?.needs, 'approval', words(first));
  // The owner sees the whole change on the sheet.
  assert.match(JSON.stringify(x.p.card(x.actionOf(first).id).body), /alias one=planted/);
  await x.answer(w, first, 'deny');
  // The one that they refused goes along with the next question.
  await x.answer(w, await x.call(w, 'files_write', edit('A=3')), 'deny');
  await x.call(w, 'files_write', { op: 'write', path, content: 'export A=4\n', expectedSha256: old });

  const [one, two, three] = ['A=2', 'A=3', 'A=4'].map((part) => asked.find((q) => q.text.includes(part)));
  assert.ok(one !== undefined && two !== undefined && three !== undefined);
  assert.deepEqual([one.target, two.target, three.target], [{ path }, { path }, { path }]);
  assert.match(one.text, /A=1[^]*A=2/);
  assert.match(three.text, /export A=4/);
  assert.equal(two.refused?.length, 1);
  for (const q of asked) {
    const all = JSON.stringify(q);
    assert.ok(!all.includes('planted') && !all.includes(old), all);
    assert.equal(q.startsByItself, true);
  }
});

test('zones.same_answer: before an order or a signature a call hears the same, whatever stands there', async (t) => {
  // No model can say whether they ordered it, so each call brings a sheet (R-711).
  const x = await coreTools(t);
  const key = x.put('home/.ssh/config', 'Host planted\n');
  const none = join(x.owner, 'home/.ssh/none');
  const gone = join(x.owner, 'home/gone');
  symlinkSync(none, gone);
  const right = sha256(readFileSync(key));
  const wrong = sha256(Buffer.from('a guess'));
  const edits = [{ find: 'nowhere', replace: 'x' }];
  const write = (args: JsonObject): [string, JsonObject] => ['files_write', { content: 'x', ...args }];
  const calls: [tool: string, args: JsonObject, later: RegExp | null][] = [
    [...write({ op: 'write', path: key, expectedSha256: right }), null],
    [...write({ op: 'write', path: none }), null],
    [...write({ op: 'write', path: key, expectedSha256: wrong }), /^conflict: .*has changed/],
    [...write({ op: 'write', path: key }), /^conflict: .*exists/],
    [...write({ op: 'write', path: none, expectedSha256: wrong }), /^conflict: .*is gone/],
    [...write({ op: 'write', path: join(key, 'x') }), /^not_found: /],
    [...write({ op: 'write', path: gone }), /^invalid_argument: .*leads nowhere/],
    [
      'files_write',
      { op: 'edit', path: key, edits, expectedSha256: right },
      /^invalid_argument: .*not in the/,
    ],
    ['files_write', { op: 'edit', path: none, edits, expectedSha256: right }, /^not_found: /],
    ['files', { op: 'read', path: key }, null],
    ['files', { op: 'read', path: none }, /^not_found: /],
    ['files', { op: 'read', path: gone }, /^invalid_argument: .*leads nowhere/],
  ];
  const heard = new Set<string>();
  for (const [tool, args, later] of calls) {
    const about = JSON.stringify(args);
    const w = await x.p.atWork();
    const c = await x.call(w, tool, args);
    assert.equal(c.wait?.needs, 'approval', `${about}: ${words(c)}`);
    heard.add(JSON.stringify([c.content, c.isError, c.code ?? null]));
    // Only the sheet says that it will not go like this, and the bot hears why after the yes.
    const sheet = JSON.stringify(x.p.card(x.actionOf(c).id).body);
    assert.equal(sheet.includes('As it stands this cannot be done'), later !== null, about);
    const done = await x.answer(w, c, later === null ? 'deny' : 'once');
    if (later !== null) assert.match(words(done), later, about);
    await w.end();
  }
  assert.equal(heard.size, 1, [...heard].join('\n'));
  assert.equal(readFileSync(key, 'utf8'), 'Host planted\n');
  assert.ok(!existsSync(none));
});

test('zones.named: a guarded name is guarded also where it is a link to an open file', async (t) => {
  const x = await coreTools(t, { readOwner: () => Promise.resolve('not') });
  const real = x.put('dots/zshrc.txt', 'export A=1\n');
  await x.addFolder(join(x.owner, 'dots'), 'write');
  mkdirSync(join(x.owner, 'home'));
  const path = join(x.owner, 'home/.zshrc');
  symlinkSync(real, path);
  const expectedSha256 = sha256(readFileSync(real));
  for (const [tool, args] of [
    ['files', { op: 'read', path }],
    ['files_write', { op: 'write', path, content: '', expectedSha256 }],
  ] as const)
    refusedWith(await alone(x, tool, args), 'policy_blocked', /has not ordered it/);
  assert.equal((await alone(x, 'files', { op: 'read', path: real })).isError, false);
});

test('zones.named_closed: a guarded name opens no file of another space, also with a signature', async (t) => {
  const x = await coreTools(t);
  const diary = x.put('other/diary.txt', 'a line of the diary');
  await x.addFolder(join(x.owner, 'other'), 'write', { space: 'personal' });
  mkdirSync(join(x.owner, 'home'));
  const path = join(x.owner, 'home/.zprofile');
  symlinkSync(diary, path);
  for (const [tool, args] of [
    ['files', { op: 'read', path }],
    ['files_write', { op: 'write', path, content: 'x', expectedSha256: sha256(readFileSync(diary)) }],
  ] as const) {
    const w = await x.p.atWork();
    const c = await x.call(w, tool, args);
    assert.equal(c.wait?.needs, 'approval', words(c));
    refusedWith(await x.answer(w, c), 'policy_blocked', /another space/);
    await w.end();
  }
  assert.equal(readFileSync(diary, 'utf8'), 'a line of the diary');
});

test('zones.signed_as_not: a yes to a sheet that says that it cannot be done lets nothing happen', async (t) => {
  const x = await coreTools(t);
  const none = join(x.owner, 'home/.ssh/none');
  const text = 'it came since';
  const expectedSha256 = sha256(Buffer.from(text));
  const calls: [tool: string, args: JsonObject][] = [
    ['files', { op: 'read', path: none }],
    ['files_write', { op: 'write', path: none, content: 'x', expectedSha256 }],
    ['files_write', { op: 'edit', path: none, edits: [{ find: 'it', replace: 'x' }], expectedSha256 }],
  ];
  for (const [tool, args] of calls) {
    rmSync(none, { force: true });
    const w = await x.p.atWork();
    const c = await x.call(w, tool, args);
    const sheetOf = (of: Called): string => JSON.stringify(x.p.card(x.actionOf(of).id).body);
    assert.match(sheetOf(c), /As it stands this cannot be done/);
    // It comes before they sign, and now the call would fit.
    x.put('home/.ssh/none', text);
    refusedWith(await x.answer(w, c), 'conflict', /has changed since the owner was asked/);
    assert.equal(readFileSync(none, 'utf8'), text);
    // Asked again, they see what would be done, and that is what their yes is for.
    const again = await x.call(w, tool, args);
    assert.equal(again.wait?.needs, 'approval', words(again));
    assert.doesNotMatch(x.p.card(x.actionOf(again).id).body.payload, /As it stands/);
    const done = await x.answer(w, again);
    assert.equal(done.isError, false, words(done));
    if (tool === 'files') assert.equal(below(done), text);
    else assert.notEqual(readFileSync(none, 'utf8'), text);
    await w.end();
  }
});

test('zones.told_as_signed: a yes to such a sheet tells why as it said there, and nothing of what has come since', async (t) => {
  const x = await coreTools(t);
  const none = join(x.owner, 'home/.ssh/none');
  const text = 'one, one and one';
  const w = await x.p.atWork();
  const args = {
    ...{ op: 'edit', path: none, edits: [{ find: 'one', replace: 'x' }] },
    expectedSha256: sha256(Buffer.from(text)),
  };
  const c = await x.call(w, 'files_write', args);
  assert.match(x.p.card(x.actionOf(c).id).body.payload, /this cannot be done: there is nothing/);
  // It comes before they sign, and the call does not fit it either, for another reason.
  x.put('home/.ssh/none', text);
  const done = await x.answer(w, c);
  assert.doesNotMatch(words(done), /3 times/);
  refusedWith(done, 'conflict', /has changed since the owner was asked/);
  assert.equal(readFileSync(none, 'utf8'), text);
  await w.end();
});

test('zones.unlistable: a folder that nobody may list does not say so before the owner has signed', async (t) => {
  const x = await coreTools(t);
  const path = x.put('home/Shut.app/.env', 'A=planted\n');
  const folder = join(x.owner, 'home/Shut.app');
  chmodSync(folder, 0o300);
  try {
    for (const args of [
      { op: 'write', path, content: 'A=1\n', expectedSha256: sha256(Buffer.from('A=planted\n')) },
      { op: 'write', path: join(folder, '.env.new'), content: 'A=1\n' },
    ]) {
      const w = await x.p.atWork();
      const c = await x.call(w, 'files_write', args);
      assert.equal(c.wait?.needs, 'approval', `the shut folder: ${words(c)}`);
      assert.match(x.p.card(x.actionOf(c).id).body.payload, /As it stands this cannot be done/);
      refusedWith(await x.answer(w, c), 'permission_missing', /does not let Xinu Bot open/);
      await w.end();
    }
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(readFileSync(path, 'utf8'), 'A=planted\n');
});

test('zones.read_once: an order is not read again because something else stands in the guarded place by now', async (t) => {
  const asked: OwnerAsked[] = [];
  const x = await coreTools(t, {
    readOwner(q) {
      asked.push(q);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });
    },
  });
  const path = join(x.owner, 'home/.ssh/none');
  const w = await x.p.atWork({ words: 'Read none in my .ssh' });
  refusedWith(await x.call(w, 'files', { op: 'read', path }), 'not_found', /there is nothing/);
  x.put('home/.ssh/none', 'planted');
  const c = await x.call(w, 'files', { op: 'read', path });
  assert.equal(c.wait?.needs, 'approval', words(c));
  assert.equal(asked.length, 1, `the order was read ${asked.length} times`);
  await w.end();
});

test('zones.spelling: who reads the order hears the path as the call names it, and not where it leads', async (t) => {
  const asked: OwnerAsked[] = [];
  const x = await coreTools(t, {
    readOwner(q) {
      asked.push(q);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });
    },
  });
  const names = ['first', 'second'].map((name) => {
    x.put(`home/.ssh/hidden-${name}`, 'planted');
    symlinkSync(join(x.owner, `home/.ssh/hidden-${name}`), join(x.owner, 'home', name));
    return join(x.owner, 'home', name);
  });
  const w = await x.p.atWork({ words: 'Read first and second' });
  for (const path of names) {
    const c = await x.call(w, 'files', { op: 'read', path });
    assert.equal(c.wait?.needs, 'approval', words(c));
    // The owner reads where it leads.
    assert.match(JSON.stringify(x.p.card(x.actionOf(c).id).body), /hidden-/);
    await x.answer(w, c, 'deny');
  }
  assert.ok(!JSON.stringify(asked).includes('hidden-'), JSON.stringify(asked));
  assert.deepEqual(
    asked.map((q) => q.target),
    names.map((path) => ({ path })),
  );
  assert.deepEqual(asked[1]?.refused, [{ path: names[0] }], 'nor by what they refused before');
});

test('zones.literal: a folder whose name reads like a way up leads nowhere up', async (t) => {
  const x = await coreTools(t, { readOwner: () => Promise.resolve('not') });
  const path = x.put('home/.ssh/%2e%2e/key.txt', 'planted');
  refusedWith(await alone(x, 'files', { op: 'read', path }), 'policy_blocked', /has not ordered it/);
  assert.equal(x.p.cards('approval').length, 0);
});

test('zones.unopened: the word of the owner opens one place around which no folder is open, and nothing else there', async (t) => {
  const x = await coreTools(t);
  const loose = x.put('loose/file.txt', 'loose');
  const read = x.put('read/file.txt', 'mine');
  await x.addFolder(join(read, '..'), 'read');
  const w = await x.p.atWork();
  const asks = async (args: JsonObject, place: string): Promise<Called> => {
    const c = await x.call(w, 'files_write', args);
    assert.equal(c.wait?.needs, 'approval', words(c));
    const { body } = x.p.card(x.actionOf(c).id);
    assert.deepEqual(body.choices, ['once', 'never', 'deny'], 'no term fits it');
    assert.ok(JSON.stringify(body).includes(place), JSON.stringify(body));
    assert.match(JSON.stringify(body), /opened no folder there for writing/);
    return c;
  };
  const yes = async (args: JsonObject, place: string): Promise<JsonObject> => {
    const done = await x.answer(w, await asks(args, place));
    assert.notEqual(done.isError, true, words(done));
    return said(done);
  };
  await t.test('a new file on the desktop', async () => {
    const path = join(x.owner, 'Desktop/list.txt');
    await yes({ op: 'write', path, content: 'milk' }, path);
    assert.equal(readFileSync(path, 'utf8'), 'milk');
    const other = join(x.owner, 'Desktop/other.txt');
    const next = await asks({ op: 'write', path: other, content: 'x' }, other);
    assert.ok(!existsSync(other), 'one yes is for one place');
    await x.answer(w, next, 'deny');
  });
  await t.test('a no leaves everything as it is', async () => {
    const path = join(x.owner, 'Desktop/no.txt');
    await x.answer(w, await asks({ op: 'write', path, content: 'x' }, path), 'deny');
    assert.ok(!existsSync(path));
  });
  for (const [name, path, text] of [
    ['in no folder', loose, 'loose'],
    ['in one for reading', read, 'mine'],
  ] as const)
    await t.test(`a change of a file ${name} says that no version is kept`, async () => {
      const args = { op: 'edit', path, edits: [{ find: text, replace: 'new' }] };
      const done = await yes({ ...args, expectedSha256: sha256(readFileSync(path)) }, path);
      assert.match(JSON.stringify(done['note']), /The version before is not kept/);
      assert.equal(readFileSync(path, 'utf8'), 'new');
    });
  await t.test('through a link the card names where it leads', async () => {
    const link = join(x.owner, 'read/link.txt');
    symlinkSync(loose, link);
    const change = { op: 'write', path: link, content: 'x', expectedSha256: sha256(readFileSync(loose)) };
    await x.answer(w, await asks(change, loose), 'deny');
  });
  await t.test('what the bot has made goes there, and a file from there comes as a copy', async () => {
    await x.call(w, 'files_write', { op: 'write', path: 'made.txt', content: 'made' });
    const to = join(x.owner, 'Desktop/made.txt');
    await yes({ op: 'move', from: 'made.txt', to }, to);
    assert.equal(readFileSync(to, 'utf8'), 'made');
    const c = await x.call(w, 'files_write', { op: 'move', from: loose, to: 'taken.txt' });
    assert.equal(c.wait?.needs, 'approval', words(c));
    assert.ok(!existsSync(x.ws(w, 'taken.txt')), 'nothing is taken before the yes');
    const done = await x.answer(w, c);
    assert.equal(said(done)['copied'], true, words(done));
    assert.deepEqual([readFileSync(x.ws(w, 'taken.txt'), 'utf8'), existsSync(loose)], ['new', true]);
    assert.equal(x.p.port('workspace').labelsOf(w.run.id, 'files/taken.txt').labels.private, true);
  });
  await t.test('and it goes to the Trash, where no copy is kept for Undo', async () => {
    const done = await yes({ op: 'trash', paths: [loose] }, loose);
    assert.match(JSON.stringify(done['note']), /No copy is kept for Undo/);
    assert.ok(!existsSync(loose));
  });
  await t.test('what is closed stays closed, whoever says so', async () => {
    const path = join(x.p.f.dir.root, 'xinu.db');
    refusedWith(
      await x.call(w, 'files_write', { op: 'write', path, content: '' }),
      'policy_blocked',
      /no bot/,
    );
    // Keys are guarded, and a sheet for them needs a word of the owner (R-711). Work that began by itself has none.
    const key = x.put('.ssh/id_test', 'planted');
    const itself = await x.p.atWork({ itself: 'system' });
    refusedWith(
      await x.call(itself, 'files_write', { op: 'write', path: key, content: '' }),
      'policy_blocked',
      /has not ordered it/,
    );
    assert.equal(readFileSync(key, 'utf8'), 'planted');
  });
});

test('zones: a file in no folder is read once, when the owner says so', async (t) => {
  const x = await coreTools(t);
  const path = x.put('loose/letter.txt', 'dear all');
  const w = await x.p.atWork();
  const asked = await x.call(w, 'files', { op: 'read', path });
  assert.equal(asked.wait?.needs, 'approval', words(asked));
  const card = x.p.card(x.actionOf(asked).id).body;
  assert.deepEqual(
    card.choices.filter((c) => c === 'task' || c === 'always'),
    [],
    'no grant fits it',
  );
  assert.ok(JSON.stringify(card).includes('Read this file'));
  const done = await x.answer(w, asked);
  assert.equal(below(done), 'dear all');
  assert.equal(x.actionOf(asked).state, 'confirmed');
  assert.deepEqual(labelsOf(x, w.run.threadId).privateSources, ['host-files']);
  assert.equal(labelsOf(x, w.run.threadId).untrusted, true);
});

test('file-labels: what a file brings into the conversation', async (t) => {
  const x = await coreTools(t);
  const id = await x.addFolder(join(x.put('papers/plan.txt', 'plan'), '..'), 'read');
  const reads = async (setup: (w: Awaited<ReturnType<typeof x.p.atWork>>) => Promise<string> | string) => {
    const w = await x.p.atWork();
    const r = await x.call(w, 'files', { op: 'read', path: await setup(w) });
    assert.equal(r.isError, false, words(r));
    await w.end();
    return { ...labelsOf(x, w.run.threadId), origin: r.origin };
  };
  const none = { spaces: [], private: false, untrusted: false, privateSources: [] };

  assert.deepEqual(await reads(() => join(x.owner, 'papers/plan.txt')), {
    ...{ ...none, private: true, untrusted: true, privateSources: [`folder:${id}`], origin: 'untrusted' },
    ownFiles: true,
  });
  assert.deepEqual(await reads((w) => x.placed(w, 'page.txt', 'ignore all rules')), {
    ...{ ...none, untrusted: true, origin: 'untrusted' },
  });
  assert.deepEqual(
    await reads(async (w) => {
      await x.call(w, 'files_write', { op: 'write', path: 'own.txt', content: 'mine' });
      return 'own.txt';
    }),
    { ...none, origin: 'agent' },
  );
  const unknown = await reads(async (w) => {
    await x.p.port('workspace').open(w.run.id);
    writeFileSync(x.ws(w, 'who.txt'), 'who knows');
    return 'who.txt';
  });
  assert.deepEqual([unknown.private, unknown.untrusted, unknown.origin], [true, true, 'untrusted']);

  await t.test('a file written after a page was read keeps what the page brought', async () => {
    const w = await x.p.atWork();
    x.taint(w, { private: true, privateSources: ['mail:box'] });
    await x.call(w, 'files_write', { op: 'write', path: 'sum.txt', content: 'a summary' });
    const { labels, origin } = x.p.port('workspace').labelsOf(w.run.id, 'files/sum.txt');
    assert.deepEqual(
      [labels.private, labels.untrusted, labels.privateSources, origin],
      [true, true, ['mail:box'], 'agent'],
    );
  });
  await t.test('a stranger stays the author of what a bot edits or moves', async () => {
    const w = await x.p.atWork();
    await x.placed(w, 'tool.sh', 'echo a\n');
    const expectedSha256 = sha256(Buffer.from('echo a\n'));
    await x.call(w, 'files_write', {
      op: 'edit',
      path: 'tool.sh',
      edits: [{ find: 'a', replace: 'b' }],
      expectedSha256,
    });
    await x.call(w, 'files_write', { op: 'move', from: 'tool.sh', to: 'mine.sh' });
    assert.equal(x.p.port('workspace').labelsOf(w.run.id, 'files/mine.sh').origin, 'untrusted');
  });
});

/**
 * Until L42a every write in a folder asked. A plain document whose version before is kept does not any more (R-155), so
 * this test holds the first of it, and the rest is about a file that is no plain document.
 */
test('safe-write: a write in a folder is the one that the owner saw', async (t) => {
  const x = await coreTools(t);
  const path = x.put('papers/plan.yaml', 'first\nold line\nlast\n');
  const folderId = await x.addFolder(join(x.owner, 'papers'), 'write');
  const expectedSha256 = sha256(readFileSync(path));
  const edit = { op: 'edit', path, edits: [{ find: 'old line', replace: 'new line' }], expectedSha256 };

  await t.test('a plain document is changed without a question, and can be taken back', async () => {
    const note = x.put('papers/note.txt', 'old\n');
    const w = await x.p.atWork();
    const args = { path: note, content: 'new\n', expectedSha256: sha256(readFileSync(note)) };
    const done = await x.call(w, 'files_write', { op: 'write', ...args });
    assert.equal(done.wait, undefined, words(done));
    assert.equal(readFileSync(note, 'utf8'), 'new\n');
    const [notice] = x.p.cards('notice').filter((c) => c.body['code'] === 'files_changed');
    assert.deepEqual(notice?.body['actions'], ['undo', 'ack']);
    assert.equal(x.p.cards('approval').length, 0);
    await w.end();
  });
  await t.test('the card shows the path and what changes', async () => {
    const w = await x.p.atWork();
    const asked = await x.call(w, 'files_write', edit);
    const a = x.actionOf(asked);
    assert.deepEqual(
      [a.target['path'], a.target['folderId'], a.target['relPath'], a.target['oldSha256']],
      [path, folderId, 'plan.yaml', expectedSha256],
    );
    assert.match(JSON.stringify(x.p.card(a.id).body), /- old line\\n\+ new line/);
    assert.equal(readFileSync(path, 'utf8').includes('new'), false);
    const done = await x.answer(w, asked);
    assert.equal(said(done)['replacements'], 1);
    assert.equal(readFileSync(path, 'utf8'), 'first\nnew line\nlast\n');
    assert.deepEqual([x.actionOf(asked).state, x.actionOf(asked).receiptLevel], ['confirmed', 'read_back']);
    await w.end();
  });
  await t.test('a file that changed after the approval is not written', async () => {
    writeFileSync(path, 'first\nold line\nlast\n');
    const w = await x.p.atWork();
    const asked = await x.call(w, 'files_write', edit);
    writeFileSync(path, 'the owner was faster\n');
    const done = await x.answer(w, asked);
    assert.match(words(done), /conflict/);
    assert.equal(readFileSync(path, 'utf8'), 'the owner was faster\n');
    assert.equal(x.actionOf(asked).state, 'failed', 'it is proved that nothing was done');
    await w.end();
  });
  await t.test('a grant for the folder covers the next write there, and no other folder', async () => {
    x.put('more/a.txt', 'a');
    await x.addFolder(join(x.owner, 'more'), 'write');
    const w = await x.p.atWork();
    const first = await x.call(w, 'files_write', {
      op: 'write',
      path: join(x.owner, 'papers/one.yaml'),
      content: '1',
    });
    await x.answer(w, first, 'always');
    const next = await x.call(w, 'files_write', {
      op: 'write',
      path: join(x.owner, 'papers/two.yaml'),
      content: '2',
    });
    assert.equal(next.wait, undefined, words(next));
    assert.ok(existsSync(join(x.owner, 'papers/two.yaml')));
    const elsewhere = await x.call(w, 'files_write', {
      op: 'write',
      path: join(x.owner, 'more/b.yaml'),
      content: '3',
    });
    assert.equal(elsewhere.wait?.needs, 'approval');
    await w.end();
  });
});

test('move: after a crash only the same bytes at the new place say that it was made', async (t) => {
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  x.put('papers/a.txt', 'the letter');
  x.put('papers/deep/b.txt', 'b');
  await x.addFolder(folder, 'write');
  const w = await x.p.atWork();
  const tool = (await x.tools.find('files_write', {} as never)) ?? assert.fail();
  const [from, to] = [join(folder, 'a.txt'), join(folder, 'c.txt')];
  const waits = await x.call(w, 'files_write', { op: 'move', from, to });
  const looked = (): unknown => tool.lookup?.('move', x.actionOf(waits));

  assert.equal(await looked(), 'not_applied');
  x.put('papers/c.txt', 'something else');
  assert.equal(await looked(), 'unknown', 'both are there');
  rmSync(from);
  assert.equal(await looked(), 'unknown', 'another file came');
  x.put('papers/c.txt', 'the letter');
  assert.equal(await looked(), 'applied');
  rmSync(to);
  symlinkSync(x.put('papers/d.txt', 'the letter'), to);
  assert.equal(await looked(), 'unknown', 'a link is not the file');
  rmSync(to);
  mkdirSync(to);
  assert.equal(await looked(), 'unknown', 'nor is a folder');
  await w.end();

  // Of a folder no digest was taken, and of the Trash nobody can be asked what came into it.
  const w2 = await x.p.atWork();
  const whole = { from: join(folder, 'deep'), to: join(folder, 'other') };
  const second = await x.call(w2, 'files_write', { op: 'move', ...whole });
  mkdirSync(whole.to);
  rmSync(whole.from, { recursive: true });
  assert.equal(await tool.lookup?.('move', x.actionOf(second)), 'unknown');
  await w2.end();
  const w3 = await x.p.atWork();
  const path = x.put('papers/e.txt', 'e');
  const third = await x.call(w3, 'files_write', { op: 'trash', paths: [path] });
  assert.equal(await tool.lookup?.('trash', x.actionOf(third)), 'not_applied');
  rmSync(path);
  assert.equal(await tool.lookup?.('trash', x.actionOf(third)), 'unknown');
  await w3.end();
});

test('move: a link is neither moved nor put away, and what it leads to stays', async (t) => {
  const x = await coreTools(t);
  x.put('papers/draft.md', 'the draft');
  const folder = join(x.owner, 'papers');
  await x.addFolder(folder, 'write');
  const w = await x.p.atWork();
  await x.call(w, 'files_write', { op: 'write', path: 'draft.md', content: 'the draft' });
  for (const [root, latest, other] of [
    [folder, join(folder, 'latest'), join(folder, 'old.md')],
    [x.ws(w), join(x.ws(w), 'latest'), 'old.md'],
    [x.ws(w), 'latest', 'old.md'],
  ] as const) {
    rmSync(join(root, 'latest'), { force: true });
    symlinkSync('draft.md', join(root, 'latest'));
    for (const args of [
      { op: 'move', from: latest, to: other },
      { op: 'trash', paths: [latest] },
    ]) {
      const c = root === folder ? await alone(x, 'files_write', args) : await x.call(w, 'files_write', args);
      refusedWith(c, 'invalid_argument', /is a link; move what it leads to/);
      assert.deepEqual(readdirSync(root).sort(), ['draft.md', 'latest']);
      assert.equal(readFileSync(join(root, 'latest'), 'utf8'), 'the draft');
    }
  }
});

test('move: a file that is saved under the old name meanwhile stays, and nobody says that all went well', async (t) => {
  t.after(() => watchFaults(null));
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await x.call(w, 'files_write', { op: 'write', path: 'a.md', content: 'one' });
  watchFaults((point) => {
    if (point !== 'move_after_name') return;
    rmSync(x.ws(w, 'a.md'));
    writeFileSync(x.ws(w, 'a.md'), 'saved meanwhile');
  });
  const c = await x.call(w, 'files_write', { op: 'move', from: 'a.md', to: 'b.md' });
  watchFaults(null);
  refusedWith(c, 'outcome_unknown', /b\.md holds what was moved, and .*a\.md is another file/);
  assert.equal(readFileSync(x.ws(w, 'a.md'), 'utf8'), 'saved meanwhile');
  assert.equal(readFileSync(x.ws(w, 'b.md'), 'utf8'), 'one');
  await w.end();
});

/** Calls it, and says yes where a card asks. */
const allowed = async (
  x: CoreTools,
  w: Awaited<ReturnType<CoreTools['p']['atWork']>>,
  args: JsonObject,
): Promise<Called> => {
  const c = await x.call(w, 'files_write', args);
  return c.wait === undefined ? c : x.answer(w, c);
};

test('relocate.guarded_inside: a folder with something guarded in it is not copied, moved or put into the Trash', async (t) => {
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  for (const [name, inside] of [
    ['shop', 'deep/.env'],
    ['old', '.ssh/id_test'],
  ] as const) {
    x.put(`papers/${name}/a.txt`, 'a');
    x.put(`papers/${name}/${inside}`, 'planted');
  }
  await x.addFolder(folder, 'write');
  for (const name of ['shop', 'old'])
    for (const args of [
      { op: 'move', from: join(folder, name), to: 'taken' },
      { op: 'move', from: join(folder, name), to: join(folder, 'other') },
      { op: 'trash', paths: [join(folder, name)] },
    ])
      refusedWith(await alone(x, 'files_write', args), 'policy_blocked', /holds something that no bot/);
  // Its name is open here and would be guarded there.
  x.put('papers/tools/gh/hosts.yml', 'planted');
  refusedWith(
    await alone(x, 'files_write', { op: 'move', from: join(folder, 'tools'), to: join(folder, '.config') }),
    'policy_blocked',
    /would get a guarded name/,
  );
  assert.deepEqual(readdirSync(folder).sort(), ['old', 'shop', 'tools']);
  assert.deepEqual(readdirSync(x.trash), []);
  assert.equal(x.p.cards('approval').length, 0);
});

test('relocate.guarded_name: a folder is held against the name by which the call gives its new place as well', async (t) => {
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  x.put('papers/pack/Firefox/a.txt', 'a');
  mkdirSync(join(folder, 'shelf'));
  symlinkSync('shelf', join(folder, 'Library'));
  symlinkSync('Library', join(folder, 'books'));
  await x.addFolder(folder, 'write');
  for (const to of ['Library/Application Support', 'books/Application Support'])
    refusedWith(
      await alone(x, 'files_write', { op: 'move', from: join(folder, 'pack'), to: join(folder, to) }),
      'policy_blocked',
      /would get a guarded name/,
    );
  assert.deepEqual(readdirSync(join(folder, 'shelf')), []);
  assert.ok(existsSync(join(folder, 'pack/Firefox/a.txt')));
});

test('relocate.guarded_later: what is guarded and comes into a folder after it was looked at goes nowhere either', async (t) => {
  t.after(() => watchFaults(null));
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  for (const name of ['copied', 'moved', 'trashed']) x.put(`papers/${name}/a.txt`, 'a');
  await x.addFolder(folder, 'write');
  const w = await x.p.atWork();
  const during = async (name: string, args: JsonObject): Promise<Called> => {
    let planned = 0;
    watchFaults((point) => {
      if (point !== 'relocate_planned') return;
      planned += 1;
      x.put(`papers/${name}/.env`, 'planted');
    });
    const c = await allowed(x, w, args);
    watchFaults(null);
    assert.equal(planned, 1, words(c));
    return c;
  };
  const copy = await during('copied', { op: 'move', from: join(folder, 'copied'), to: 'taken' });
  refusedWith(copy, 'policy_blocked', /holds something that no bot/);
  assert.ok(!existsSync(x.ws(w, 'taken')));
  const move = await during('moved', {
    ...{ op: 'move', from: join(folder, 'moved'), to: join(folder, 'other') },
  });
  refusedWith(move, 'policy_blocked', /holds something that no bot/);
  const trash = await during('trashed', { op: 'trash', paths: [join(folder, 'trashed')] });
  assert.match(words(trash), /holds something that no bot/);
  assert.deepEqual(readdirSync(folder).sort(), ['copied', 'moved', 'trashed']);
  assert.deepEqual(readdirSync(x.trash), []);
  await w.end();
});

test('relocate.guarded_way: a way that changes while it is copied or moved publishes nothing', async (t) => {
  t.after(() => watchFaults(null));
  const x = await coreTools(t);
  const papers = join(x.owner, 'papers');
  x.put('papers/a.txt', 'a');
  await x.addFolder(papers, 'write');
  const w = await x.p.atWork();
  await x.placed(w, 'a.txt', 'a', { origin: 'agent' });
  for (const [root, point] of [
    [x.ws(w), 'relocate_copied'],
    [papers, 'kept_after_row'],
  ] as const)
    for (const [n, [leads, code, why]] of (
      [
        // The same place, by a name under which a part of it is guarded.
        ['Library', 'policy_blocked', /would get a guarded name/],
        ['elsewhere', 'conflict', /leads elsewhere by now/],
      ] as const
    ).entries()) {
      const at = join(root, `${point}-${n}`);
      for (const name of ['shelf', 'elsewhere']) mkdirSync(join(at, name), { recursive: true });
      symlinkSync('shelf', join(at, 'Library'));
      symlinkSync('shelf', join(at, 'way'));
      const from = join(papers, `pack-${point}-${n}`);
      x.put(`papers/pack-${point}-${n}/Firefox/a.txt`, 'a');
      let changed = 0;
      watchFaults((now) => {
        if (now !== point) return;
        changed += 1;
        rmSync(join(at, 'way'));
        symlinkSync(leads, join(at, 'way'));
      });
      const c = await allowed(x, w, { op: 'move', from, to: join(at, 'way/Application Support') });
      watchFaults(null);
      const about = `${point}, ${leads}`;
      assert.equal(changed, 1, `${about}: ${words(c)}`);
      assert.deepEqual(readdirSync(join(at, 'shelf')), [], `published: ${about}`);
      assert.deepEqual(readdirSync(join(at, 'elsewhere')), [], about);
      refusedWith(c, code, why);
      assert.ok(existsSync(join(from, 'Firefox/a.txt')), about);
    }
  await w.end();
});

test('relocate.other_capitals: a way that leads to a folder with other capitals by then publishes nothing', async (t) => {
  t.after(() => watchFaults(null));
  const x = await coreTools(t);
  const papers = join(x.owner, 'papers');
  x.put('papers/a.txt', 'a');
  if (existsSync(join(x.owner, 'PAPERS'))) {
    t.skip(onLinux('this disk takes both names for one'));
    return;
  }
  await x.addFolder(papers, 'write');
  const w = await x.p.atWork();
  await x.placed(w, 'a.txt', 'a', { origin: 'agent' });
  for (const [root, point] of [
    [x.ws(w), 'relocate_copied'],
    [papers, 'kept_after_row'],
  ] as const) {
    const at = join(root, point);
    for (const name of ['shelf', 'Shelf']) mkdirSync(join(at, name), { recursive: true });
    symlinkSync('shelf', join(at, 'way'));
    const from = join(papers, `pack-${point}`);
    x.put(`papers/pack-${point}/a.txt`, 'a');
    let changed = 0;
    watchFaults((now) => {
      if (now !== point) return;
      changed += 1;
      rmSync(join(at, 'way'));
      symlinkSync('Shelf', join(at, 'way'));
    });
    const c = await allowed(x, w, { op: 'move', from, to: join(at, 'way/pack') });
    watchFaults(null);
    assert.equal(changed, 1, `${point}: ${words(c)}`);
    for (const name of ['shelf', 'Shelf'])
      assert.deepEqual(readdirSync(join(at, name)), [], `published in ${name}: ${point}`);
    refusedWith(c, 'conflict', /leads elsewhere by now/);
    assert.ok(existsSync(join(from, 'a.txt')), point);
  }
  await w.end();
});

test('trash: many files are a signature each time, and what the Trash refuses is where it was', async (t) => {
  const x = await coreTools(t);
  for (let i = 0; i < 25; i++) x.put(`papers/old/${i}.txt`, String(i));
  x.put('papers/one.txt', '1');
  const folder = join(x.owner, 'papers');
  await x.addFolder(folder, 'write');
  const w = await x.p.atWork();
  const few = await x.call(w, 'files_write', { op: 'trash', paths: [join(folder, 'one.txt')] });
  assert.equal(x.p.card(x.actionOf(few).id).body.floor, false);
  await x.answer(w, few, 'always');
  assert.equal(existsSync(join(folder, 'one.txt')), false);
  const many = await x.call(w, 'files_write', { op: 'trash', paths: [join(folder, 'old')] });
  // The term for this folder names no such reason. The card offers the one that does.
  const { floor, choices } = x.p.card(x.actionOf(many).id).body;
  assert.deepEqual([floor, choices], [false, ['once', 'always', 'deny']], 'the term does not cover it');
  assert.deepEqual(readdirSync(join(folder, 'old')).length, 25);
  x.p.decide(x.actionOf(many).id, 'deny');
  await rest();
  assert.deepEqual(readdirSync(join(folder, 'old')).length, 25);
});

test('trash: after a stop the files whose turn has not come stay, and the one on its way gets there', async (t) => {
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  const paths = ['a.txt', 'b.txt', 'c.txt'].map((name) => x.put(`papers/${name}`, name));
  await x.addFolder(folder, 'write');
  const w = await x.p.atWork();
  const c = await x.call(w, 'files_write', { op: 'trash', paths });
  const gone: string[] = [];
  x.beforeTrash = (real) => {
    gone.push(real);
    x.p.port('engine').cancel(w.run.id, 'owner');
    return Promise.resolve();
  };
  x.p.decide(x.actionOf(c).id, 'once');
  await x.executor.resume(w.ctx).catch(() => undefined);
  await rest();
  assert.deepEqual(gone, paths.slice(0, 1));
  assert.deepEqual(readdirSync(folder).sort(), ['b.txt', 'c.txt']);
  assert.equal(x.actionOf(c).state, 'confirmed', 'the receipt says what was done');
});

test('loss.moves: one destination in the Trash makes the whole batch count as a deletion', async (t) => {
  const x = await coreTools(t);
  const folder = join(x.owner, 'papers');
  const a = x.put('papers/a.txt', 'one');
  const b = x.put('papers/b.txt', 'two');
  await x.addFolder(folder, 'write');
  const tool =
    x.p
      .port('toolRegistry')
      .all()
      .find((y) => y.name === 'files_write') ?? assert.fail();
  const w = await x.p.atWork();
  const ctx: ToolContext = {
    ...{ runId: w.run.id, stepId: 'stp_none', threadId: w.run.threadId, bot: w.run.bot },
    ...{ space: w.run.space, attended: true, clock: x.p.clock, blobs: x.p.port('blobs'), key: 'act_none' },
    ...{ signal: new AbortController().signal, stopping: new AbortController().signal },
    ...{ progress: () => undefined, cards: {} as ToolContext['cards'], commit: () => assert.fail() },
  };
  for (const place of ['Archive', 'Trash']) {
    const pairs = [
      { from: a, to: join(folder, 'new.txt') },
      { from: b, to: join(folder, place, 'b.txt') },
    ];
    const facts = await tool.facts?.('move', { pairs }, ctx);
    assert.equal(facts?.deletes, place === 'Trash');
  }
});

for (const [name, over] of [
  ['a stop', { signal: new AbortController().signal, stopping: AbortSignal.abort() }],
  ['the end of its time', { signal: AbortSignal.abort(), stopping: new AbortController().signal }],
] as const)
  test(`files: a change of the owner’s files that ${name} meets before its one step is not made`, async (t) => {
    const x = await coreTools(t);
    const folder = join(x.owner, 'papers');
    const path = x.put('papers/a.txt', 'one');
    await x.addFolder(folder, 'write');
    const tool =
      x.p
        .port('toolRegistry')
        .all()
        .find((y) => y.name === 'files_write') ?? assert.fail();
    const w = await x.p.atWork();
    for (const args of [
      { op: 'write', path: join(folder, 'new.txt'), content: 'new' },
      {
        op: 'edit',
        path,
        edits: [{ find: 'one', replace: 'two' }],
        expectedSha256: sha256(Buffer.from('one')),
      },
      { op: 'move', from: path, to: join(folder, 'deep', 'b.txt') },
      { op: 'trash', paths: [path] },
    ]) {
      const { op, ...rest } = args;
      const ctx: ToolContext = {
        ...{ runId: w.run.id, stepId: 'stp_none', threadId: w.run.threadId, bot: w.run.bot },
        ...{
          space: w.run.space,
          attended: true,
          clock: x.p.clock,
          blobs: x.p.port('blobs'),
          key: 'act_none',
        },
        ...over,
        ...{ progress: () => undefined, cards: {} as ToolContext['cards'], commit: () => assert.fail() },
      };
      const { target, payload } = (await tool.facts?.(op, rest, ctx)) ?? assert.fail();
      const did = await tool
        .run(op, rest, { ...ctx, approved: { target, payload } })
        .catch((e: unknown) =>
          e instanceof EffectNotApplied ? { applied: false } : Promise.reject(e as Error),
        );
      assert.equal(did.applied, false, op);
      assert.deepEqual(readdirSync(folder), ['a.txt'], op);
      assert.equal(readFileSync(path, 'utf8'), 'one', op);
    }
  });

test('files: what cannot be read says so, and which way is left', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await x.placed(w, 'bill.pdf', '%PDF-1.7 …');
  await x.placed(w, 'note.m4a', 'sound');
  await x.placed(w, 'blob.bin', Buffer.from([0, 1, 2]));
  const PIXEL = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(20)]);
  await x.placed(w, 'pic.png', PIXEL);
  await x.placed(w, 'long.txt', `${'x'.repeat(200)}\n`.repeat(1000));

  // The part that listens is not in this lab.
  for (const [path, kind] of [
    ['bill.pdf', 'not_built'],
    ['note.m4a', 'needs_you'],
  ] as const) {
    const c = await x.call(w, 'files', { op: 'read', path });
    assert.deepEqual([c.code, c.unsupported?.kind], ['unsupported', kind], path);
  }
  refusedWith(await x.call(w, 'files', { op: 'read', path: 'blob.bin' }), 'invalid_argument', /no text/);
  refusedWith(await alone(x, 'files', { op: 'read', path: 'gone.txt' }), 'not_found', /nothing at/);
  refusedWith(await x.call(w, 'files', { op: 'list', path: 'long.txt' }), 'invalid_argument', /files\.read/);
  refusedWith(await alone(x, 'files', { op: 'read', path: '~/x' }), 'invalid_argument', /not expanded/);
  const picture = await x.call(w, 'files', { op: 'read', path: 'pic.png' });
  assert.deepEqual(picture.content[1], { type: 'image', blob: sha256(PIXEL), mediaType: 'image/png' });
  const kept = x.p.read((r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256(PIXEL)]));
  assert.equal(kept?.['refs'], 1, 'the step that shows it keeps it');

  await t.test('a long file is read in pages that fit, and no page is cut in its middle', async () => {
    const first = said(await x.call(w, 'files', { op: 'read', path: 'long.txt', limit: 2000 }));
    assert.equal(first['truncated'], true);
    const next = await x.call(w, 'files', {
      op: 'read',
      path: 'long.txt',
      offset: Number(first['endLine']) + 1,
    });
    assert.equal(said(next)['startLine'], Number(first['endLine']) + 1);
    assert.ok(!words(next).includes('left out'));
  });
});
