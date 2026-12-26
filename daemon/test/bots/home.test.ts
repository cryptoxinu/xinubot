import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readCommit } from '../../src/bots/git/commits.ts';
import { Objects } from '../../src/bots/git/objects.ts';
import { headOf } from '../../src/bots/home-log.ts';
import { type Actor, Home, type HomeChange, importInto } from '../../src/bots/home-repo.ts';
import { type HomeTest, OWNER, homeStart } from '../support/home-start.ts';
import { gitIn } from '../support/real-git.ts';
import { codeIs, fake, randomFrom } from '../support/temp-store.ts';

const SOUL = 'bots/ada/SOUL.md';
const NOTE = 'bots/ada/notes/one.md';
const onDisk = (h: HomeTest, path: string): string => readFileSync(join(h.root, path), 'utf8');

test('home.commit_per_change', async (t) => {
  const h = homeStart(t);
  const actors: [Actor, HomeChange['origin']][] = [
    [OWNER, 'owner'],
    [{ kind: 'bot', bot: 'ada', runId: h.newId('run') }, 'agent'],
    [{ kind: 'system', job: 'seed' }, 'system'],
  ];
  const texts = new Map<string, string>();
  for (let i = 0; i < 20; i++) {
    const [actor, origin] = actors[i % 3] ?? [OWNER, 'owner'];
    const paths = i % 4 === 0 ? [SOUL, NOTE] : [[SOUL, NOTE, 'spaces/work/SPACE.md'][i % 3] ?? SOUL];
    const files = paths.map((path) => ({ path, text: `secretword ${i} in ${path}\n` }));
    for (const f of files) texts.set(f.path, f.text);
    const more = i % 5 === 0 ? { proposalId: h.newId('prp'), reverts: h.newId('prp').slice(4) } : {};
    await h.clock.advance(1000);
    const info = await h.home.commit({ verb: 'edit', files, actor, origin, ...more });
    assert.deepEqual(info.paths, [...paths].sort());
  }
  assert.equal(gitIn(h.root, 'rev-list', '--count', 'main'), '20');
  const messages = gitIn(h.root, 'log', '--format=%an <%ae> %cn%n%B', 'main');
  assert.ok(!messages.includes('secretword'));
  const n = (form: RegExp): number => messages.match(form)?.length ?? 0;
  assert.deepEqual(
    [/^Xinu-Change: [0-9A-Z]{26}$/gm, /^Xinu-Actor: (owner|bot|system):\S+$/gm, /^Xinu-Origin: \w+$/gm].map(
      n,
    ),
    [20, 20, 20],
  );
  assert.deepEqual([/^Xinu-Run: run_/gm, /^Xinu-Proposal: prp_/gm, /^Xinu-Reverts: /gm].map(n), [7, 4, 4]);
  assert.equal(n(/^Xinu Bot <xinu-bot@localhost> Xinu Bot$/gm), 20);
  assert.equal(n(/^edit\((ada|work)\): [12] files?$/gm), 20);
  assert.equal(
    h.store.readEvents({ after: 0, limit: 100 }).filter((e) => e.type === 'home.changed').length,
    20,
  );
  for (const [path, text] of texts) {
    assert.equal(onDisk(h, path), text);
    assert.equal(await h.home.read(path), text);
  }
  assert.equal(gitIn(h.root, 'status', '--porcelain'), '');
  assert.equal(gitIn(h.root, 'fsck', '--strict'), '');
  assert.equal((await h.home.history(NOTE, 3)).length, 3);
  assert.equal((await h.home.history('bots/ada', 100)).length, 15);
  assert.ok(!existsSync(join(h.root, '.git/logs')) && !existsSync(join(h.root, '.git/hooks')));
});

