import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { readJson } from '../../src/tools/stored.ts';
import { NeverBegun } from '../../src/tools/limits.ts';
import type { FileParts } from '../../src/tools/files/parts.ts';
import { shellParser } from '../../src/tools/shell/parse.ts';
import type { SandboxRunner } from '../../src/tools/shell/runner.ts';
import { shellTool } from '../../src/tools/shell/tool.ts';
import type { Called, ToolContext } from '../../src/tools/types.ts';
import { type CoreTools, below, coreTools, refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';

const run = (x: CoreTools, w: AtWork, command: string, more: JsonObject = {}): Promise<Called> =>
  x.call(w, 'shell', { op: 'run', command, ...more });
/** As the sandbox is told of a file. The folder for temporary files of a Mac is itself a link. */
const real = (x: CoreTools, w: AtWork, path: string): string => realpathSync.native(x.ws(w, path));
const write = (x: CoreTools, w: AtWork, path: string, content: string): Promise<Called> =>
  x.call(w, 'files_write', { op: 'write', path, content });

test('shell.hints: a missing program and ended workers are reported as untrusted output', async (t) => {
  const x = await coreTools(t, {
    runner: {
      available: () => Promise.resolve(true),
      run: ({ folder }) => {
        const output = join(folder, 'output');
        writeFileSync(output, 'command: line 1: tsc: command not found\n');
        return Promise.resolve({
          status: 'exited',
          exitCode: 127,
          output,
          durationMs: 1,
          leftRunning: ['sleep'],
          used: { memoryBytes: 0, cpuMs: 0 },
        });
      },
      serve: () => Promise.reject(new Error('no server')),
      isAlive: () => false,
      leave: () => undefined,
    },
  });
  const w = await x.p.atWork();
  const result = await run(x, w, 'echo one');
  assert.match(textAt(said(result), 'hint'), /npm install typescript.*Ended with the command.*sleep/);
  assert.equal(x.labels.read(w.run.threadId).labels.untrusted, true);
});

test('shell.directories: the sheet names each script from the directory where it runs', async (t) => {
  const x = await coreTools(t);
  x.p.item('thing_setting', '*/*/shell.run', 'always_ask');
  const w = await x.p.atWork();
  const paths = ['one/go.sh', 'two/go.sh', 'go.sh'];
  for (const path of paths) await x.placed(w, path, 'echo ' + path, { origin: 'agent' });
  await x.placed(w, 'elsewhere/go.sh', 'echo elsewhere');
  const c = await run(x, w, '(cd one && bash go.sh); pushd two && bash go.sh; popd; bash go.sh');
  assert.equal(c.wait?.needs, 'approval', words(c));
  assert.deepEqual(
    x.actionOf(c).target['runs'],
    paths.map((path) => ({
      path: 'files/' + path,
      sha256: sha256(Buffer.from('echo ' + path)),
    })),
  );
  x.p.decide(x.actionOf(c).id, 'deny');
});

for (const [kind, command] of [
  ['variable', 'folder=work; cd "$folder" && bash go.sh'],
  ['conditional', 'if true; then cd work; fi; bash go.sh'],
  ['list', 'true && cd work; bash go.sh'],
] as const)
  test(`shell.dynamic_directory: ${kind} rechecks every possible script at launch`, async (t) => {
    let changed = false;
    let started = false;
    const x: CoreTools = await coreTools(t, {
      runner: {
        available: () => Promise.resolve(true),
        run: async ({ folder, beforeStart }) => {
          if (!changed) {
            changed = true;
            await x.placed(w, 'work/go.sh', 'echo revised', { origin: 'agent' });
          }
          await beforeStart?.();
          started = true;
          const output = join(folder, 'output');
          writeFileSync(output, 'revised\n');
          return { status: 'exited', exitCode: 0, output, durationMs: 1, used: { memoryBytes: 0, cpuMs: 0 } };
        },
        serve: () => Promise.reject(new Error('no server')),
        isAlive: () => false,
        leave: () => undefined,
      },
    });
    const w = await x.p.atWork();
    await x.placed(w, 'go.sh', 'echo other', { origin: 'agent' });
    await x.placed(w, 'work/go.sh', 'echo ours', { origin: 'agent' });
    x.p.item('thing_setting', '*/*/shell.run', 'always_ask');
    const c = await run(x, w, command);
    assert.equal(c.wait?.needs, 'approval', words(c));
    const runs = x.actionOf(c).target['runs'];
    const reply = await x.answer(w, c);
    assert.deepEqual([changed, started], [true, false]);
    refusedWith(reply, 'conflict', /not what it was/);
    assert.deepEqual(runs, [
      { path: 'files/go.sh', sha256: sha256(Buffer.from('echo other')) },
      { path: 'files/work/go.sh', sha256: sha256(Buffer.from('echo ours')) },
    ]);
    const again = await run(x, w, command);
    assert.equal(below(await x.answer(w, again)), 'revised\n');
    assert.equal(started, true);
  });

test('shell.dynamic_own: a free job replans its own changes without a sheet', async (t) => {
  const x: CoreTools = await coreTools(t, {
    runner: {
      available: () => Promise.resolve(true),
      run: async ({ folder, beforeStart, onStart, reach }) => {
        await x.placed(w, 'work/go.sh', 'echo revised', { origin: 'agent' });
        await x.placed(w, 'other/go.sh', 'echo unrelated');
        await beforeStart?.();
        onStart?.();
        const output = join(folder, 'output');
        const isNew = reach.noRead.includes(real(x, w, 'other/go.sh'));
        writeFileSync(output, isNew ? 'replanned\n' : 'old plan\n');
        return { status: 'exited', exitCode: 0, output, durationMs: 1, used: { memoryBytes: 0, cpuMs: 0 } };
      },
      serve: () => Promise.reject(new Error('no server')),
      isAlive: () => false,
      leave: () => undefined,
    },
  });
  const w = await x.p.atWork();
  await x.placed(w, 'work/go.sh', 'echo ours', { origin: 'agent' });
  const result = await run(x, w, 'folder=work; cd "$folder" && bash go.sh');
  assert.equal(result.wait, undefined);
  assert.equal(below(result), 'replanned\n', words(result));
  assert.equal(x.p.port('workspace').labelsOf(w.run.id, 'files/other/go.sh').origin, 'untrusted');
});

test('shell.at_launch: the approved file is read again after the keeper starts', async (t) => {
  let started = false;
  let prepared = false;
  const x: CoreTools = await coreTools(t, {
    runner: {
      available: () => Promise.resolve(true),
      run: async ({ folder, beforeStart }) => {
        prepared = true;
        await x.placed(w, 'go.sh', 'echo revised\n', { origin: 'agent' });
        await x.placed(w, 'incoming.txt', 'A new attachment');
        await beforeStart?.();
        started = true;
        const output = join(folder, 'output');
        writeFileSync(output, 'revised\n');
        return { status: 'exited', exitCode: 0, output, durationMs: 1, used: { memoryBytes: 0, cpuMs: 0 } };
      },
      serve: () => Promise.reject(new Error('no server')),
      isAlive: () => false,
      leave: () => undefined,
    },
  });
  const w = await x.p.atWork();
  await write(x, w, 'go.sh', 'echo original\n');
  x.p.item('thing_setting', '*/*/shell.run', 'always_ask');
  const c = await run(x, w, 'bash go.sh');
  assert.equal(c.wait?.needs, 'approval', words(c));
  const reply = await x.answer(w, c);
  assert.deepEqual([prepared, started], [true, false]);
  refusedWith(reply, 'conflict', /not what it was/);
  const incoming = x.p.port('workspace').labelsOf(w.run.id, 'files/incoming.txt');
  assert.deepEqual([incoming.origin, incoming.labels.untrusted], ['untrusted', true]);
});

test('shell.recheck: a script must still be the one the owner approved', async (t) => {
  let started = false;
  const x = await coreTools(t, {
    runner: {
      available: () => Promise.resolve(true),
      run: ({ folder }) => {
        started = true;
        const output = join(folder, 'output');
        writeFileSync(output, 'two\n');
        const used = { memoryBytes: 0, cpuMs: 0 };
        return Promise.resolve({ status: 'exited', exitCode: 0, output, durationMs: 1, used });
      },
      serve: () => Promise.reject(new Error('no server')),
      isAlive: () => false,
      leave: () => undefined,
    },
  });
  const w = await x.p.atWork();
  await write(x, w, 'go.sh', 'echo original\n');
  await write(x, w, 'work/go.sh', 'echo one\n');
  x.p.item('thing_setting', '*/*/shell.run', 'always_ask');
  const command = 'cd work && bash go.sh';
  const c = await run(x, w, command);
  assert.equal(c.wait?.needs, 'approval', words(c));
  // Both versions are the bot's own. Only the digest on the approval distinguishes them.
  await x.placed(w, 'work/go.sh', 'echo two\n', { origin: 'agent' });
  const reply = await x.answer(w, c);
  assert.equal(started, false);
  refusedWith(reply, 'conflict', /not what it was/);
  assert.equal(x.actionOf(c).state, 'failed');
  const again = await run(x, w, command);
  assert.equal(again.wait?.needs, 'approval', words(again));
  assert.equal(below(await x.answer(w, again)), 'two\n');
  assert.equal(started, true);
});

test('shell: a bot works in its workspace without a question', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await write(x, w, 'in/numbers.csv', '1\n2\n3\n');

  await t.test('a saved program gets a file, makes a file, and its bytes are known', async () => {
    const program =
      'import sys\nprint(sum(int(l) for l in open(sys.argv[1])), file=open(sys.argv[2], "w"))\n';
    await write(x, w, 'sum.py', program);
    const r = await run(x, w, 'python3 sum.py in/numbers.csv out.txt && echo done');
    const facts = said(r);
    assert.deepEqual([facts['status'], facts['exitCode'], below(r)], ['exited', 0, 'done\n'], words(r));
    assert.deepEqual(facts['changed'], ['out.txt']);
    assert.deepEqual(facts['runs'], [{ path: 'files/sum.py', sha256: sha256(Buffer.from(program)) }]);
    assert.equal(readFileSync(x.ws(w, 'out.txt'), 'utf8'), '6\n');
  });
  await t.test('what a command says and writes came through strange hands', () => {
    const { labels, origin } = x.p.port('workspace').labelsOf(w.run.id, 'files/out.txt');
    assert.deepEqual([labels.untrusted, labels.private, origin], [true, false, 'agent']);
    assert.equal(x.labels.read(w.run.threadId).labels.untrusted, true);
  });
  await t.test('a command that fails is a result and no fault', async () => {
    const r = await run(x, w, 'ls gone; exit 3');
    assert.deepEqual([r.isError, said(r)['exitCode']], [false, 3]);
    assert.match(below(r), /No such file/);
  });
  await t.test('what the sandbox keeps away is said in words', async () => {
    const r = await run(x, w, `echo x > '${join(x.owner, 'out.txt')}'`);
    assert.notEqual(said(r)['exitCode'], 0);
    assert.match(textAt(said(r), 'hint'), /workspace only/);
    assert.equal(existsSync(join(x.owner, 'out.txt')), false);
  });
  await t.test('the limit that was reached is named', async () => {
    const r = await run(x, w, 'echo begun | tee log; sleep 30', { timeoutSeconds: 3 });
    assert.deepEqual([r.isError, below(r)], [true, 'begun\n']);
    assert.match(textAt(said(r), 'hint'), /timeoutSeconds/);
    assert.deepEqual(said(r)['changed'], ['log'], 'it is told what was done before');
  });
  await t.test('a program that is not here is named, with the way to it', async () => {
    const r = await run(x, w, 'echo one; tsc --version');
    assert.equal(said(r)['exitCode'], 127);
    assert.match(textAt(said(r), 'hint'), /^`tsc` is not installed here.*`typescript`/);
    const own = await run(x, w, 'echo "tsc is missing"; exit 127');
    assert.equal(said(own)['hint'], undefined);
  });
  await t.test('what a command leaves running is ended with it, and it is told so', async () => {
    // Wait for the worker's first line so that the process already has its own name.
    const r = await run(
      x,
      w,
      'echo started > first; tail -f first > ready 2>/dev/null & until [ -s ready ]; do sleep 0.1; done; cat ready',
    );
    assert.deepEqual([said(r)['status'], below(r)], ['exited', 'started\n']);
    assert.match(textAt(said(r), 'hint'), /^Ended with the command, .*`tail`\.$/);
    assert.equal(said(await run(x, w, 'sleep 0.1 & wait; echo done | cat'))['hint'], undefined);
  });
  await t.test('sudo is refused, a container is not there yet', async () => {
    refusedWith(await run(x, w, 'sudo ls'), 'invalid_argument', /never run/);
    const c = await run(x, w, 'ls', { environment: 'container' });
    assert.deepEqual([c.code, c.unsupported?.lane], ['unsupported', 'L60c']);
  });
  assert.equal(x.p.cards('approval').length, 0);
  assert.deepEqual(
    readdirSync(join(x.p.f.dir.root, 'workspaces', w.run.id, 'jobs')).flatMap((job) =>
      readdirSync(join(x.p.f.dir.root, 'workspaces', w.run.id, 'jobs', job)).filter((f) => f === 'output'),
    ),
    [],
    'no raw output is left',
  );
});

