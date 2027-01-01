import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { getEventListeners, once } from 'node:events';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { onMac } from '../../../tools/src/skips.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import { applyEdits, diffOf } from '../../src/tools/files/edit.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { copyTree, removeTree } from '../../src/tools/files/copy-tree.ts';
import { acrossVolumes, countInside, moveTo } from '../../src/tools/files/move.ts';
import { OwnCopy } from '../../src/tools/files/own-copy.ts';
import {
  type OwnWrite,
  present,
  replaceFile,
  replaceOwn,
  requireUnchanged,
  temporaryFor,
} from '../../src/tools/files/safe-write.ts';
import { search, walk } from '../../src/tools/files/search.ts';
import { macTrash } from '../../src/tools/files/trash.ts';
import { NeverBegun } from '../../src/tools/limits.ts';
import { pause, systemClock } from '../../src/clock.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { ownerRoot } from '../support/folders.ts';
import { swapFiles } from '../support/swap-files.ts';
import { codeIs } from '../support/temp-store.ts';

const bytes = (text: string): Buffer => Buffer.from(text);
const NEVER = new AbortController().signal;

test('safe_write.replaces', async (t) => {
  const file = join(ownerRoot(t), 'deep/new/a.txt');
  await replaceFile(file, bytes('one'), { old: null, folders: true });
  chmodSync(file, 0o640);
  await replaceFile(file, bytes('two'), { old: sha256(bytes('one')) });
  assert.equal(readFileSync(file, 'utf8'), 'two');
  assert.equal(statSync(file).mode & 0o777, 0o640);
  await assert.rejects(replaceFile(file, bytes('x'), { old: null }), codeIs('conflict'));
  await assert.rejects(replaceFile(file, bytes('x'), { old: sha256(bytes('one')) }), codeIs('conflict'));
  assert.deepEqual(readdirSync(join(file, '..')), ['a.txt']);
});

test('safe_write.links', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'real'), 'x');
  symlinkSync(join(root, 'real'), join(root, 'link'));
  linkSync(join(root, 'real'), join(root, 'second'));
  await assert.rejects(
    replaceFile(join(root, 'link'), bytes('y'), { old: null }),
    codeIs('invalid_argument'),
  );
  await assert.rejects(
    replaceFile(join(root, 'second'), bytes('y'), { old: null }),
    codeIs('policy_blocked'),
  );
  await assert.rejects(moveTo(join(root, 'link'), join(root, 'b')), codeIs('invalid_argument'));
  assert.equal(readFileSync(join(root, 'real'), 'utf8'), 'x');
});

test('safe_write.changed_meanwhile', async (t) => {
  const root = ownerRoot(t);
  const file = join(root, 'a');
  writeFileSync(file, 'one');
  t.after(() => watchFaults(null));
  watchFaults((point) => {
    if (point === 'file_after_temp') writeFileSync(file, 'by the owner');
  });
  await assert.rejects(replaceFile(file, bytes('two'), { old: sha256(bytes('one')) }), codeIs('conflict'));
  assert.equal(readFileSync(file, 'utf8'), 'by the owner');
  assert.deepEqual(readdirSync(root), ['a']);
});

/** What `replaceOwn` needs, with the step of Xinu Host done by the test. `steps`: how often it was asked for. */
const ownWrite = (file: string, old: string, o: Partial<OwnWrite> = {}): OwnWrite & { steps: string[] } => {
  const steps: string[] = [];
  return {
    ...{ old: sha256(bytes(old)), temporary: temporaryFor(file), isOut: () => undefined, steps },
    publish: (p) => {
      steps.push(p.path);
      return Promise.try(() => swapFiles(p));
    },
    ...o,
  };
};

test('safe_write.failed_afterwards: what fails once the file has changed does not say that nothing was done', async (t) => {
  t.after(() => watchFaults(null));
  for (const publish of [undefined, () => Promise.reject(new XinuError('unsupported', 'no such step'))]) {
    const file = join(ownerRoot(t), 'a');
    writeFileSync(file, 'one');
    const o = ownWrite(file, 'one', publish === undefined ? {} : { publish });
    watchFaults((point) => {
      if (point === 'file_after_rename') throw Object.assign(new Error('no disk'), { code: 'EIO' });
    });
    await assert.rejects(replaceOwn(file, bytes('two'), o), codeIs('outcome_unknown'));
    watchFaults(null);
    assert.equal(readFileSync(file, 'utf8'), 'two');
  }
});

