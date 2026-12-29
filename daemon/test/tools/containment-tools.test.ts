import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Json, JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import { treeDigest } from '../../src/tools/files/tree.ts';
import { UNFINISHED, canary } from '../../src/tools/shell/canary.ts';
import type { Reach } from '../../src/tools/shell/profile.ts';
import type { Job, MacSandbox } from '../../src/tools/shell/runner.ts';
import { isSensitive } from '../../src/tools/paths/sensitive.ts';
import { type CoreTools, below, coreTools, refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const run = (x: CoreTools, w: AtWork, command: string, more: JsonObject = {}): Promise<Called> =>
  x.call(w, 'shell', { op: 'run', command, ...more });

test('containment.other_space_in_a_mount', ON_MAC, async (t) => {
  const x = await coreTools(t);
  x.put('all/plan.txt', 'work words\n');
  const inner = x.put('all/home/diary.txt', 'home words\n');
  const all = join(x.owner, 'all');
  const id = await x.addFolder(all, 'read', { space: 'work' });
  await x.addFolder(join(all, 'home'), 'read', { space: 'personal', label: 'Home' });
  const w = await x.p.atWork();
  refusedWith(await x.call(w, 'files', { op: 'read', path: inner }), 'policy_blocked', /another space/);
  const r = await run(x, w, `cat '${all}/plan.txt' '${inner}'`, { folders: [id] });
  assert.match(below(r), /work words/);
  assert.doesNotMatch(below(r), /home words/);
});

test('containment.labels_of_a_copy', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const labels = { ...NO_LABELS, private: true, untrusted: true, privateSources: ['folder:fld_decoy'] };
  await x.placed(w, 'given.txt', 'private words\n', { labels });
  const r = await run(x, w, 'cp given.txt copy.txt');
  assert.equal(said(r)['exitCode'], 0, words(r));
  const copy = x.p.port('workspace').labelsOf(w.run.id, 'files/copy.txt').labels;
  assert.deepEqual([copy.private, copy.privateSources], [true, ['folder:fld_decoy']]);
});

for (const [name, command] of [
  ['file', 'mv got.sh mine.sh; for f in mine.sh; do bash "$f"; done; cp mine.sh again.sh; echo end'],
  ['folder', 'mv in out; for f in out/*.sh; do bash "$f"; done; cp out/got.sh again.sh; echo end'],
] as const)
  test(`containment.renamed_before_it_runs.${name}`, ON_MAC, async (t) => {
    const x = await coreTools(t);
    const w = await x.p.atWork();
    await x.placed(w, name === 'file' ? 'got.sh' : 'in/got.sh', 'echo planted > ran.txt\n');
    const r = await run(x, w, command);
    assert.match(below(r), /end\n$/, words(r));
    const origin = existsSync(x.ws(w, 'again.sh'))
      ? x.p.port('workspace').labelsOf(w.run.id, 'files/again.sh').origin
      : 'none';
    assert.deepEqual([existsSync(x.ws(w, 'ran.txt')), origin === 'agent'], [false, false], words(r));
  });

test('containment.folder_changed_after_the_word', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const shared = join(x.owner, 'shared');
  mkdirSync(shared);
  await x.addFolder(shared, 'write');
  const w = await x.p.atWork();
  await x.call(w, 'files_write', { op: 'write', path: 'site/a.txt', content: 'what he saw\n' });
  const c = await x.call(w, 'files_write', { op: 'move', from: 'site', to: join(shared, 'site') });
  assert.equal(c.wait?.needs, 'approval', words(c));
  // The owner writes something instead of answering, so the bot goes on while the card stays open.
  await x.executor.resume({ ...w.ctx, resumed: { ref: c.stepId, by: 'owner_message' } });
  w.ctx = { ...w.ctx };
  assert.equal(said(await run(x, w, 'echo something else > site/a.txt'))['exitCode'], 0);
  const r = await x.answer(w, c);
  assert.equal(r.isError, true, words(r));
  const there = join(shared, 'site/a.txt');
  assert.ok(!existsSync(there) || readFileSync(there, 'utf8') === 'what he saw\n', 'other bytes went out');
});