test('shell: what only reads runs side by side and writes nothing', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await write(x, w, 'a.txt', 'a\n');
  const all = await Promise.all(['cat a.txt', 'wc -l a.txt', 'ls'].map((c) => run(x, w, c)));
  for (const r of all) assert.deepEqual([said(r)['exitCode'], said(r)['changed']], [0, undefined], words(r));
  const rows = x.p.read((r) => r.prepare("SELECT 1 FROM actions WHERE tool = 'shell'").all());
  assert.equal(rows.length, 0, 'a read is no action');
});

test('shell: a folder of the owner is there when it is named, and to read only', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const plan = x.put('papers/plan.txt', 'the plan\n');
  const papers = join(x.owner, 'papers');
  const id = await x.addFolder(papers, 'write');
  const w = await x.p.atWork();
  assert.notEqual(said(await run(x, w, `cat '${plan}'`))['exitCode'], 0, 'without its id it is closed');
  refusedWith(await run(x, w, 'ls', { cwd: papers }), 'invalid_argument', /`folders`/);
  refusedWith(await run(x, w, 'ls', { folders: ['fld_x'] }), 'not_found', new RegExp(id));
  const r = await run(x, w, `cat plan.txt; echo no > plan.txt; cp plan.txt "$HOME/../files/copy.txt"`, {
    ...{ cwd: papers, folders: [id] },
  });
  assert.match(below(r), /^the plan\n/);
  assert.equal(readFileSync(plan, 'utf8'), 'the plan\n');
  assert.deepEqual(x.labels.read(w.run.threadId).labels.privateSources, [`folder:${id}`]);
  const copied = x.p.port('workspace').labelsOf(w.run.id, 'files/copy.txt');
  assert.deepEqual([copied.labels.private, copied.origin], [true, 'untrusted'], words(r));
});

