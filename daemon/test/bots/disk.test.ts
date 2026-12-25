import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { WorkFiles } from '../../src/bots/work-files.ts';
import { type HomeTest, homeStart } from '../support/home-start.ts';
import { gitIn } from '../support/real-git.ts';
import { codeIs } from '../support/temp-store.ts';

const SOUL = 'bots/ada/SOUL.md';
const NOTE = 'bots/ada/notes/one.md';
const real = { rename: fs.renameSync, link: fs.linkSync };

/** Runs `then` once, right before the disk moves a file to or from this place for the `nth` time. */
function before(t: TestContext, path: string, nth: number, then: () => void): () => boolean {
  let moves = 0;
  const count = (a: fs.PathLike, b: fs.PathLike): void => {
    if (![a, b].some((p) => String(p) === path) || ++moves !== nth) return;
    then();
  };
  fs.renameSync = (a, b) => (count(a, b), real.rename(a, b));
  fs.linkSync = (a, b) => (count(a, b), real.link(a, b));
  syncBuiltinESMExports();
  t.after(put);
  return () => {
    put();
    return moves >= nth;
  };
}
function put(): void {
  [fs.renameSync, fs.linkSync] = [real.rename, real.link];
  syncBuiltinESMExports();
}
const onDisk = (h: HomeTest, path: string): string | null =>
  existsSync(join(h.root, path)) ? readFileSync(join(h.root, path), 'utf8') : null;

/** An edit as most editors make it: a new file in the place of the old one, or the same file written over. */
const ways: Record<string, (path: string, text: string) => void> = {
  'a new file': (path, text) => {
    writeFileSync(`${path}.tmp`, text);
    real.rename(`${path}.tmp`, path);
  },
  'the same file': (path, text) => writeFileSync(path, text),
};

for (const [way, write] of Object.entries(ways))
  for (const change of ['edit', 'remove'] as const)
    test(`home.no_lost_edit: ${way}, written while ours comes, ${change}`, async (t) => {
      let reached = 0;
      for (const nth of [1, 2]) {
        const h = homeStart(t);
        await h.edit({ path: SOUL, text: 'old\n' }, { path: NOTE, text: 'note\n' });
        const wasReached = before(t, join(h.root, SOUL), nth, () => write(join(h.root, SOUL), 'the owner\n'));
        await h.edit({ path: SOUL, text: change === 'edit' ? 'ours\n' : null });
        if (!wasReached()) continue;
        reached++;
        assert.equal(await h.home.read(SOUL), change === 'edit' ? 'ours\n' : null);
        assert.deepEqual(
          h
            .again()
            .outside()
            .edits.map((e) => [e.path, e.text]),
          [[SOUL, 'the owner\n']],
          `at move ${nth}`,
        );
      }
      assert.ok(reached > 0);
    });

test('home.no_lost_edit: an editor that still holds the old file writes into it', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'old\n' });
  const held = fs.openSync(join(h.root, SOUL), 'r+');
  t.after(() => fs.closeSync(held));
  await h.edit({ path: SOUL, text: 'ours\n' });
  fs.writeSync(held, 'the owner wrote more\n', 0);
  assert.equal(onDisk(h, SOUL), 'ours\n');
  assert.deepEqual(await h.home.outsideEdits(), [{ path: SOUL, text: 'the owner wrote more\n', kept: true }]);
  assert.equal(gitIn(h.root, 'status', '--porcelain'), '');
});

test('home.no_lost_edit: putting a file back takes nothing newer away', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'old\n' });
  writeFileSync(join(h.root, SOUL), 'seen\n');
  before(t, join(h.root, SOUL), 1, () => writeFileSync(join(h.root, SOUL), 'newer\n'));
  h.home.putBack(SOUL, 'seen\n');
  put();
  assert.deepEqual(await h.home.outsideEdits(), [{ path: SOUL, text: 'newer\n' }]);
});

