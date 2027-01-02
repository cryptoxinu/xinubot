import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Home } from '../../src/bots/home-repo.ts';
import { headOf } from '../../src/bots/home-log.ts';
import { faultPoints } from '../../src/engine/fault.ts';
import { idMaker } from '../../src/ids.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { inLanes } from '../support/fault-harness.ts';
import { gitIn } from '../support/real-git.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';

const CHILD = join(import.meta.dirname, '../support/home-child.ts');

async function run(root: string, what: string, fault?: string): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  env['NODE_COMPILE_CACHE'] ??= join(dirname(dirname(root)), 'compiled');
  delete env['NODE_TEST_CONTEXT'];
  delete env['XINU_FAULT'];
  if (fault !== undefined) env['XINU_FAULT'] = fault;
  const p = spawn(process.execPath, [CHILD, root, what], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  p.stderr.on('data', (d) => (errors += String(d)));
  await once(p, 'close');
  if (p.signalCode === 'SIGKILL') return true;
  assert.equal(p.exitCode, 0, errors);
  return false;
}

/** The state after a kill, as the next process finds it: the old or the new one, whole, and no edit from outside. */
async function look(t: TestContext, root: string): Promise<{ soul: string | null; isNew: boolean }> {
  const s = tempStore(t, { dir: dataDir(root) });
  const home = new Home({
    ...{ store: () => s.store, clock: s.clock, newId: idMaker(s.clock) },
    ...{ root: join(root, 'home'), room: () => true },
  });
  assert.deepEqual(home.outside(), { edits: [], unusable: [], branch: null });
  const head = s.store.readTx(headOf);
  const folder = join(root, 'home');
  assert.equal(gitIn(folder, 'rev-parse', 'main'), head);
  assert.equal(gitIn(folder, 'status', '--porcelain'), '');
  assert.ok(!readdirSync(folder).some((n) => n.startsWith('.git.')), 'nothing is left beside the repository');
  const soul = await home.read('bots/ada/SOUL.md');
  assert.equal(readFileSync(join(folder, 'bots/ada/SOUL.md'), 'utf8'), soul);
  const isNew = existsSync(join(folder, 'bots/ada/notes/two.md'));
  assert.notEqual(isNew, existsSync(join(folder, 'bots/ada/notes/one.md')));
  s.close();
  return { soul, isNew };
}

const KILLS: [string, string, number][] = [
  ...faultPoints()
    .filter((p) => p.startsWith('home_'))
    .map((p): [string, string, number] => ['commit', p, 1]),
  ...[2, 3].map((n): [string, string, number] => ['commit', 'home_file', n]),
  ...faultPoints()
    .filter((p) => p.startsWith('rewrite_'))
    .map((p): [string, string, number] => ['rewrite', p, 1]),
  ['rewrite', 'home_file', 1],
];

test('home.crash_matrix', async (t) => {
  assert.ok(KILLS.length >= 14);
  const first = tempRoot(t);
  assert.equal(await run(first, 'first'), false);
  let forward = 0;
  await inLanes(4, KILLS, async ([what, point, count]) => {
    const root = join(dirname(first), `${what}-${point}-${count}`, 'data');
    cpSync(first, root, { recursive: true });
    const name = `${what} ${point}:${count}`;
    assert.equal(await run(root, what, `${point}:${count}`), true, `${name} was not reached`);
    const { soul, isNew } = await look(t, root).catch((e: unknown) => {
      throw new Error(name, { cause: e });
    });
    if (what === 'commit') {
      assert.equal(soul, `soul ${isNew ? 'new' : 'old'} pomegranate\n`, name);
      // From the commit of the database on it is the new state.
      assert.equal(isNew, !['home_objects', 'home_recorded'].includes(point), name);
      forward += Number(isNew);
    } else {
      const done = !['rewrite_objects', 'rewrite_recorded'].includes(point);
      assert.equal(soul, `soul old ${done ? 'fruit' : 'pomegranate'}\n`, name);
      // Calling it again finishes the work, and nothing of the old text is left in any object.
      assert.equal(await run(root, 'rewrite'), false);
      await look(t, root);
      const objects = gitIn(join(root, 'home'), 'cat-file', '--batch-all-objects', '--batch');
      assert.ok(!objects.includes('pomegranate') && objects.includes('fruit'), name);
    }
  });
  assert.ok(forward > 0);
});

/** Whether some name leads to a commit with the second subject whose parent has the first one. Git lists by date. */
function hasInTurn(home: string, first: string, second: string): boolean {
  const all = gitIn(home, 'log', '--all', '--format=%H|%P|%s')
    .split('\n')
    .map((l) => l.split('|'));
  const subjects = new Map(all.map(([oid = '', , subject = '']) => [oid, subject]));
  return all.some(([, parent = '', subject]) => subject === second && subjects.get(parent) === first);
}

test('home.rewrite_cut_off: wherever it stops, the work of the owner is there afterwards', async (t) => {
  const first = tempRoot(t);
  assert.equal(await run(first, 'first'), false);
  const folder = join(first, 'home');
  gitIn(folder, 'config', 'alias.last', 'log -1');
  for (const text of ['mine\n', 'mine again\n']) {
    writeFileSync(join(folder, 'bots/ada/SOUL.md'), text);
    gitIn(folder, 'commit', '-qam', text.trim());
  }
  const points = faultPoints().filter((p) => p.startsWith('rewrite_'));
  await inLanes(4, points, async (point) => {
    const root = join(dirname(first), `owner-${point}`, 'data');
    cpSync(first, root, { recursive: true });
    const home = join(root, 'home');
    assert.equal(await run(root, 'rewrite', `${point}:1`), true, `${point} was not reached`);
    // While nothing runs, the owner makes a branch in whatever repository stands there.
    const isThere = existsSync(join(home, '.git'));
    if (isThere) {
      gitIn(home, 'checkout', '-qb', 'idea');
      gitIn(home, 'commit', '-q', '--allow-empty', '-m', 'an idea');
    }
    const idea = isThere ? gitIn(home, 'rev-parse', 'idea') : '';
    const s = tempStore(t, { dir: dataDir(root) });
    const again = new Home({
      ...{ store: () => s.store, clock: s.clock, newId: idMaker(s.clock) },
      ...{ root: home, room: () => true },
    });
    const { edits } = again.outside();
    assert.deepEqual(
      edits.map((e) => [e.path, e.text]),
      [['bots/ada/SOUL.md', 'mine again\n']],
      point,
    );
    again.takeBranch();
    assert.equal(gitIn(home, 'rev-parse', 'main'), s.store.readTx(headOf), point);
    assert.equal(gitIn(home, 'config', 'alias.last'), 'log -1', point);
    assert.ok(hasInTurn(home, 'mine', 'mine again'), point);
    if (isThere) assert.equal(gitIn(home, 'rev-parse', 'idea'), idea, point);
    assert.equal(gitIn(home, 'fsck', '--strict'), '', point);
    assert.ok(!readdirSync(home).some((n) => n.startsWith('.git.')), point);
    s.close();
  });
});