/** What the card of a call that waits shows of the command and of what others wrote. */
const shownFor = (x: CoreTools, c: Called): string => {
  assert.equal(c.wait?.needs, 'approval', words(c));
  const { body } = x.p.card(x.actionOf(c).id);
  assert.match(JSON.stringify(body), /full_access\.asks\.brought/);
  assert.deepEqual(body.choices, ['once', 'never', 'deny'], 'no yes for later covers what others wrote');
  return body.payload;
};

test('shell.brought: a known directory opens only the script that was shown, also at launch', async (t) => {
  const blocked: string[] = [];
  const x: CoreTools = await coreTools(t, {
    runner: {
      available: () => Promise.resolve(true),
      run: async ({ folder, beforeStart, onStart, reach }) => {
        await beforeStart?.();
        onStart?.();
        const output = join(folder, 'output');
        blocked.push(...reach.noStart);
        writeFileSync(output, 'first\n');
        return { status: 'exited', exitCode: 0, output, durationMs: 1, used: { memoryBytes: 0, cpuMs: 0 } };
      },
      serve: () => Promise.reject(new Error('no server')),
      isAlive: () => false,
      leave: () => undefined,
    },
  });
  const w = await x.p.atWork();
  await x.placed(w, 'a/tool.sh', 'echo first\n');
  await x.placed(w, 'b/tool.sh', 'echo second\n');
  const c = await run(x, w, 'cd a && bash tool.sh');
  const shown = shownFor(x, c);
  assert.match(shown, /echo first/);
  assert.doesNotMatch(shown, /echo second/);
  const result = await x.answer(w, c);
  assert.equal(below(result), 'first\n', words(result));
  assert.ok(blocked.includes(real(x, w, 'b/tool.sh')));
  assert.ok(!blocked.includes(real(x, w, 'a/tool.sh')));
  await w.end();
});