test('home.what_is_refused', async (t) => {
  let room = true;
  const h = homeStart(t, { room: () => room });
  h.home.addCheck('bots/*/notes/*.md', (path, text) =>
    text.includes('bad') ? { ok: false, reason: `${path} is bad` } : { ok: true },
  );
  await h.edit({ path: NOTE, text: 'x' });
  const refused = (code: string, path: string, text: string | null = 'x'): Promise<void> =>
    assert.rejects(h.edit({ path, text }), codeIs(code), path);
  for (const path of ['../x.md', '/etc/x', 'bots/../x', 'bots/ada/../../x', '.git/config', 'bots/ada/.x', ''])
    await refused('invalid_argument', path);
  for (const path of [
    'bots/ada/skills/a/.git/hooks/x',
    'rules/rules.yaml',
    'bots/ada/other.txt',
    'bots/Ada/SOUL.md',
  ])
    await refused('invalid_argument', path);
  await refused('invalid_argument', NOTE, 'bad');
  await refused('invalid_argument', NOTE, 'a\0b');
  await refused('invalid_argument', NOTE, 'a\ud800');
  await refused('conflict', 'bots/ada/notes/ONE.md');
  await refused('not_found', 'bots/ada/notes/two.md', null);
  await assert.rejects(
    h.edit({ path: NOTE, text: '1' }, { path: NOTE, text: '2' }),
    codeIs('invalid_argument'),
  );
  await h.edit({ path: SOUL, text: '😀'.repeat(2000) });
  await refused('invalid_argument', SOUL, '😀'.repeat(2001));
  room = false;
  await refused('disk_low', NOTE, 'more');
  await h.home.commit({ verb: 'remove', files: [{ path: NOTE, text: null }], actor: OWNER, origin: 'owner' });
  assert.ok(!existsSync(join(h.root, 'bots/ada/notes')));
  assert.equal(gitIn(h.root, 'rev-list', '--count', 'main'), '3');
});

test('home.taught_task: the owner changes a skill with no proposal, and its JSON files are checked', async (t) => {
  const h = homeStart(t);
  const seen: string[] = [];
  const isJson = (path: string, text: string): { ok: true } | { ok: false; reason: string } => {
    seen.push(path);
    return text.startsWith('{') ? { ok: true } : { ok: false, reason: `${path} is no JSON` };
  };
  h.home.addCheck('**/skills/*/task.json', isJson);
  h.home.addCheck('**/skills/*/sites/*.json', isJson);
  for (const at of ['skills/invoices', 'bots/ada/skills/invoices']) {
    const files = ['task.json', 'sites/shop.json'].map((name) => ({ path: `${at}/${name}`, text: '{}\n' }));
    const info = await h.edit(...files, { path: `${at}/SKILL.md`, text: 'How.\n' });
    assert.equal(info.paths.length, 3);
    for (const { path } of files)
      await assert.rejects(h.edit({ path, text: 'no' }), codeIs('invalid_argument'), path);
  }
  assert.equal(seen.length, 8);
  const message = gitIn(h.root, 'log', '-1', '--format=%B', 'main');
  assert.match(message, /^Xinu-Actor: owner:/m);
  assert.doesNotMatch(message, /Xinu-Proposal/);
});

test('home.part_of_a_transaction', (t) => {
  const h = homeStart(t);
  const change: HomeChange = {
    verb: 'edit',
    files: [{ path: NOTE, text: 'x' }],
    actor: OWNER,
    origin: 'owner',
  };
  assert.throws(() =>
    h.store.tx((tx) => {
      h.home.commitIn(tx, change);
      throw new Error('the rest failed');
    }),
  );
  assert.equal(
    h.store.readTx((r) => h.home.view(r)),
    null,
  );
  const secret = fake('sk-ant-api03-', 95);
  const info = h.store.tx((tx) => {
    h.home.commitIn(tx, change);
    return h.home.commitIn(tx, { ...change, files: [{ path: NOTE, text: `my key ${secret}` }] });
  });
  h.home.show();
  assert.ok(!onDisk(h, NOTE).includes(secret) && onDisk(h, NOTE).startsWith('my key '));
  // The same text again is no change.
  const again = h.store.tx((tx) =>
    h.home.commitIn(tx, { ...change, files: [{ path: NOTE, text: onDisk(h, NOTE) }] }),
  );
  assert.deepEqual([again.commit, again.paths], [info.commit, []]);
});