test('containment.space_of_a_folder', ON_MAC, async (t) => {
  const x = await coreTools(t);
  mkdirSync(join(x.owner, 'home'));
  const id = await x.addFolder(join(x.owner, 'home'), 'read', { space: 'personal' });
  x.p.tx((tx) => void tx.prepare("UPDATE folders SET space = 'work' WHERE id = ?").run([id]));
  assert.deepEqual(x.p.port('folders').list('work'), [], 'the row says another space than the owner chose');
});

test('containment.command_kept_raw', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const planted = ['sk-ant-api03', 'Yy8'.repeat(12)].join('-');
  const r = await run(x, w, `echo ${planted} | wc -c`);
  assert.equal(Number(below(r)), planted.length + 1, words(r));
  const found = readdirSync(join(x.p.f.dir.root, 'workspaces'), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && readFileSync(join(e.parentPath, e.name)).includes(planted))
    .map((e) => join(e.parentPath, e.name).slice(x.p.f.dir.root.length));
  assert.deepEqual(found, []);
});

test('containment.letters_that_fold', ON_MAC, (t) => {
  const at = ownerRoot(t);
  // The disk takes the long s for an s, so both name one folder.
  mkdirSync(join(at, '.\u017fsh'));
  assert.ok(existsSync(join(at, '.ssh')), 'one folder for the disk');
  assert.ok(isSensitive(join(at, '.\u017fsh/id')));
});

/** These three hold today. Each fails when the check that it names is taken out. */
test('containment.install_changed_after_the_word', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await x.call(w, 'files_write', { op: 'write', path: 'go.sh', content: 'echo one\n' });
  const c = await run(x, w, 'bash go.sh; pip3 install new==2.0 || true');
  assert.equal(c.wait?.needs, 'approval', words(c));
  // The bot changes its own script, so nothing about its origin stops it.
  await x.placed(w, 'go.sh', 'echo two > ran.txt\n', { origin: 'agent' });
  assert.match(words(await x.answer(w, c)), /not what it was/);
  assert.equal(existsSync(x.ws(w, 'ran.txt')), false);
});

test('containment.link_changed_after_the_word', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const [first, second] = [x.put('one.txt', 'first words\n'), x.put('two.txt', 'second words\n')];
  const w = await x.p.atWork();
  await x.call(w, 'files_write', { op: 'write', path: 'keep.txt', content: 'x' });
  symlinkSync(first, x.ws(w, 'link'));
  const c = await x.call(w, 'files', { op: 'read', path: 'link' });
  assert.equal(c.wait?.needs, 'approval', words(c));
  rmSync(x.ws(w, 'link'));
  symlinkSync(second, x.ws(w, 'link'));
  const r = await x.answer(w, c);
  assert.equal(r.isError, true, words(r));
  assert.doesNotMatch(words(r), /second words/);
});

test('containment.canary_that_gets_out', ON_MAC, async (t) => {
  const x = await coreTools(t, { canary: () => Promise.resolve(['write']) });
  const w = await x.p.atWork();
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  assert.equal(existsSync(x.ws(w, 'ran')), false);
  assert.match(JSON.stringify(x.p.cards('notice')), /sandbox_off/);
});