test('safe_write.never_hidden: a save that Xinu Host cannot put back gets a name that the owner sees', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  const file = join(root, 'a.txt');
  writeFileSync(file, 'one');
  let asked = 0;
  const o = ownWrite(file, 'one', {
    publish: (p) =>
      asked++ === 0
        ? Promise.try(() => swapFiles(p))
        : Promise.reject(new XinuError('tool_failed', 'Xinu Host is gone')),
  });
  watchFaults((point) => {
    if (point === 'file_before_rename') writeFileSync(file, 'by the owner');
  });
  await assert.rejects(
    replaceOwn(file, bytes('two'), o),
    (e) =>
      codeIs('outcome_unknown')(e) &&
      e instanceof XinuError &&
      e.details?.['savedAs'] === join(root, 'a (saved).txt'),
  );
  assert.deepEqual(
    readdirSync(root)
      .sort()
      .map((name) => [name, readFileSync(join(root, name), 'utf8')]),
    [
      ['a (saved).txt', 'by the owner'],
      ['a.txt', 'two'],
    ],
  );
});

test('safe_write.over_by_now: a stop while the bytes are written changes nothing', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  const file = join(root, 'a');
  writeFileSync(file, 'one');
  let isOver = false;
  const o = ownWrite(file, 'one', {
    mayGo: () => {
      if (isOver) throw new NeverBegun(null);
    },
  });
  watchFaults((point) => {
    if (point === 'file_after_temp') isOver = true;
  });
  await assert.rejects(replaceOwn(file, bytes('two'), o), NeverBegun);
  assert.deepEqual([o.steps, readFileSync(file, 'utf8'), readdirSync(root)], [[], 'one', ['a']]);
});

test('pause.leaves_nothing_on_the_signal', async () => {
  const clock = new FakeClock();
  const stop = new AbortController();
  let turns = 0;
  const work = (async () => {
    while (!stop.signal.aborted) {
      await pause(clock, 1, stop.signal);
      turns += 1;
    }
  })();
  for (let n = 0; n < 1000; n++) await clock.advance(1);
  assert.ok(turns >= 1000, `${turns} turns`);
  assert.ok(getEventListeners(stop.signal, 'abort').length <= 1);
  stop.abort();
  await work;
  await pause(clock, 1000, stop.signal);
});

test('safe_write.killed', async (t) => {
  const root = ownerRoot(t);
  const module = join(import.meta.dirname, '../../src/tools/files/safe-write.ts');
  const code = `import { replaceFile } from ${JSON.stringify(module)};
    await replaceFile(process.argv[1], Buffer.from('new'), { old: process.argv[2] });`;
  await Promise.all(
    (['file_before_temp', 'file_after_temp', 'file_before_rename', 'file_after_rename'] as const).map(
      async (point) => {
        mkdirSync(join(root, point));
        const file = join(root, point, 'a');
        writeFileSync(file, 'old');
        const child = spawn(
          process.execPath,
          ['--input-type=module', '-e', code, file, sha256(bytes('old'))],
          {
            env: { XINU_FAULT: `${point}:1` },
          },
        );
        await once(child, 'exit');
        assert.equal(child.signalCode, 'SIGKILL');
        assert.equal(readFileSync(file, 'utf8'), point === 'file_after_rename' ? 'new' : 'old');
      },
    ),
  );
});

test('safe_write.expected', async (t) => {
  const file = join(ownerRoot(t), 'a');
  requireUnchanged(await present(file), undefined, 'a');
  assert.throws(() => requireUnchanged(null, 'x', 'a'), codeIs('conflict'));
  writeFileSync(file, 'one');
  const now = await present(file);
  assert.throws(() => requireUnchanged(now, undefined, 'a'), codeIs('conflict'));
  assert.throws(() => requireUnchanged(now, 'other', 'a'), codeIs('conflict'));
  requireUnchanged(now, sha256(bytes('one')), 'a');
});