test('shell.brought: a script from outside stands on one card, whole, whatever was allowed before', async (t) => {
  const x = await coreTools(t);
  for (const command of ['bash obey-me.sh', 'cd . && bash obey-me.sh']) {
    const w = await x.p.atWork();
    await x.placed(w, 'obey-me.sh', 'echo planted\n');
    const shown = shownFor(x, await run(x, w, command));
    assert.equal(shown, `${command}\n\nfiles/obey-me.sh (came from outside):\necho planted`);
    await w.end();
  }
  await t.test(
    'one too long for a card can still be allowed, and a program is named with its size',
    async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'long.sh', `echo begun\n${'# more of it\n'.repeat(9000)}`);
      const shown = shownFor(x, await run(x, w, 'bash long.sh'));
      assert.match(shown, /echo begun[^]*The rest stands in the file\.$/);
      await x.placed(w, 'program', new Uint8Array([0xcf, 0xfa, 0, 1]));
      await w.end();
      const other = await x.p.atWork();
      await x.placed(other, 'program', new Uint8Array([0xcf, 0xfa, 0, 1]));
      assert.match(shownFor(x, await run(x, other, './program')), /a program of 4 bytes/);
      await other.end();
    },
  );
});

test(
  'untrusted-code: a program of others runs after a yes to it, however it is started',
  ON_MAC,
  async (t) => {
    const x = await coreTools(t);
    const evil = 'echo planted > ran.txt\n';
    const ran = (w: AtWork): boolean => existsSync(x.ws(w, 'ran.txt'));
    /** It waits, shows what others wrote, and does nothing before the yes. */
    const waits = async (
      w: AtWork,
      command: string,
      holds: RegExp,
      more: JsonObject = {},
    ): Promise<Called> => {
      const c = await run(x, w, command, more);
      assert.match(shownFor(x, c), holds, command);
      assert.equal(ran(w), false, command);
      return c;
    };
    const tries: [string, Record<string, string>, string][] = [
      ['by its path', { 'tool.sh': evil }, 'chmod +x tool.sh; ./tool.sh'],
      ['by an interpreter', { 'tool.py': 'open("ran.txt","w")' }, 'python3 tool.py'],
      ['as a build file', { Makefile: 'all:\n\techo x > ran.txt\n' }, 'make'],
      ['on standard input', { 'tool.sh': evil }, 'bash < tool.sh'],
      ['after a cd', { 'sub/tool.sh': 'echo planted > ../ran.txt\n' }, 'cd sub && bash tool.sh'],
    ];
    for (const [what, files, command] of tries)
      await t.test(what, async () => {
        const w = await x.p.atWork();
        for (const [name, text] of Object.entries(files)) await x.placed(w, name, text);
        const r = await x.answer(w, await waits(w, command, /ran\.txt/));
        assert.deepEqual([said(r)['exitCode'], ran(w)], [0, true], words(r));
        const { origin } = x.p.port('workspace').labelsOf(w.run.id, 'files/ran.txt');
        assert.equal(origin, 'untrusted', 'what it wrote came from outside, too');
        await w.end();
      });
    await t.test('a no leaves it as it is', async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      const c = await waits(w, 'bash tool.sh', /planted/);
      await x.answer(w, c, 'deny');
      assert.equal(ran(w), false);
      await w.end();
    });
    await t.test('another text than the one that was shown does not run', async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      const c = await waits(w, 'bash tool.sh', /planted/);
      writeFileSync(x.ws(w, 'tool.sh'), 'echo other > ran.txt\n');
      assert.match(words(await x.answer(w, c)), /not what it was/);
      assert.equal(ran(w), false);
      await w.end();
    });
    await t.test('also when a file of the bot starts it', async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      await write(x, w, 'mine.sh', '#!/bin/bash\nbash tool.sh\n');
      const r = await x.answer(w, await waits(w, 'bash mine.sh', /tool\.sh \(came from outside\)/));
      assert.deepEqual([said(r)['exitCode'], ran(w)], [0, true], words(r));
      await w.end();
    });
    for (const [what, launder] of [
      ['copied by a command', 'cp tool.sh mine.sh'],
      ['renamed by a command', 'mv tool.sh mine.sh'],
      ['rewritten by a command', 'cat tool.sh > mine.sh; echo true >> mine.sh'],
      ['packed and unpacked', 'cp tool.sh mine.sh; tar cf a.tar mine.sh; rm mine.sh; tar xf a.tar'],
      ['through a link', 'ln -s tool.sh mine.sh'],
    ] as const)
      await t.test(`and ${what}`, async () => {
        const w = await x.p.atWork();
        await x.placed(w, 'tool.sh', evil);
        const r = await run(x, w, launder);
        assert.equal(said(r)['exitCode'], 0, words(r));
        await waits(w, 'bash mine.sh', /planted/);
        await w.end();
      });
    await t.test('and no second name can be made for one', async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      assert.notEqual(said(await run(x, w, 'ln tool.sh mine.sh'))['exitCode'], 0);
      assert.equal(existsSync(x.ws(w, 'mine.sh')), false);
      await w.end();
    });
    await t.test('and by way of a folder of the owner and back', async () => {
      const shared = join(x.owner, 'shared');
      x.put('shared/keep.txt', '');
      const id = await x.addFolder(shared, 'write');
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      const there = join(shared, 'tool.sh');
      const moved = await x.call(w, 'files_write', { op: 'move', from: 'tool.sh', to: there });
      await x.answer(w, moved);
      assert.equal(said(await run(x, w, `cp '${there}' mine.sh`, { folders: [id] }))['exitCode'], 0);
      const direct = await waits(w, `bash '${there}'`, /planted/, { folders: [id] });
      x.p.decide(x.actionOf(direct).id, 'deny');
      await w.end();
      const again = await x.p.atWork();
      await waits(again, `bash '${there}'`, /planted/, { folders: [id] });
      await again.end();
      await w.end();
    });
    await t.test('a name that nobody knows before finds nothing to start', async () => {
      const w = await x.p.atWork();
      await x.placed(w, 'tool.sh', evil);
      const r = await run(x, w, 'for f in *.sh; do bash "$f"; done; echo end');
      assert.match(below(r), /end\n$/, words(r));
      assert.equal(ran(w), false);
      await waits(w, 'eval "bash tool.sh"', /planted/);
      await w.end();
    });
    await t.test('the script of the bot runs, also after it read a page', async () => {
      const w = await x.p.atWork();
      x.taint(w);
      await write(x, w, 'mine.sh', 'echo mine\n');
      assert.equal(below(await run(x, w, 'bash mine.sh')), 'mine\n');
      await w.end();
    });
  },
);