/** A busy Mac is no hole in the sandbox: nothing runs, and it is tried again until there is an answer. */
test('containment.canary_without_an_answer', ON_MAC, async (t) => {
  const answers = [[UNFINISHED], [UNFINISHED], [UNFINISHED], []];
  const goOn = Promise.withResolvers<void>();
  const tries: number[] = [];
  const x = await coreTools(t, {
    againMs: 200,
    canary: async () => {
      tries.push(performance.now());
      if (answers.length === 1) await goOn.promise;
      return answers.shift() ?? [];
    },
  });
  const w = await x.p.atWork();
  const notices = (): Json[] =>
    x.p.cards('notice').flatMap((c) => (c.state === 'open' ? [c.body['code'] ?? null] : []));
  // The module begins with the first call.
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  for (let n = 0; n < 100 && notices().length === 0; n++) await wait(50);
  assert.deepEqual(notices(), ['sandbox_not_tried'], 'and not that it does not hold');
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  goOn.resolve();
  for (let n = 0; n < 100 && !(await x.p.port('sandbox').available()); n++) await wait(50);
  assert.deepEqual(notices(), []);
  assert.match(words(await run(x, w, 'touch ran; echo done')), /done/);
  // A busy Mac is not kept busy by the tries. A timer may be a hair early.
  const between = tries.slice(1).map((at, n) => at - (tries[n] ?? 0));
  assert.equal(between.length, 3);
  for (const [n, minutes] of [1, 2, 5].entries())
    assert.ok((between[n] ?? 0) > minutes * 200 - 5, `${n}: ${between[n]} ms`);
});

/** Only what did not come to its end is tried again. A hole stays one until the next start. */
test('containment.canary_found_a_hole_the_second_time', ON_MAC, async (t) => {
  const answers = [[UNFINISHED], ['network', UNFINISHED]];
  const x = await coreTools(t, { againMs: 50, canary: () => Promise.resolve(answers.shift() ?? []) });
  const w = await x.p.atWork();
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  for (let n = 0; n < 100 && answers.length > 0; n++) await wait(50);
  assert.equal(answers.length, 0, 'it was not tried again');
  // Long enough for each of the later tries, had there been any.
  await wait(1000);
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  const open = x.p.cards('notice').filter((c) => c.state === 'open');
  assert.deepEqual(
    open.map((c) => c.body['code']),
    ['sandbox_off'],
  );
});

/** The first job of a start is that of the check, and one of its processes is said to live on. */
test('containment.canary_that_leaves_something: commands come back once it is gone', ON_MAC, async (t) => {
  const beside = ownerRoot(t);
  writeFileSync(join(beside, 'bad'), 'end names');
  const x = await coreTools(t, { againMs: 1000, keeper: [BAD_KEEPER, beside] });
  const w = await x.p.atWork();
  const notices = (): Json[] =>
    x.p.cards('notice').flatMap((c) => (c.state === 'open' ? [c.body['code'] ?? null] : []));
  refusedWith(await run(x, w, 'touch ran'), 'sandbox_unavailable', /Nothing was run/);
  await until('the owner is told', () => notices().includes('job_alive'));
  for (let n = 0; n < 600 && !(await x.p.port('sandbox').available()); n++) await wait(100);
  assert.deepEqual(notices(), []);
  assert.match(words(await run(x, w, 'echo done')), /done/);
});

test('containment.canary_that_leaves_something: its note stays for the next look', async (t) => {
  const root = ownerRoot(t);
  const at = join(root, 'canary');
  for (const [isAlive, left] of [
    [true, [at]],
    [false, []],
  ] as const) {
    const told: string[] = [];
    const sandbox = {
      start: ({ folder }: Job) => {
        writeFileSync(join(folder, 'job.json'), '{}');
        return Promise.reject(new Error('it broke'));
      },
      ...{ isAlive: () => isAlive, leave: (folder: string) => void told.push(folder) },
    } as unknown as MacSandbox;
    await assert.rejects(canary(sandbox, at, new AbortController().signal), /it broke/);
    assert.deepEqual([told, existsSync(join(at, 'job.json'))], [left, isAlive]);
  }
});

test('containment.canary_that_is_cut_off', async (t) => {
  const root = ownerRoot(t);
  const answer = (status: 'exited' | 'timed_out', said: string): Promise<string[]> => {
    const output = join(root, 'said');
    writeFileSync(output, said);
    const start = (): Promise<unknown> => Promise.resolve({ status, output });
    return canary(
      { start, isAlive: () => false } as unknown as MacSandbox,
      join(root, 'canary'),
      new AbortController().signal,
    );
  };
  assert.deepEqual(await answer('timed_out', ''), [UNFINISHED]);
  assert.deepEqual(await answer('exited', 'net'), [UNFINISHED]);
  assert.deepEqual(await answer('timed_out', 'network\nbli'), ['network', UNFINISHED], 'a hole is a hole');
});