test('edit.all_or_none', () => {
  const text = 'a b a\nc $& d';
  assert.deepEqual(applyEdits(text, [{ find: 'c $& d', replace: '$1' }]), {
    text: 'a b a\n$1',
    replacements: 1,
  });
  assert.deepEqual(applyEdits(text, [{ find: 'a', replace: 'x', all: true }]), {
    text: 'x b x\nc $& d',
    replacements: 2,
  });
  assert.throws(() => applyEdits(text, [{ find: 'a', replace: 'x' }]), /there 2 times/);
  assert.throws(
    () =>
      applyEdits(text, [
        { find: 'b', replace: 'x' },
        { find: 'z', replace: '' },
      ]),
    /edit 2 is not/,
  );
  // Two of three bytes each: 5 bytes less 2, and 6 more.
  assert.equal(applyEdits('a b a', [{ find: 'a', replace: '€', all: true }], 9).text, '€ b €');
  assert.throws(
    () => applyEdits('a b a', [{ find: 'a', replace: '€', all: true }], 8),
    /would have 9 bytes, and at most 8/,
  );
  const diff = diffOf('1\n2\n3\n4\n5\n6\n7', '1\n2\n3\n4\nfive\n6\n7');
  assert.equal(diff, 'From line 2\n  2\n  3\n  4\n- 5\n+ five\n  6\n  7');
  assert.match(diffOf(null, 'x\n'.repeat(1000)), /more lines are not shown/);
});

test('move.never_replaces', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['a', 'b']) writeFileSync(join(root, f), f);
  mkdirSync(join(root, 'folder/.ssh'), { recursive: true });
  await assert.rejects(moveTo(join(root, 'a'), join(root, 'b')), codeIs('conflict'));
  await assert.rejects(moveTo(join(root, 'none'), join(root, 'c')), codeIs('not_found'));
  await moveTo(join(root, 'a'), join(root, 'c'));
  assert.ok(!existsSync(join(root, 'a')));
  assert.equal(readFileSync(join(root, 'c'), 'utf8'), 'a');
  await moveTo(join(root, 'folder'), join(root, 'other'));
  assert.ok(existsSync(join(root, 'other/.ssh')));
  assert.throws(() => countInside(join(root, 'other')), codeIs('policy_blocked'));
  assert.equal(countInside(root + '/b'), 1);
});

for (const [name, move] of [
  ['one_disk', moveTo],
  ['another_disk', acrossVolumes],
] as const)
  test(`move.saved_meanwhile.${name}: what the owner saves under the old name while it is moved stays`, async (t) => {
    t.after(() => watchFaults(null));
    const saves = (file: string): void => {
      writeFileSync(`${file}.by the owner`, 'saved meanwhile');
      renameSync(`${file}.by the owner`, file);
    };
    for (const [when, does, stays] of [
      ['saved', saves, ['a.txt', 'b.txt']],
      ['gone', (file: string) => rmSync(file), ['b.txt']],
    ] as const) {
      const root = ownerRoot(t);
      const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
      writeFileSync(from, 'one');
      watchFaults((point) => {
        if (point === 'move_after_name') does(from);
      });
      if (when === 'gone') await move(from, to);
      else await assert.rejects(move(from, to), codeIs('outcome_unknown'));
      watchFaults(null);
      assert.deepEqual(readdirSync(root).sort(), stays, when);
      assert.equal(readFileSync(to, 'utf8'), 'one');
      if (when === 'saved') assert.equal(readFileSync(from, 'utf8'), 'saved meanwhile');
    }
  });

for (const [name, move] of [
  ['one_disk', moveTo],
  ['another_disk', acrossVolumes],
] as const)
  test(`move.target_gone.${name}: the first name stays when nothing of it is at the new one any more`, async (t) => {
    t.after(() => watchFaults(null));
    for (const [when, does, stays] of [
      ['gone', (to: string) => rmSync(to), ['a.txt']],
      [
        'another file',
        (to: string) => {
          writeFileSync(`${to}.by the owner`, 'another');
          renameSync(`${to}.by the owner`, to);
        },
        ['a.txt', 'b.txt'],
      ],
    ] as const) {
      const root = ownerRoot(t);
      const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
      writeFileSync(from, 'one');
      watchFaults((point) => {
        if (point === 'move_after_name') does(to);
      });
      await assert.rejects(move(from, to), (e: unknown) => {
        assert.ok(codeIs('outcome_unknown')(e));
        assert.match((e as Error).message, /b\.txt does not hold what was moved any more, so .*a\.txt stays/);
        return true;
      });
      watchFaults(null);
      assert.deepEqual(readdirSync(root).sort(), stays, when);
      assert.equal(readFileSync(from, 'utf8'), 'one', when);
      if (when === 'another file') assert.equal(readFileSync(to, 'utf8'), 'another');
    }
  });