test('bot.revert_identical', async (t) => {
  const h = homeStart(t);
  const random = randomFrom(5);
  const lines = (): string => Array.from({ length: 5 + random(20) }, () => `line ${random(1000)}\n`).join('');
  const paths = [SOUL, NOTE, 'bots/ada/notes/two.md', 'bots/ada/notes/three.md'];
  await h.edit(...paths.slice(0, 3).map((path) => ({ path, text: lines() })));
  const objects = new Objects(join(h.root, '.git/objects'));
  const tree = (): string => readCommit(objects, h.store.readTx(headOf) ?? '').tree;
  for (let i = 0; i < 50; i++) {
    const before = tree();
    const some = paths.filter(() => random(2) === 0);
    const files = [];
    for (const path of some.length > 0 ? some : [SOUL]) {
      const old = await h.home.read(path);
      files.push({ path, text: old !== null && random(3) === 0 ? null : lines() });
    }
    const { commit, changeId } = await h.edit(...files);
    const back = await h.home.revert(random(2) === 0 ? commit : changeId, OWNER);
    assert.equal(tree(), before, `edit ${i}`);
    if (i % 2 === 0) await h.home.revert(back.changeId, OWNER);
  }
  // A later change elsewhere in the file stays; one on the same lines is a conflict and changes nothing.
  const text = 'a\nb\nc\nd\ne\nf\ng\n';
  await h.edit({ path: SOUL, text });
  const first = await h.edit({ path: SOUL, text: text.replace('b', 'B') });
  await h.edit({ path: SOUL, text: text.replace('b', 'B').replace('f', 'F') });
  await h.home.revert(first.changeId, OWNER);
  assert.equal(await h.home.read(SOUL), text.replace('f', 'F'));
  await assert.rejects(h.home.revert(first.changeId, OWNER), codeIs('conflict'));
  const second = await h.edit({ path: SOUL, text: text.replace('c', 'C') });
  await h.edit({ path: SOUL, text: text.replace('c', 'X') });
  const now = tree();
  await assert.rejects(h.home.revert(second.changeId, OWNER), codeIs('conflict'));
  await assert.rejects(h.home.revert('0'.repeat(40), OWNER), codeIs('not_found'));
  assert.equal(tree(), now);
});

test('home.outside_edits', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'soul\n' }, { path: NOTE, text: 'note\n' });
  assert.deepEqual(await h.home.outsideEdits(), []);
  appendFileSync(join(h.root, SOUL), 'and be bold\n');
  rmSync(join(h.root, NOTE));
  mkdirSync(join(h.root, 'bots/eve'), { recursive: true });
  writeFileSync(join(h.root, 'bots/eve/SOUL.md'), 'hello');
  symlinkSync('/etc/hosts', join(h.root, 'bots/eve/corrections.md'));
  writeFileSync(join(h.root, '.git/.x'), '');
  writeFileSync(join(h.root, 'bots/.DS_Store'), 'x');
  const found = h.home.outside();
  assert.deepEqual(
    found.edits.sort((a, b) => a.path.localeCompare(b.path)),
    [
      { path: NOTE, text: null },
      { path: SOUL, text: 'soul\nand be bold\n' },
      { path: 'bots/eve/SOUL.md', text: 'hello' },
    ],
  );
  assert.deepEqual(found.unusable, ['bots/eve/corrections.md']);
  // None of it is in force, and a change of ours beside it leaves it alone.
  assert.equal(await h.home.read(SOUL), 'soul\n');
  await h.edit({ path: SOUL, text: 'soul two\n' });
  assert.equal(onDisk(h, SOUL), 'soul\nand be bold\n');
  h.home.putBack(SOUL, 'soul\nand be bold\n');
  h.home.putBack(NOTE, null);
  h.home.putBack('bots/eve/SOUL.md', 'something else');
  assert.deepEqual(
    [onDisk(h, SOUL), onDisk(h, NOTE), onDisk(h, 'bots/eve/SOUL.md')],
    ['soul two\n', 'note\n', 'hello'],
  );
  h.home.putBack('bots/eve/SOUL.md', 'hello');
  rmSync(join(h.root, 'bots/eve'), { recursive: true });
  // A commit by hand, whose files were then put back.
  writeFileSync(join(h.root, NOTE), 'by hand\n');
  gitIn(h.root, 'commit', '--quiet', '-a', '-m', 'mine');
  writeFileSync(join(h.root, NOTE), 'note\n');
  const hand = h.home.outside();
  assert.deepEqual(hand.edits, [{ path: NOTE, text: 'by hand\n', kept: true }]);
  assert.equal(await h.home.read(NOTE), 'note\n');
  h.home.takeBranch();
  h.home.forget(hand.edits);
  assert.deepEqual(h.home.outside(), { edits: [], unusable: [], branch: null });
  assert.equal(gitIn(h.root, 'status', '--porcelain'), '');
  gitIn(h.root, 'remote', 'add', 'origin', 'https://git.example/x');
  assert.equal(h.home.hasRemote(), true);
});