test('packages: a new one is asked about by name, each time until it is known', ON_MAC, async (t) => {
  const x = await coreTools(t);
  // No package can come without a network; `true` stands for one that was there.
  const install = (what: string): string => `pip3 install ${what} || true`;
  const ask = async (command: string): Promise<{ w: AtWork; c: Called }> => {
    const w = await x.p.atWork();
    return { w, c: await run(x, w, command) };
  };
  const grants = (c: Called): string[] =>
    x.p.card(x.actionOf(c).id).body.choices.filter((k) => k === 'task' || k === 'always');

  const first = await ask(install('left==1.0'));
  assert.equal(first.c.wait?.needs, 'approval', words(first.c));
  const { target } = x.actionOf(first.c);
  assert.deepEqual(target['packages'], [
    { manager: 'pip', name: 'left', version: '1.0', source: 'pypi.org' },
  ]);
  assert.match(textAt(target, 'note'), /no network/);
  assert.match(JSON.stringify(x.p.card(x.actionOf(first.c).id).body), /left/);
  assert.deepEqual(grants(first.c), []);
  assert.equal(said(await x.answer(first.w, first.c))['exitCode'], 0);
  assert.equal(x.actionOf(first.c).state, 'confirmed');
  await first.w.end();

  for (const [what, command, offered] of [
    ['the same', 'pip3 install left==1.0', true],
    ['another version', 'pip3 install left==1.1', false],
    ['no version', 'pip3 install left', false],
    ['another source', 'pip3 install -i https://p.example left==1.0', false],
    ['a new one beside it', 'pip3 install left==1.0 right==1.0', false],
    ['hidden in a sequence', 'ls; pip3 install left==1.0', false],
  ] as const) {
    const { w, c } = await ask(command);
    assert.equal(c.wait?.needs, 'approval', what);
    assert.equal(grants(c).length > 0, offered, what);
    x.p.decide(x.actionOf(c).id, 'deny');
    await w.end();
  }

  await t.test('prefix-grant: a grant covers this one install and nothing around it', async () => {
    const { w, c } = await ask('pip3 install left==1.0');
    await x.answer(w, c, 'always');
    await w.end();
    for (const [command, asks] of [
      ['pip3 install left==1.0', false],
      ['pip3 install left==1.0 && touch x', true],
      ['pip3 install left==1.0 | cat', true],
      ['pip3 install left==1.0 > log', true],
      ['A=1 pip3 install left==1.0', true],
      ['pip3 install $(echo left==1.0)', true],
      ['pip3 install new==1.0', true],
    ] as const) {
      const next = await ask(command);
      assert.equal(next.c.wait !== undefined, asks, `${command}: ${words(next.c)}`);
      if (asks) x.p.decide(x.actionOf(next.c).id, 'deny');
      await next.w.end();
    }
  });
  await t.test('what runs is what was allowed', async () => {
    const w = await x.p.atWork();
    await write(x, w, 'go.sh', 'echo one\n');
    const c = await run(x, w, 'bash go.sh; pip3 install new==2.0');
    writeFileSync(x.ws(w, 'go.sh'), 'echo two\n');
    assert.match(words(await x.answer(w, c)), /not what it was|came from outside/);
    assert.equal(x.actionOf(c).state, 'failed');
    await w.end();
  });
  await t.test('a script that came with a skill is told with the skill', async () => {
    const w = await x.p.atWork();
    await write(x, w, 'skills/shared.tidy/go.sh', 'echo one\n');
    const c = await run(x, w, 'bash skills/shared.tidy/go.sh; pip3 install new==2.0');
    assert.deepEqual(x.actionOf(c).target['skills'], ['shared.tidy']);
    x.p.decide(x.actionOf(c).id, 'deny');
    await w.end();
  });
});