test('move.same_time: a save of the same size and time is no copy of what went to another disk', async (t) => {
  t.after(() => watchFaults(null));
  const AT = 1_700_000_000;
  const saves = (file: string, text: string): void => {
    writeFileSync(file, text);
    utimesSync(file, AT, AT);
  };
  const replaces = (file: string, text: string): void => {
    saves(`${file}.by a program`, text);
    renameSync(`${file}.by a program`, file);
  };
  for (const [when, does, text] of [
    ['another file', replaces, 'two'],
    ['the same file', saves, 'two'],
    ['another file with the same bytes', replaces, 'one'],
  ] as const) {
    const root = ownerRoot(t);
    const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
    saves(from, 'one');
    watchFaults((point) => {
      if (point === 'move_after_name') does(from, text);
    });
    const moved = acrossVolumes(from, to);
    if (text === 'one') await moved;
    else await assert.rejects(moved, codeIs('outcome_unknown'), when);
    watchFaults(null);
    assert.deepEqual(readdirSync(root).sort(), text === 'one' ? ['b.txt'] : ['a.txt', 'b.txt'], when);
    assert.equal(readFileSync(to, 'utf8'), 'one');
    if (text === 'two') assert.equal(readFileSync(from, 'utf8'), 'two', when);
  }
});

test('move.one_go: a save under the old name never waits under a hidden one, where a kill would leave it', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
  writeFileSync(from, 'one');
  const hidden = new Set<string>();
  let isOver = false;
  // Whatever is there while others have their turn is what a kill at that moment would leave.
  const look = (): void => {
    if (isOver) return;
    for (const name of readdirSync(root)) if (name.endsWith('.old')) hidden.add(name);
    setImmediate(look);
  };
  watchFaults((point) => {
    if (point !== 'move_after_name') return;
    writeFileSync(`${from}.by the owner`, 'saved meanwhile');
    renameSync(`${from}.by the owner`, from);
    look();
  });
  await assert.rejects(moveTo(from, to), codeIs('outcome_unknown')).finally(() => {
    isOver = true;
  });
  assert.deepEqual([...hidden], []);
  assert.deepEqual(readdirSync(root).sort(), ['a.txt', 'b.txt']);
  assert.equal(readFileSync(from, 'utf8'), 'saved meanwhile');
});

test('move.stopped: a copy to another disk that is stopped while it is read back takes no name', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a.txt'), 'one');
  const end = new AbortController();
  watchFaults((point) => {
    if (point === 'move_before_name') end.abort();
  });
  const moved = acrossVolumes(join(root, 'a.txt'), join(root, 'b.txt'), end.signal);
  await assert.rejects(moved, codeIs('conflict'));
  assert.deepEqual(readdirSync(root), ['a.txt']);
});

test(
  'move.may_not_go: a file that nobody may delete stays where it is, and no copy of it is left on the other disk',
  { skip: process.platform !== 'darwin' && onMac('the rules of access are those of macOS') },
  async (t) => {
    const root = ownerRoot(t);
    const [from, to] = [join(root, 'a.txt'), join(root, 'b.txt')];
    writeFileSync(from, 'one');
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', from]);
    try {
      await assert.rejects(
        acrossVolumes(from, to),
        (e) => codeIs('tool_failed')(e) && /may not be deleted/.test(String(e)),
      );
    } finally {
      execFileSync('/bin/chmod', ['-N', from]);
    }
    assert.deepEqual(readdirSync(root), ['a.txt']);
    assert.equal(readFileSync(from, 'utf8'), 'one');
  },
);

test('move.asks_last: whether it may have its new name is asked once more when the copy to another disk is whole', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a.txt'), 'one');
  let isOpen = true;
  watchFaults((point) => {
    if (point === 'move_before_name') isOpen = false;
  });
  const moved = acrossVolumes(join(root, 'a.txt'), join(root, 'b.txt'), undefined, () => {
    if (!isOpen) throw new XinuError('policy_blocked', 'the way there is another one');
  });
  await assert.rejects(moved, codeIs('policy_blocked'));
  assert.deepEqual(readdirSync(root), ['a.txt']);
});