test('home.replaced_files_go: the copy of a file nobody wrote to goes at the next look', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'old\n' }, { path: NOTE, text: 'x\n' });
  await h.edit({ path: SOUL, text: 'new\n' });
  assert.deepEqual(await h.home.outsideEdits(), []);
  const left = (): string[] => fs.readdirSync(h.root).filter((n) => n.startsWith('.xinu-'));
  assert.deepEqual(left(), []);
  await h.edit({ path: NOTE, text: 'the pomegranate\n' });
  await h.edit({ path: NOTE, text: 'gone\n' });
  await h.home.rebuildHistory((_, __, text) => text.replaceAll('pomegranate', 'fruit'));
  assert.deepEqual(left(), [], 'a purge leaves no copy');
});

test('home.damaged_object_is_written_anew', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: SOUL, text: 'first\n' });
  const oid = gitIn(h.root, 'rev-parse', `main:${SOUL}`);
  await h.edit({ path: SOUL, text: 'second\n' });
  const path = join(h.root, '.git/objects', oid.slice(0, 2), oid.slice(2));
  for (const bad of ['', 'no object', readFileSync(path).subarray(0, 9)]) {
    rmSync(path);
    writeFileSync(path, bad);
    await h.edit({ path: SOUL, text: 'first\n' });
    assert.equal(await h.home.read(SOUL), 'first\n');
    assert.equal(gitIn(h.root, 'fsck', '--strict'), '');
    await h.edit({ path: SOUL, text: 'second\n' });
  }
});

test('home.file_and_folder: neither takes the place of the other', async (t) => {
  const h = homeStart(t);
  const at = 'skills/invoices';
  await h.edit(
    { path: `${at}/SKILL.md`, text: 's' },
    { path: `${at}/a`, text: '1' },
    { path: `${at}/b/c`, text: '2' },
  );
  const refused = (...files: { path: string; text: string | null }[]): Promise<void> =>
    assert.rejects(h.edit(...files), codeIs('conflict'));
  await refused({ path: `${at}/a/x`, text: 'x' });
  await refused({ path: `${at}/b`, text: 'x' });
  await refused({ path: `${at}/n`, text: 'x' }, { path: `${at}/n/m`, text: 'x' });
  await refused({ path: `${at}/a`, text: null }, { path: `${at}/a/x`, text: 'x' });
  await refused({ path: `${at}/A/x`, text: 'x' });
  assert.deepEqual([await h.home.read(`${at}/a`), await h.home.read(`${at}/b/c`)], ['1', '2']);
  // One after the other is an ordinary change.
  await h.edit({ path: `${at}/a`, text: null });
  await h.edit({ path: `${at}/a/x`, text: 'x' });
  assert.equal(onDisk(h, `${at}/a/x`), 'x');
});

test('home.outside_edits: a commit by hand is told apart from the files', async (t) => {
  const h = homeStart(t);
  await h.edit({ path: NOTE, text: 'note\n' });
  writeFileSync(join(h.root, NOTE), 'by hand\n');
  gitIn(h.root, 'commit', '--quiet', '-a', '-m', 'mine');
  writeFileSync(join(h.root, NOTE), 'note\n');
  assert.deepEqual(await h.home.outsideEdits(), [{ path: NOTE, text: 'by hand\n', kept: true }]);
});

test('home.replaced_files_go: nothing behind a link that stands among the copies is taken for one (OA-2)', (t) => {
  const h = homeStart(t);
  const outside = join(h.root, '..', `${basename(h.root)}-outside`);
  mkdirSync(join(outside, 'deep'), { recursive: true });
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'deep', 'will.txt'), 'x');
  const place = join(h.root, '.xinu-replaced', `${'0'.repeat(40)}.${'1'.repeat(40)}`);
  mkdirSync(place, { recursive: true });
  symlinkSync(outside, join(place, 'link'));
  assert.deepEqual(
    new WorkFiles(h.root).replaced().map((r) => r.path),
    ['link'],
  );
});