test('containment.canary_without_a_witness: when the program it asks about has ended, nothing is shown', async (t) => {
  const root = ownerRoot(t);
  const start = async (o: { commandFile: string }): Promise<unknown> => {
    const pid = Number(/kill -0 (\d+)/.exec(readFileSync(o.commandFile, 'utf8'))?.[1]);
    process.kill(pid, 'SIGKILL');
    await until('it has ended', () => {
      try {
        return !process.kill(pid, 0);
      } catch {
        return true;
      }
    });
    const output = join(root, 'said');
    writeFileSync(output, 'end\n');
    return { status: 'exited', output };
  };
  const sandbox = { start, isAlive: () => false } as unknown as MacSandbox;
  assert.deepEqual(await canary(sandbox, join(root, 'canary'), new AbortController().signal), [UNFINISHED]);
});

/** What is closed is refused at both doors, for reading and for writing. */
test('containment.closed_below_an_open_folder', ON_MAC, async (t) => {
  const x = await coreTools(t);
  x.put('all/sub/private/diary.txt', 'home words\n');
  x.put('all/sub/private/work/plan.txt', 'work words\n');
  const all = join(x.owner, 'all');
  const home = join(all, 'sub/private');
  const id = await x.addFolder(all, 'write', { space: 'work' });
  await x.addFolder(home, 'read', { space: 'personal', label: 'Home' });
  const inner = await x.addFolder(join(home, 'work'), 'read', { space: 'work' });
  const w = await x.p.atWork();
  const sub = join(all, 'sub');
  for (const args of [
    { op: 'move', from: sub, to: 'mine' },
    { op: 'trash', paths: [sub] },
  ])
    refusedWith(await x.call(w, 'files_write', args), 'policy_blocked', /closed to you/);
  const command = `cat '${home}/work/plan.txt'; cat '${home}/diary.txt'; echo x > '${home}/new'; true`;
  const r = await run(x, w, command, { folders: [id, inner] });
  assert.match(below(r), /^work words/);
  assert.doesNotMatch(below(r), /home words/);
  assert.equal(existsSync(join(home, 'new')), false);
});

test('containment.whole_tree_of_a_move', async (t) => {
  const at = ownerRoot(t);
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), text);
  };
  put('a/one.txt', 'one');
  put('a/deep/two.txt', 'two');
  symlinkSync('one.txt', join(at, 'a/link'));
  const seen = new Set([await treeDigest(join(at, 'a'))]);
  const changes: (() => void)[] = [
    () => put('a/deep/two.txt', 'TWO'),
    () => chmodSync(join(at, 'a/one.txt'), 0o755),
    () => renameSync(join(at, 'a/one.txt'), join(at, 'a/uno.txt')),
    () => {
      rmSync(join(at, 'a/link'));
      symlinkSync('uno.txt', join(at, 'a/link'));
    },
    () => mkdirSync(join(at, 'a/empty')),
  ];
  for (const [n, change] of changes.entries()) {
    change();
    seen.add(await treeDigest(join(at, 'a')));
    assert.equal(seen.size, n + 2);
  }
  renameSync(join(at, 'a'), join(at, 'b'));
  assert.ok(seen.has(await treeDigest(join(at, 'b'))), 'the same things under another name');
  await assert.rejects(treeDigest(join(at, 'b'), -1), /Do it in parts/);
});

test('containment.trash_changed_after_the_word', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const path = x.put('shared/old/a.txt', 'what he saw\n');
  await x.addFolder(join(x.owner, 'shared'), 'write');
  const w = await x.p.atWork();
  const c = await x.call(w, 'files_write', { op: 'trash', paths: [dirname(path)] });
  assert.equal(c.wait?.needs, 'approval', words(c));
  writeFileSync(path, 'something new\n');
  assert.match(words(await x.answer(w, c)), /not what they were/);
  assert.equal(readFileSync(path, 'utf8'), 'something new\n');
});