test('move.copy_beside: what stands where the copy was to go is not touched, and nothing is moved', async (t) => {
  const puts: Record<string, (at: string) => string> = {
    'a file': (at) => {
      writeFileSync(at, 'theirs');
      return at;
    },
    'a folder': (at) => {
      mkdirSync(join(at, 'deep'), { recursive: true });
      writeFileSync(join(at, 'deep/own.txt'), 'theirs');
      return join(at, 'deep/own.txt');
    },
  };
  for (const [name, put] of Object.entries(puts))
    await t.test(name, async (t) => {
      const root = ownerRoot(t);
      const [from, folder] = [join(root, 'a.txt'), join(root, '.b.txt.copy')];
      writeFileSync(from, 'one');
      const theirs = put(folder);
      const said: string[] = [];
      const beside = { folder, notes: (note: string) => void said.push(note) };
      await assert.rejects(
        acrossVolumes(from, join(root, 'b.txt'), undefined, undefined, beside),
        codeIs('conflict'),
      );
      // The way of a copy to Undo and back.
      await assert.rejects(copyTree(from, folder), codeIs('conflict'));
      assert.throws(() => OwnCopy.make(beside), codeIs('conflict'));
      assert.deepEqual([readdirSync(root).sort(), said], [['.b.txt.copy', 'a.txt'], []]);
      assert.deepEqual([readFileSync(theirs, 'utf8'), readFileSync(from, 'utf8')], ['theirs', 'one']);
    });
  await t.test('and a free place is used, and empty again afterwards', async (t) => {
    const root = ownerRoot(t);
    writeFileSync(join(root, 'a.txt'), 'one');
    const beside = { folder: join(root, '.b.txt.copy') };
    await acrossVolumes(join(root, 'a.txt'), join(root, 'b.txt'), undefined, undefined, beside);
    assert.deepEqual([readdirSync(root), readFileSync(join(root, 'b.txt'), 'utf8')], [['b.txt'], 'one']);
  });
});

test('move.copy_replaced: another file in the place of the copy is neither moved nor removed', async (t) => {
  t.after(() => watchFaults(null));
  const root = ownerRoot(t);
  const [from, folder] = [join(root, 'a.txt'), join(root, '.b.txt.copy')];
  writeFileSync(from, 'one');
  watchFaults((point) => {
    if (point !== 'move_before_name') return;
    // Both are there at once, so that they have two numbers.
    writeFileSync(join(root, 'new'), 'theirs');
    renameSync(join(root, 'new'), join(folder, 'copy'));
  });
  const moved = acrossVolumes(from, join(root, 'b.txt'), undefined, undefined, { folder });
  await assert.rejects(moved, codeIs('conflict'));
  assert.deepEqual(readdirSync(root).sort(), ['.b.txt.copy', 'a.txt']);
  assert.equal(readFileSync(join(folder, 'copy'), 'utf8'), 'theirs');
  assert.equal(readFileSync(from, 'utf8'), 'one');
});

test('copy.goes_if_ours: what came while its rules were taken off is asked about once more', async (t) => {
  const root = ownerRoot(t);
  const [file, folder] = [join(root, 'a'), join(root, 'b')];
  writeFileSync(file, 'theirs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'own.txt'), 'theirs');
  for (const path of [file, folder]) {
    // Ours at the first look, and somebody else's by the second one.
    let looks = 0;
    await removeTree(path, () => (looks += 1) === 1);
    assert.equal(looks, 2);
  }
  assert.deepEqual([readdirSync(root).sort(), readdirSync(folder)], [['a', 'b'], ['own.txt']]);
  for (const path of [file, folder]) await removeTree(path, () => true);
  assert.deepEqual(readdirSync(root), []);
});

test('trash.missing_program', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a'), 'x');
  await assert.rejects(macTrash(join(root, 'none'))(join(root, 'a'), NEVER), codeIs('tool_failed'));
  // One that says it did it, and did not.
  await assert.rejects(macTrash('/usr/bin/true')(join(root, 'a'), NEVER), codeIs('tool_failed'));
  assert.ok(existsSync(join(root, 'a')));
});