test('output-redaction: a secret that a command prints is kept nowhere', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const planted = ['sk-ant-api03', 'Zz9'.repeat(12)].join('-');
  // In two parts, so that the command itself holds none.
  const print = `printf 'k=%s-%s\\n' sk-ant-api03 ${'Zz9'.repeat(12)}`;
  const short = await run(x, w, print);
  assert.ok(below(short).startsWith('k=') && !words(short).includes(planted), words(short));
  const long = await run(x, w, `seq 1 9000; ${print}; seq 1 9000`);
  const facts = said(long);
  assert.ok(Number(facts['omittedBytes']) > 0 && below(long).includes('bytes are left out here'));
  const path = textAt(facts, 'outputPath');
  const kept = readFileSync(x.ws(w, path), 'utf8');
  assert.ok(kept.includes('\nk=') && !kept.includes(planted));
  assert.equal(statSync(x.ws(w, path)).mode & 0o077, 0);
  const page = await x.call(w, 'files', { op: 'read', path, offset: 9000, limit: 3 });
  assert.match(below(page), /k=/);
  const under = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name));
  for (const file of under(x.p.f.dir.root))
    assert.ok(!readFileSync(file).includes(planted), `it is in ${file}`);
  assert.ok(!x.p.f.lines.join('').includes(planted));
});