test('home.rebuild_history', async (t) => {
  const h = homeStart(t);
  const word = 'pomegranate';
  await h.edit({ path: SOUL, text: 'soul\n' }, { path: NOTE, text: `a\nthe ${word}\n` });
  const edit = await h.edit({ path: NOTE, text: `a\nthe ${word}\nmore\n` });
  const other = await h.edit({ path: SOUL, text: 'soul two\n' });
  await h.edit({ path: 'bots/ada/notes/two.md', text: `only ${word}` });
  gitIn(h.root, 'gc', '--quiet');
  const seen: string[] = [];
  for await (const v of h.home.versions(NOTE)) seen.push(v.text);
  assert.equal(seen.length, 2);
  const tombstone = h.newId('tmb');
  const during: Promise<unknown>[] = [];
  const result = await h.home.rebuildHistory(
    (path, _, text) => {
      if (during.length === 0) during.push(h.edit({ path: SOUL, text: `soul three, ${word}\n` }));
      return path.endsWith('two.md') ? null : text.replaceAll(word, 'fruit');
    },
    (tx, r) => {
      tx.prepare(
        `INSERT INTO tombstones (id, kind, match, reason, mode, created_at) VALUES (?, 'text', '{}', 'r', 'purge', 0)`,
      ).run([tombstone]);
      const put = tx.prepare('INSERT INTO commit_map VALUES (?, ?, ?, 0)');
      for (const { oldCommit, newCommit } of r.map) put.run([oldCommit, newCommit, tombstone]);
    },
  );
  await Promise.all(during);
  assert.equal(result.map.length, 5);
  assert.equal(result.removedBlobs.length, 4);
  assert.equal(gitIn(h.root, 'fsck', '--strict', '--unreachable', '--dangling'), '');
  const names = gitIn(h.root, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n');
  for (const name of names) assert.ok(!gitIn(h.root, 'cat-file', '-p', name).includes(word));
  assert.ok(!readdirSync(h.root).some((n) => n.startsWith('.git.')));
  assert.equal(onDisk(h, NOTE), 'a\nthe fruit\nmore\n');
  assert.equal(onDisk(h, SOUL), 'soul three, fruit\n');
  assert.ok(!existsSync(join(h.root, 'bots/ada/notes/two.md')));
  assert.deepEqual(await h.home.outsideEdits(), []);
  // Old ids still lead to the change.
  await h.again().revert(edit.commit, OWNER);
  assert.equal(await h.home.read(NOTE), 'a\nthe fruit\n');
  assert.equal(
    (await h.home.history(SOUL, 9)).some((c) => c.changeId === other.changeId),
    true,
  );
  assert.deepEqual((await h.home.rebuildHistory((_, __, text) => text)).map, []);
});

test('home.pack_round_trip', async (t) => {
  const [a, b] = [homeStart(t), homeStart(t)];
  for (let i = 0; i < 6; i++)
    await a.edit({ path: NOTE, text: `n ${i}\n`.repeat(i + 1) }, { path: SOUL, text: `${i}` });
  const { commit } = await a.edit({ path: 'spaces/work/SPACE.md', text: 'work' });
  await a.edit({ path: SOUL, text: 'after the backup' });
  const pack = await a.home.exportAt(commit);
  await importInto(b.root, pack, commit);
  assert.equal(gitIn(b.root, 'rev-parse', 'main'), commit);
  assert.equal(gitIn(b.root, 'rev-parse', 'main^{tree}'), gitIn(a.root, 'rev-parse', `${commit}^{tree}`));
  assert.equal(gitIn(b.root, 'status', '--porcelain'), '');
  assert.equal(gitIn(b.root, 'fsck', '--strict', '--dangling'), '');
  await importInto(b.root, pack, commit);
  await assert.rejects(importInto(b.root, pack, 'f'.repeat(40)), codeIs('conflict'));
  await assert.rejects(importInto(join(b.root, 'x'), pack, 'f'.repeat(40)), codeIs('tool_failed'));
  await assert.rejects(a.home.exportAt('f'.repeat(40)), codeIs('not_found'));
  assert.ok(
    new Home({ store: () => b.store, clock: b.clock, newId: b.newId, root: b.root, room: () => true }),
  );
});

test('home.pack_round_trip: what the owner made by hand travels under its names, and git reads the bundle', async (t) => {
  const [a, b, c] = [homeStart(t), homeStart(t), homeStart(t)];
  const { commit } = await a.edit({ path: NOTE, text: 'ours\n' });
  // Two lines of work and their merge, which stands in no branch.
  const git = (...args: string[]): string => gitIn(a.root, ...args);
  git('checkout', '-q', '--detach');
  const made = (text: string, path = NOTE): string => {
    writeFileSync(join(a.root, path), text);
    git('add', '--', path);
    git('commit', '-qm', text.trim());
    return git('rev-parse', 'HEAD');
  };
  const one = made('one\n');
  git('checkout', '-q', commit);
  const two = made('two\n', SOUL);
  git('merge', '-q', '--no-edit', one);
  const merge = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  git('update-ref', `refs/xinu/kept/${merge}`, merge);
  git('update-ref', `refs/xinu/done/${two}`, two);
  // One whose commit is gone: git cannot read it either, and it ends no backup.
  const nowhere = 'e'.repeat(40);
  writeFileSync(join(a.root, '.git/refs/xinu/kept', nowhere), `${nowhere}\n`);

  const bundle = await a.home.exportAt(commit);
  await importInto(b.root, bundle, commit);
  const names = gitIn(b.root, 'for-each-ref', '--format=%(refname) %(objectname)');
  assert.deepEqual(names.split('\n'), [
    `refs/heads/main ${commit}`,
    `refs/xinu/done/${two} ${two}`,
    `refs/xinu/kept/${merge} ${merge}`,
  ]);
  assert.equal(gitIn(b.root, 'fsck', '--strict', '--no-dangling'), '');
  assert.equal(gitIn(b.root, 'show', `${merge}:${NOTE}`), 'one');
  assert.equal(gitIn(b.root, 'status', '--porcelain'), '');
  const file = join(dirname(b.root), 'home.bundle');
  writeFileSync(file, bundle);
  assert.match(gitIn(b.root, 'bundle', 'verify', file), /complete history/);

  // A set of before has the pack alone.
  const end = Buffer.from(bundle).indexOf('\n\n');
  await importInto(c.root, bundle.subarray(end + 2), commit);
  assert.equal(gitIn(c.root, 'rev-parse', 'main'), commit);
  // A name that is none of ours, or a branch at another commit, is no bundle of ours.
  const text = Buffer.from(bundle).toString('latin1');
  for (const other of [
    text.replace('refs/xinu/done/', 'refs/xinu/else/'),
    text.replace(`${commit} refs/heads/main`, `${two} refs/heads/main`),
  ])
    await assert.rejects(
      importInto(join(c.root, 'x'), Buffer.from(other, 'latin1'), commit),
      codeIs('tool_failed'),
    );
});