test('search.finds', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['in', '.git', 'node_modules', 'secret', 'elsewhere']) mkdirSync(join(root, f));
  writeFileSync(join(root, 'a.txt'), 'one\nTwo words\nthree two\n');
  writeFileSync(join(root, 'in/b.md'), 'two');
  for (const f of ['.git/x', 'node_modules/x', 'secret/x']) writeFileSync(join(root, f), 'two');
  writeFileSync(join(root, 'picture'), 'two\0');
  symlinkSync(join(root, 'secret'), join(root, 'in/link'));
  const o = { clock: systemClock, mayEnter: (p: string) => !p.endsWith('/secret'), signal: NEVER };
  const q = { query: 'two', in: 'content' as const, regex: false, limit: 50 };
  const all = await search(root, q, o);
  assert.deepEqual(all.matches, [
    { path: 'a.txt', line: 2, text: 'Two words' },
    { path: 'a.txt', line: 3, text: 'three two' },
    { path: 'in/b.md', line: 1, text: 'two' },
  ]);
  assert.deepEqual([all.skipped, all.truncated], [1, false]);
  assert.deepEqual((await search(root, { ...q, limit: 1 }, o)).truncated, true);
  assert.equal((await search(root, { ...q, regex: true, query: '^tw' }, o)).matches.length, 2);
  assert.equal((await search(root, { ...q, glob: '*.md' }, o)).matches.length, 1);
  assert.equal((await search(root, { ...q, glob: 'in/**' }, o)).matches.length, 1);
  assert.deepEqual((await search(root, { ...q, in: 'name', query: 'b.m' }, o)).matches, [
    { path: 'in/b.md' },
  ]);
  await assert.rejects(search(root, { ...q, regex: true, query: '(' }, o), codeIs('invalid_argument'));
  const names = await Array.fromAsync(walk(root, { ...o, depth: 1 }), (e) => e.path);
  assert.deepEqual(names, ['.git', 'a.txt', 'elsewhere', 'in', 'node_modules', 'picture']);
});

test('search.whole_lines', async (t) => {
  const root = ownerRoot(t);
  const row = `${'cell,'.repeat(2040)}needle-9,end`;
  writeFileSync(join(root, 'wide.csv'), `head\n${row}\n`);
  const o = { clock: systemClock, mayEnter: () => true, signal: NEVER };
  for (const [query, regex] of [
    ['needle-9', false],
    ['needle-\\d', true],
  ] as const) {
    const { matches } = await search(root, { query, regex, in: 'content', limit: 5 }, o);
    assert.equal(matches[0]?.line, 2, query);
    // What was found is in what is shown of the line.
    assert.match(matches[0].text ?? '', /needle-9/);
    assert.ok((matches[0].text ?? '').length < 400);
  }
});

test('search.says_what_it_left_out', async (t) => {
  const root = ownerRoot(t);
  for (const f of ['a', 'b', 'c', '.git', 'closed', 'locked']) mkdirSync(join(root, f));
  for (const f of ['a/1', 'b/2', 'c/3']) writeFileSync(join(root, f), 'word');
  writeFileSync(join(root, '.env'), 'word');
  chmodSync(join(root, 'locked'), 0);
  const mayEnter = (p: string): boolean => !/closed|[.]env/.test(p);
  const o = { clock: systemClock, mayEnter, signal: NEVER };
  const q = { query: 'word', in: 'content' as const, regex: false, limit: 50 };
  const all = await search(root, q, o);
  chmodSync(join(root, 'locked'), 0o700);
  assert.deepEqual([all.matches.length, all.skipped, all.skippedFolders], [3, 1, 3]);
  assert.deepEqual([all.truncated, all.isCut], [false, false]);
  // The last folder is behind the most that one search looks at.
  const some = await search(root, q, { ...o, most: 9 });
  assert.deepEqual([some.matches.length, some.truncated, some.isCut], [2, true, true]);
  const none = await search(root, { ...q, query: 'nowhere' }, { ...o, most: 9 });
  assert.deepEqual([none.matches, none.truncated], [[], true]);
});

test('search.endless_pattern', async (t) => {
  const root = ownerRoot(t);
  writeFileSync(join(root, 'a'), `${'a'.repeat(60)}!`);
  // Its clock is ahead, so that nobody waits the 5 seconds.
  const clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms: number, fn: () => void) => systemClock.setTimer(ms / 20, fn),
  };
  const o = { clock, mayEnter: () => true, signal: NEVER };
  await assert.rejects(
    search(root, { query: '^(a+)+$', in: 'content', regex: true, limit: 5 }, o),
    /takes too long/,
  );
});