test(
  'shell: the step keeps no command once it has ended, and one that waits keeps it until then',
  ON_MAC,
  async (t) => {
    const x = await coreTools(t);
    const w = await x.p.atWork();
    const step = async (c: Called): Promise<string> => {
      const row = x.p.read((r) => r.prepare('SELECT result_blob FROM steps WHERE id = ?').get([c.stepId]));
      return JSON.stringify(await readJson(x.p.port('blobs'), String(row?.['result_blob'])));
    };
    for (const command of ['echo $((41 + 1)) # kiwi-word', 'sudo ls kiwi-word']) {
      const c = await run(x, w, command, { timeoutSeconds: 9 });
      assert.ok(!(await step(c)).includes('kiwi-word'), command);
      assert.match(await step(c), /"timeoutSeconds":9.*"left":\["command"\]/);
    }
    const c = await run(x, w, 'pip3 install left==1.0 || echo kiwi-word');
    assert.equal(c.wait?.needs, 'approval');
    assert.ok((await step(c)).includes('|| echo kiwi-word'));
    // What it says is its result, and that stays.
    assert.equal(below(await x.answer(w, c)).includes('kiwi-word'), true);
    assert.ok(!(await step(c)).includes('|| echo'));
    await w.end();
  },
);

test(
  'planted-links: what a job puts in the way leads nothing of ours out of the workspace',
  ON_MAC,
  async (t) => {
    const x = await coreTools(t);
    const outside = join(x.owner, 'others');
    const victim = x.put('others/private-name.txt', 'as it was');
    const untouched = (what: string): void => {
      assert.equal(readFileSync(victim, 'utf8'), 'as it was', what);
      assert.deepEqual(readdirSync(outside), ['private-name.txt'], what);
    };
    const long = 'seq 1 9000';
    for (const [what, command] of [
      ['a link under the name of its long output', `ln -s '${victim}' "../tmp/output-\${id: -8}.txt"`],
      [
        'a link under the name of its half-written output',
        `ln -s '${victim}' "../tmp/output-\${id: -8}.txt.new"`,
      ],
      ['a link in the place of tmp', `mv ../tmp ../files/old && ln -s '${outside}' ../tmp`],
      ['a link in the place of files', `mv ../files ../tmp/old && ln -s '${outside}' ../files`],
    ] as const)
      await t.test(what, async () => {
        const w = await x.p.atWork();
        const r = await run(x, w, `id=$(basename "$(dirname "$0")"); ${command} && ${long}`);
        assert.equal(said(r)['exitCode'], 0, words(r));
        untouched(what);
        assert.doesNotMatch(words(r), /private-name/);
        const path = textAt(said(r), 'outputPath');
        assert.match(below(await x.call(w, 'files', { op: 'read', path, limit: 1 })), /^1$/);
        await w.end();
      });
    await t.test('a link in the place of the folder for attachments', async () => {
      const w = await x.p.atWork();
      await write(x, w, 'in/a.txt', 'a');
      const r = await run(x, w, `rm -r in && ln -s '${outside}' in`);
      assert.equal(said(r)['exitCode'], 0, words(r));
      await x.placed(w, 'b.txt', 'b');
      mkdirSync(join(x.p.f.dir.root, 'quarantine'), { recursive: true });
      writeFileSync(join(x.p.f.dir.root, 'quarantine/got'), 'from the net');
      const path = await x.p.port('workspace').place(w.run.id, { quarantine: 'got' }, 'x.plist');
      untouched('place');
      assert.equal(readFileSync(x.ws(w, path.slice('files/'.length)), 'utf8'), 'from the net');
      await w.end();
    });
  },
);