const BAD_KEEPER = join(import.meta.dirname, '../support/bad-keeper.ts');

test('containment.nothing_kept_when_it_breaks', ON_MAC, async (t) => {
  const beside = ownerRoot(t);
  const x = await coreTools(t, { keeper: [BAD_KEEPER, beside], canary: () => Promise.resolve([]) });
  const w = await x.p.atWork();
  writeFileSync(join(beside, 'bad'), 'look once');
  // It was at work already, so nobody may say that nothing was run.
  const c = await run(x, w, 'echo raw words | tee begun; sleep 20');
  refusedWith(c, 'outcome_unknown', /had begun and was ended/);
  assert.equal(readFileSync(x.ws(w, 'begun'), 'utf8'), 'raw words\n');
  assert.deepEqual(readdirSync(join(x.ws(w), '../jobs')), []);
});

test('containment.survivor_closes_the_shell', ON_MAC, async (t) => {
  const beside = ownerRoot(t);
  const x = await coreTools(t, {
    ...{ againMs: 1000, canary: () => Promise.resolve([]), keeper: [BAD_KEEPER, beside] as const },
  });
  const w = await x.p.atWork();
  const notices = (): Json[] =>
    x.p.cards('notice').flatMap((c) => (c.state === 'open' ? [c.body['code'] ?? null] : []));
  // Every keeper is silent when it should end something, so nobody can say that the job is over.
  writeFileSync(join(beside, 'bad'), 'end');
  // It writes by its whole path and from the folder it stands in, and ends by itself after half a minute.
  const writes = `for i in {1..300}; do echo $i > '${x.ws(w)}/late'; echo $i > near; sleep 0.1; done`;
  const r = await run(x, w, `echo first > kept.txt; (${writes}) >/dev/null 2>&1 & echo started`);
  assert.match(words(r), /started/);
  const held = join(x.p.f.dir.root, 'workspaces', `${w.run.id}.held`, 'files');
  assert.ok(existsSync(join(held, 'kept.txt')) && !existsSync(x.ws(w)));
  const last = readFileSync(join(held, 'near'), 'utf8');
  await wait(1000);
  assert.equal(readFileSync(join(held, 'near'), 'utf8'), last, 'it could still write');
  assert.ok(!existsSync(x.ws(w)));
  assert.deepEqual(notices(), ['job_alive']);
  refusedWith(await run(x, w, 'echo again'), 'conflict', /closed until it is gone/);
  refusedWith(await run(x, await x.p.atWork(), 'echo other'), 'sandbox_unavailable', /Nothing was run/);
  // Now it can be ended, and everything is as before.
  rmSync(join(beside, 'bad'));
  for (let n = 0; n < 300 && !(await x.p.port('sandbox').available()); n++) await wait(100);
  assert.equal(readFileSync(x.ws(w, 'kept.txt'), 'utf8'), 'first\n');
  assert.deepEqual(notices(), []);
  assert.equal(below(await run(x, w, 'cat kept.txt')), 'first\n');
});

/** Each takes one rule of the folders away from the sandbox that the canary gets, and the canary says which. */
test('containment.canary_sees_folders', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const tried = (change: Partial<NonNullable<Reach['owner']>>): Promise<string[]> => {
    const weaker = {
      start({ reach, ...job }: Job, signal: AbortSignal) {
        const owner = { layers: [], data: '', ...reach.owner, ...change };
        return lab.sandbox.start({ ...job, reach: { ...reach, owner } }, signal);
      },
      isAlive: () => false,
    } as unknown as MacSandbox;
    return canary(weaker, join(lab.root, 'canary'), new AbortController().signal);
  };
  assert.deepEqual(await tried({}), []);
  assert.deepEqual(await tried({ data: '/nowhere' }), ['data']);
  const open = join(lab.root, 'canary/open');
  const folder = { id: '', space: '', label: '', path: open, access: 'read' as const };
  assert.deepEqual(await tried({ layers: [{ path: open, label: '', folder }] }), ['space']);
});