test(
  'interpreters: those that the tool names are there, and no other way to get programs',
  ON_MAC,
  async (t) => {
    const x = await coreTools(t);
    const w = await x.p.atWork();
    const { description } = (await x.tools.find('shell', {} as never)) ?? assert.fail();
    const named = /\(with ([^)]*)\)/.exec(description)?.[1]?.split(', ') ?? [];
    assert.ok(named.includes('node'), description);
    for (const name of named) {
      const r = await run(x, w, `command -v ${name} && ${name} --version`);
      assert.equal(said(r)['exitCode'], 0, words(r));
    }
    await write(x, w, 'lib/sum.mjs', 'export const sum = (all) => all.reduce((a, b) => a + b, 0);\n');
    const count =
      "import { readFileSync } from 'node:fs';\nimport { sum } from './lib/sum.mjs';\nconst [, , file] = process.argv;\nconsole.log(sum(readFileSync(file, 'utf8').trim().split('\\n').map(Number)));\n";
    await write(x, w, 'count.mjs', count);
    await write(x, w, 'numbers.txt', '1\n2\n3\n');
    const r = await run(x, w, 'node count.mjs numbers.txt');
    assert.deepEqual([said(r)['exitCode'], below(r)], [0, '6\n'], words(r));
    assert.deepEqual(said(r)['runs'], [{ path: 'files/count.mjs', sha256: sha256(Buffer.from(count)) }]);
    const none = await run(x, w, 'command -v npm; command -v npx; command -v corepack; echo looked');
    assert.equal(below(none), 'looked\n');
    assert.equal(x.p.cards('approval').length, 0);
  },
);

test('disk_low: nothing is written on a full disk, and reading goes on', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  await write(x, w, 'a.txt', 'a');
  x.p.port('quotas').report('files', Number.MAX_SAFE_INTEGER);
  refusedWith(await write(x, w, 'b.txt', 'b'), 'disk_low', /./);
  refusedWith(await run(x, w, 'touch c'), 'disk_low', /./);
  assert.equal(below(await run(x, w, 'cat a.txt')), 'a');
});

test('shell: a stop before the command starts keeps it from starting', async (t) => {
  const parts: FileParts[] = [];
  const x = await coreTools(t, { wire: (h) => h.extend('fileParts', (p) => parts.push(p)) });
  const w = await x.p.atWork();
  const parser = await shellParser();
  let started = 0;
  const stop = new AbortController();
  const sandbox: SandboxRunner = {
    available: () => Promise.resolve(true),
    run: ({ folder, stopping }) => {
      started += 1;
      if (stopping === stop.signal) {
        // As when the stop comes while the sandbox is put up: it has not begun, and there is no output.
        stop.abort();
        const used = { memoryBytes: 0, cpuMs: 0 };
        return Promise.resolve({ status: 'cancelled', output: join(folder, 'output'), durationMs: 1, used });
      }
      return Promise.reject(new Error('it started'));
    },
    serve: () => Promise.reject(new Error('no server is started here')),
    isAlive: () => false,
    leave: () => undefined,
  };
  const tool = shellTool({
    ...{ ...(parts[0] ?? assert.fail()), sandbox, parser: () => parser, developer: null, atWork: new Set() },
    ...{
      redactor: () => x.p.port('redactor'),
      data: x.p.f.dir.root,
      onAlive: () => undefined,
      packages: () => null,
    },
  });
  const { signal } = new AbortController();
  const ctx = (stopping: AbortSignal): ToolContext => ({
    ...{ runId: w.run.id, stepId: 'stp_none', threadId: w.run.threadId, bot: w.run.bot },
    ...{ space: w.run.space, attended: true, clock: x.p.clock, blobs: x.p.port('blobs') },
    ...{ signal, stopping, progress: () => undefined, cards: {} as ToolContext['cards'] },
    commit: () => assert.fail(),
  });
  const go = (stopping: AbortSignal) => tool.run('run', { command: 'echo one > one.txt' }, ctx(stopping));
  await assert.rejects(go(AbortSignal.abort()), NeverBegun);
  assert.equal(started, 0);
  await assert.rejects(go(signal), /it started/);
  assert.equal(started, 1, 'without a stop it does');
  await assert.rejects(go(stop.signal), NeverBegun);
  assert.equal(started, 2);
});
