import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { NotSent } from '../../src/mcp/client.ts';
import { type LocalServer, readConfig } from '../../src/mcp/config.ts';
import { IDLE_MS, LocalServers, type LocalSpec, MOST_AT_ONCE, type Whose } from '../../src/mcp/local.ts';
import type { Clock } from '../../src/ports.ts';
import { developerTools } from '../../src/tools/shell/developer.ts';
import type { JobResult, SandboxRunner } from '../../src/tools/shell/runner.ts';
import type { EgressProxy } from '../../src/web/egress/proxy.ts';
import { writeStdioServer } from '../fakes/mcp-server.ts';
import { coreTools, words } from '../support/core-tools.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { isSecret } from '../support/real-redactor.ts';
import { onMac } from '../../../tools/src/skips.ts';

const BAD_KEEPER = join(import.meta.dirname, '../support/bad-keeper.ts');
const CANARY = 'canary-of-a-token-0123456789';
const o = (timeoutMs = 20_000) => ({ signal: new AbortController().signal, timeoutMs });

function lab(
  t: TestContext,
  more: {
    proxy?: EgressProxy;
    ready?: () => Promise<unknown>;
    isLinked?: boolean;
    sandbox?: SandboxRunner;
    clock?: Clock;
    /** Where the folders of the programs lie, in place of the lab's own. */
    jobs?: string;
  } = {},
) {
  // The programs end before their folder goes: one that still starts would write into it, and then nobody would end them.
  let made: LocalServers | null = null;
  t.after(() => made?.close());
  const box = sandboxLab(t);
  const link = join(box.root, 'link');
  if (more.isLinked === true) symlinkSync(box.root, link);
  /** Where the daemon believes that its data folder is. */
  const root = more.isLinked === true ? link : box.root;
  const copy = join(root, 'copy');
  writeStdioServer(copy);
  /** Timers of five minutes and more come when the test says so. */
  const long = new Set<() => void>();
  const clock: Clock = {
    ...systemClock,
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer(ms, fn) {
      if (ms < IDLE_MS) return systemClock.setTimer(ms, fn);
      long.add(fn);
      return { cancel: () => void long.delete(fn) };
    },
  };
  const told: string[] = [];
  const jobs = more.jobs ?? join(root, 'ws/connectors/jobs');
  const servers = (made = new LocalServers({
    ...{
      clock: more.clock ?? clock,
      sandbox: () => more.sandbox ?? box.sandbox,
      ready: more.ready ?? (() => Promise.resolve()),
      jobs,
      node: process.execPath,
      developer: developerTools(),
    },
    log: { error: (what: string) => void told.push(what), info: () => undefined },
    proxy: () =>
      more.proxy ?? {
        deviceAt: () => Promise.resolve(null),
        issue: () => Promise.reject(new Error('no network')),
        revoke: () => undefined,
      },
    there: () => null,
    onRefused: (s, host) => void told.push(`refused ${s} ${host}`),
    onChanged: (s) => void told.push(`changed ${s}`),
    onStopped: (s, why) => void told.push(`${why} ${s}`),
    audit: (s, what) => void told.push(`${what} ${s}`),
  }));
  const spec =
    (config: JsonObject, about: Partial<LocalSpec> = {}) =>
    (): Promise<LocalSpec> => {
      const definition = readConfig(
        { mcpServers: { s: { command: 'node', args: ['server.js'], startupTimeoutSec: 10, ...config } } },
        { isSecret, folder: { folderId: 'f', relPath: '' } },
      )[0]?.definition as LocalServer;
      return Promise.resolve({
        ...{ copy, secrets: {}, readRoots: [], writeRoots: [], space: 'work', account: 'acc_1', definition },
        ...{ owner: { layers: [], data: join(root, 'data') } },
        hold: () => ({ signal: new AbortController().signal, release: () => undefined }),
        ...about,
      });
    };
  /** Runs these lines inside the server. */
  const evaluate = (name: string, code: string, s = spec({}), whose?: Whose) =>
    servers.use(
      name,
      s,
      t.signal,
      async (c) => {
        const r = await c.call('eval', { code }, {}, o());
        return ((r['content'] as JsonObject[])[0]?.['text'] ?? '') as string;
      },
      whose,
    );
  const idle = async (): Promise<void> => {
    const names = servers.running();
    later();
    await Promise.all(names.map((s) => servers.stop(s, 'test')));
  };
  /** So long passes, whatever is at work. */
  const later = (): void => {
    for (const fn of [...long]) fn();
  };
  const left = (): string[] => (existsSync(jobs) ? readdirSync(jobs) : []);
  return { ...{ box, copy, servers, told, jobs, spec, evaluate, idle, later, left } };
}
const isRunning = (pid: string): boolean => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
const refusal = (c: string, reason?: string) => (e: unknown) =>
  e instanceof XinuError && e.code === c && (reason === undefined || e.details?.['reason'] === reason);

test('local.lifecycle: one start for many calls, and nothing is left after it rests', ON_MAC, async (t) => {
  const { servers, evaluate, told, idle, left } = lab(t);
  const [pid, again] = await Promise.all([
    evaluate('s', 'return process.pid'),
    evaluate('s', 'return process.pid'),
  ]);
  assert.equal(pid, again);
  assert.deepEqual(told, ['start s']);
  assert.equal(left().length, 1);
  await idle();
  assert.deepEqual([servers.running(), left(), isRunning(pid)], [[], [], false]);
  assert.notEqual(await evaluate('s', 'return process.pid'), pid);
});

/** Runs the server as it is, on any system: for what the rules of the sandbox have no part in. */
const withoutRules: SandboxRunner = {
  available: () => Promise.resolve(true),
  run: () => Promise.reject(new Error('it only serves')),
  isAlive: () => false,
  leave: () => undefined,
  serve({ cwd }) {
    const child = spawn(process.execPath, ['server.js'], { cwd, stdio: 'pipe' });
    const { promise: exited, resolve } = Promise.withResolvers<JobResult>();
    child.on('exit', () =>
      resolve({ status: 'exited', output: '', durationMs: 0, used: { memoryBytes: 0, cpuMs: 0 } }),
    );
    const kill = async (): Promise<void> => {
      child.kill('SIGKILL');
      await exited;
    };
    return Promise.resolve({ stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, exited, kill });
  },
};

test('work.review: a replacement waits for confirmed exit even after another caller times out', async (t) => {
  const clock = new FakeClock();
  const stopped = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const sandbox: SandboxRunner = {
    ...withoutRules,
    async serve(job, signal) {
      const child = await withoutRules.serve(job, signal);
      return {
        ...child,
        async kill() {
          stopped.resolve();
          await release.promise;
          await child.kill();
        },
      };
    },
  };
  const { servers, spec } = lab(t, { clock, sandbox });
  const make = t.mock.fn(spec({}));
  const use = () => servers.use('s', make, t.signal, () => Promise.resolve());
  await use();
  const ending = servers.stop('s', 'test');
  await stopped.promise;
  const attempt = use();
  try {
    await settle();
    assert.equal(make.mock.callCount(), 1);
    const late = assert.rejects(attempt, /still stopping/);
    await clock.advance(30_000);
    await late;
    const cancelled = assert.rejects(use(), refusal('tool_failed'));
    const stoppedAgain = servers.stop('s', 'pause');
    await cancelled;
    const next = use();
    await settle();
    assert.equal(make.mock.callCount(), 1);
    release.resolve();
    await Promise.all([ending, stoppedAgain, next]);
    assert.equal(make.mock.callCount(), 2);
  } finally {
    release.resolve();
    await Promise.allSettled([ending, attempt]);
  }
});

test('local.lifecycle: a server that comes up when nobody waits for it any more rests, and then ends', async (t) => {
  const start = Promise.withResolvers<undefined>();
  const { servers, spec, told, later, left } = lab(t, { ready: () => start.promise, sandbox: withoutRules });
  const stop = new AbortController();
  const asked = servers.use('s', spec({}), stop.signal, () => Promise.resolve('used'));
  const stopped = assert.rejects(asked, (e) => e instanceof NotSent);
  stop.abort();
  await stopped;
  start.resolve(undefined);
  await until('it is up', () => servers.running().length === 1);
  assert.equal(left().length, 1);
  later();
  await until('it has ended by itself', () => servers.running().length === 0 && left().length === 0);
  assert.deepEqual(told, ['start s', 'stop s']);
  // Whoever comes in time stops its rest.
  await servers.use('s', spec({}), t.signal, async (c) => {
    later();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(servers.running(), ['s']);
    return c.tools(o());
  });
});

test('local.lifecycle: what is left of a server is handed on, and the folder with its note stays for it', async (t) => {
  const handedOn: string[] = [];
  const sandbox = { ...withoutRules, isAlive: () => true, leave: (x: string) => void handedOn.push(x) };
  const { servers, spec, left, jobs } = lab(t, { sandbox });
  await servers.use('s', spec({}), t.signal, () => Promise.resolve());
  await servers.stop('s', 'test');
  assert.deepEqual(
    handedOn,
    left().map((name) => join(jobs, name)),
  );
  assert.equal(handedOn.length, 1);
});

test(
  'local.lifecycle: a server that leaves something closes the shell until that is gone',
  ON_MAC,
  async (t) => {
    const beside = ownerRoot(t);
    const x = await coreTools(t, {
      ...{ againMs: 1000, canary: () => Promise.resolve([]), keeper: [BAD_KEEPER, beside] as const },
    });
    const w = await x.p.atWork();
    const run = () => x.call(w, 'shell', { op: 'run', command: 'echo done' });
    assert.match(words(await run()), /done/);
    const jobs = join(x.p.f.dir.root, 'workspaces/.connectors/jobs');
    const { servers, evaluate, left } = lab(t, { sandbox: x.p.port('sandbox'), jobs });
    // The keeper of the server reads it as it starts.
    writeFileSync(join(beside, 'bad'), 'end names');
    await evaluate('s', 'return process.pid');
    await servers.stop('s', 'test');
    const open = () => x.p.cards('notice').flatMap((c) => (c.state === 'open' ? [c.body['code']] : []));
    await until('the owner is told', () => open().includes('job_alive'));
    for (let n = 0; n < 600 && !(await x.p.port('sandbox').available()); n++) await wait(100);
    assert.deepEqual([open(), left()], [[], []]);
    assert.match(words(await run()), /done/);
  },
);

for (const mode of ['legacy', 'mute', 'greets'])
  test(`local.lifecycle: a server that is ${mode} works as well`, ON_MAC, async (t) => {
    const { evaluate, spec } = lab(t);
    assert.equal(await evaluate('s', 'return 1 + 1', spec({ args: ['server.js', mode] })), '2');
  });

test('local.lifecycle: what a server says beside its messages gets into none of them', ON_MAC, async (t) => {
  const { evaluate, told } = lab(t);
  assert.equal(await evaluate('s', "process.stderr.write('a note\\n{\\n'); return 1 + 1"), '2');
  assert.equal(await evaluate('s', 'return 2 + 2'), '4');
  assert.deepEqual(told, ['start s']);
});

test('local.lifecycle: a crash, a hang and a flood leave no process and no folder', ON_MAC, async (t) => {
  const { servers, evaluate, spec, told, left } = lab(t);
  const call = (tool: string, ms?: number) =>
    servers.use('s', spec({}), t.signal, (c) => c.call(tool, {}, {}, o(ms)));
  await assert.rejects(call('die'), (e) => refusal('tool_failed')(e) && !(e instanceof NotSent));
  assert.deepEqual(servers.running(), []);
  // It comes back by itself, and a hang costs only the one call.
  await assert.rejects(call('hang', 200), refusal('timeout'));
  const pid = await evaluate('s', 'return process.pid');
  await assert.rejects(call('flood', 60_000), refusal('tool_failed', 'bad_answer'));
  await servers.stop('s', 'test');
  assert.equal(isRunning(pid), false);
  assert.ok(told.includes('bad_protocol s'));
  await assert.rejects(evaluate('s', 'return 1'), refusal('tool_failed', 'server_unreachable'));
  servers.forgive('s');
  assert.equal(await evaluate('s', 'return 1'), '1');
  await servers.close();
  assert.deepEqual(left(), []);
});

test(
  'local.lifecycle: a stop in the middle of a call ends the call first, also of one that will not go',
  ON_MAC,
  async (t) => {
    const { servers, evaluate, spec, left } = lab(t);
    const stays = spec({ args: ['server.js', 'stays'] });
    const pid = await evaluate(
      's',
      "require('child_process').spawn('/bin/sleep', ['600']); return process.pid",
      stays,
    );
    const call = servers.use('s', stays, t.signal, (c) => c.call('hang', {}, {}, o(60_000)));
    const ended = assert.rejects(call, (e) => refusal('tool_failed')(e) && !(e instanceof NotSent));
    await new Promise((r) => setImmediate(r));
    await servers.stop('s', 'pause');
    await ended;
    assert.deepEqual([servers.running(), left(), isRunning(pid)], [[], [], false]);
  },
);

test(
  'local.lifecycle: what a program that died has left behind does not end the next one',
  ON_MAC,
  async (t) => {
    const { servers, evaluate, spec, later } = lab(t);
    await assert.rejects(servers.use('s', spec({}), t.signal, (c) => c.call('die', {}, {}, o())));
    const pid = await evaluate('s', 'return process.pid');
    const call = assert.rejects(
      servers.use('s', spec({}), t.signal, (c) => c.call('hang', {}, {}, o(1000))),
      refusal('timeout'),
    );
    await new Promise((r) => setImmediate(r));
    later();
    await call;
    assert.equal(await evaluate('s', 'return process.pid'), pid);
  },
);

test('local.lifecycle: three failed starts and it rests, with one word to the owner', ON_MAC, async (t) => {
  const { servers, evaluate, spec, told, left } = lab(t);
  const dies = spec({ args: ['server.js', 'dies'] });
  for (let i = 0; i < 5; i++)
    await assert.rejects(evaluate('s', 'return 1', dies), (e) => e instanceof NotSent);
  assert.deepEqual(
    told.filter((w) => w.endsWith(' s')),
    ['failed_starts s'],
  );
  assert.equal(told.filter((w) => w === 'mcp.start').length, 3);
  assert.deepEqual([servers.running(), left()], [[], []]);
});

test('local.lifecycle: four at a time; the fifth takes the place of one that rests', ON_MAC, async (t) => {
  const { servers, evaluate, spec } = lab(t);
  const names = Array.from({ length: MOST_AT_ONCE }, (_, i) => `s${i}`);
  await Promise.all(names.map((n) => evaluate(n, 'return 1')));
  assert.equal(servers.running().length, MOST_AT_ONCE);
  assert.equal(await evaluate('more', 'return 1'), '1');
  assert.equal(servers.running().length, MOST_AT_ONCE);
  // All at work: the next waits, and a stop of the wait costs no server anything.
  const stop = new AbortController();
  const busy = servers
    .running()
    .map((n) =>
      servers.use(n, spec({}), stop.signal, (c) =>
        c.call('hang', {}, {}, { signal: stop.signal, timeoutMs: 60_000 }),
      ),
    );
  const settled = Promise.allSettled(busy);
  const waits = evaluate('last', 'return 1');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(servers.running().includes('last'), false);
  stop.abort();
  await settled;
  assert.equal(await waits, '1');
});

test('local.lifecycle: a server that changes its tools says so', ON_MAC, async (t) => {
  const { servers, spec, told } = lab(t);
  await servers.use('s', spec({}), t.signal, (c) => c.call('change', {}, {}, o()));
  assert.ok(told.includes('changed s'));
});

test('local.lifecycle: a server runs also when the data folder lies behind a link', ON_MAC, async (t) => {
  const { box, evaluate, idle, left } = lab(t, { isLinked: true });
  mkdirSync(join(box.root, 'data'));
  writeFileSync(join(box.root, 'data', 'xinu.db'), CANARY);
  assert.equal(await evaluate('s', 'return 1 + 1'), '2');
  const file = JSON.stringify(join(box.root, 'data', 'xinu.db'));
  assert.match(await evaluate('s', `return require('fs').readFileSync(${file}, 'utf8')`), /^failed: EPERM$/);
  await idle();
  assert.deepEqual(left(), []);
});

test('local.lifecycle: a program is used only by those whose key it has', ON_MAC, async (t) => {
  const { servers, evaluate, spec, told, left } = lab(t);
  const by = (key: string, binding: number, isTried = false): Whose => ({ binding, key: () => key, isTried });
  const of = (key: string) => spec({ envSecretKeys: ['WHO'] }, { secrets: { WHO: key } });
  const WHO = "return process.pid + ' ' + [...process.env.WHO].reverse().join('')";
  const who = async (key: string, w: Whose) => {
    const [pid = '', back = ''] = (await evaluate('s', WHO, of(key), w)).split(' ');
    return [pid, turned(back)] as const;
  };
  const [one, two] = ['one-one-one-1', 'two-two-two-2'];
  const hangs = (key: string, w: Whose, signal = t.signal) =>
    servers.use('s', of(key), signal, (c) => c.call('hang', {}, {}, { signal, timeoutMs: 60_000 }), w);
  const [first] = await who(one, by(one, 1));

  // A key that is tried ends the work with the one before. Whoever has the old one waits until that is over.
  const ended = assert.rejects(hangs(one, by(one, 1)), refusal('tool_failed'));
  const stop = new AbortController();
  const tried = assert.rejects(hangs(two, by(two, 1, true), stop.signal));
  await ended;
  let isOver = false;
  const waits = who(one, by(one, 1)).finally(() => (isOver = true));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual([isOver, isRunning(first), left().length], [false, false, 1]);
  stop.abort();
  await tried;
  const [again, key] = await waits;
  assert.equal(key, one);
  assert.notEqual(again, first);

  // Whoever finds after the wait that the account is another one by now is refused, and nothing starts for them.
  const starts = () => told.filter((w) => w === 'start s').length;
  const [second] = await who(two, by(two, 1, true));
  const n = starts();
  const gone = new XinuError('superseded', 'somebody else');
  await assert.rejects(
    evaluate('s', WHO, of(one), {
      binding: 1,
      key: () => {
        throw gone;
      },
    }),
    (e) => e === gone,
  );
  // In force it goes on in the program that was tried, and the binding of before gets it no more.
  assert.deepEqual(await who(two, by(two, 2)), [second, two]);
  assert.equal(starts(), n);
});

test(
  'local.lifecycle: a stop while another key takes the place, with four others at work, waits for nobody',
  ON_MAC,
  async (t) => {
    const { servers, evaluate, spec, told } = lab(t);
    const end = new AbortController();
    const atWork = new Set<string>();
    const hangs = (name: string, whose?: Whose) =>
      assert.rejects(
        servers.use(
          name,
          spec({}),
          end.signal,
          (c) => {
            atWork.add(name);
            return c.call('hang', {}, {}, { signal: end.signal, timeoutMs: 60_000 });
          },
          whose,
        ),
      );
    const names = ['s', 'a', 'b', 'c'];
    for (const name of names) await evaluate(name, 'return 1');
    const works = names.map((name) => hangs(name));
    await new Promise((r) => setImmediate(r));
    // One that rests would make room for the next, and nobody would wait.
    assert.deepEqual([...atWork], names);
    // It gets the place that the old program leaves.
    works.push(hangs('d'));
    await new Promise((r) => setImmediate(r));
    works.push(hangs('s', { binding: 1, key: () => 'other', isTried: true }));
    const began = performance.now();
    await servers.stop('s', 'pause');
    assert.ok(performance.now() - began < 15_000, 'it waited for a place');
    assert.equal(told.filter((w) => w === 'start s').length, 1);
    assert.deepEqual(servers.running().sort(), ['a', 'b', 'c']);
    end.abort();
    await Promise.all(works);
  },
);

test(
  'mcp.child_args: a secret is in no argument and no environment of its process, and the server has it',
  ON_MAC,
  async (t) => {
    const { evaluate, spec, left, jobs } = lab(t);
    const s = spec({ envSecretKeys: ['MY_TOKEN'], env: { MODE: 'fast' } }, { secrets: { MY_TOKEN: CANARY } });
    const code =
      "const k = process.env.MY_TOKEN; return [process.pid, k, [...k].reverse().join(''), process.env.MODE, require('fs').readdirSync(process.env.HOME)].join()";
    const [pid = '', said, token, mode, ...files] = (await evaluate('s', code, s)).split(',');
    // Turned round it is not known as the key any more, which shows that the server has it. As it is, nobody hears it.
    assert.deepEqual([said, token, mode, files], ['[removed: key]', turned(CANARY), 'fast', ['']]);
    const seen = execFileSync('/bin/ps', ['-E', '-ww', '-o', 'command=', '-p', pid]).toString();
    assert.match(seen, /server\.js/);
    assert.equal(seen.includes(CANARY), false);
    // Nor does it stand in what lies beside it.
    const [run = ''] = left();
    const kept = readdirSync(join(jobs, run), { recursive: true, withFileTypes: true }).filter((e) =>
      e.isFile(),
    );
    assert.ok(kept.length > 0);
    for (const f of kept)
      assert.equal(readFileSync(join(f.parentPath, f.name), 'utf8').includes(CANARY), false, f.name);
  },
);

test(
  'local.sandbox: python takes its secret the same way, as a file and as a module',
  { skip: ON_MAC.skip || (developerTools() === null && onMac('no developer tools with a Python')) },
  async (t) => {
    const { copy, servers, spec } = lab(t);
    const python = `import json, os, sys
for line in sys.stdin:
    m = json.loads(line)
    if 'id' not in m: continue
    if m['method'] == 'server/discover': r = {'supportedVersions': ['2026-07-28'], 'capabilities': {}}
    else: r = {'content': [{'type': 'text', 'text': os.environ['MY_TOKEN'][::-1] + ' ' + ' '.join(sys.argv[1:])}]}
    print(json.dumps({'jsonrpc': '2.0', 'id': m['id'], 'result': r}), flush=True)
`;
    writeFileSync(join(copy, 'tasks.py'), python);
    mkdirSync(join(copy, 'pack'));
    writeFileSync(join(copy, 'pack/__init__.py'), '');
    writeFileSync(join(copy, 'pack/__main__.py'), python);
    for (const args of [
      ['tasks.py', 'x'],
      ['-m', 'pack', 'x'],
    ]) {
      const s = spec(
        { command: 'python3', args, envSecretKeys: ['MY_TOKEN'] },
        { secrets: { MY_TOKEN: CANARY } },
      );
      const name = args[0] === '-m' ? 'module' : 'file';
      const r = await servers.use(name, s, t.signal, (c) => c.call('any', {}, {}, o()));
      assert.deepEqual(r['content'], [{ type: 'text', text: `${turned(CANARY)} x` }]);
    }
  },
);

test(
  'local.sandbox: it reaches no file, host, port, helper or right outside its policy',
  ON_MAC,
  async (t) => {
    const { box, copy, evaluate, spec } = lab(t);
    writeFileSync(join(box.outside, 'private.txt'), CANARY);
    writeFileSync(join(box.mount, 'open.txt'), 'open');
    mkdirSync(join(box.root, 'data'));
    writeFileSync(join(box.root, 'data', 'xinu.db'), CANARY);
    const s = spec({}, { readRoots: [box.mount] });
    const read = (path: string) =>
      evaluate('s', `return require('fs').readFileSync(${JSON.stringify(path)}, 'utf8')`, s);
    assert.equal(await read(join(box.mount, 'open.txt')), 'open');
    assert.match(await read(join(copy, 'server.js')), /use strict/);
    for (const path of [
      ...[join(box.outside, 'private.txt'), join(box.root, 'data/xinu.db'), join(homedir(), '.ssh/config')],
      ...[join(homedir(), 'Library/Keychains/login.keychain-db'), '/etc/passwd'],
    ])
      assert.match(await read(path), /^failed: (EPERM|ENOENT)$/, path);

    const write = (path: string) =>
      evaluate('s', `require('fs').writeFileSync(${JSON.stringify(path)}, 'x'); return 'written'`, s);
    assert.equal(
      await evaluate('s', "require('fs').writeFileSync(process.env.TMPDIR + '/a', 'x'); return 'written'", s),
      'written',
    );
    for (const path of [
      join(copy, 'server.js'),
      join(copy, 'new.js'),
      join(box.mount, 'new'),
      join(box.outside, 'new'),
    ])
      assert.match(await write(path), /^failed: (EPERM|EACCES)$/, path);

    // The network: a port of this Mac, a name, and the address of a stranger.
    const dial = (host: string, port: number) =>
      evaluate(
        's',
        `return new Promise((r) => { const c = require('net').connect(${port}, ${JSON.stringify(host)}); c.on('connect', () => r('open')); c.on('error', (e) => r('failed: ' + e.code)); })`,
        s,
      );
    const { port, close } = await openPort();
    t.after(close);
    assert.match(await dial('127.0.0.1', port), /^failed/);
    assert.match(await dial('45.20.0.1', 443), /^failed/);
    assert.match(await dial('example.com', 443), /^failed/);
    // Other programs, and the door to the rest of the system.
    const run = (command: string) =>
      evaluate(
        's',
        `return require('child_process').execSync(${JSON.stringify(command)}, { stdio: 'pipe' }).toString()`,
        s,
      );
    for (const command of [
      '/usr/bin/security list-keychains',
      '/usr/bin/osascript -e 1',
      '/bin/launchctl list',
      '/usr/bin/open -a Finder',
      '/bin/ps -axww -o command',
    ])
      assert.match(await run(command), /^failed/, command);
  },
);

const turned = (text: string): string => [...text].reverse().join('');

async function openPort(): Promise<{ port: number; close: () => void }> {
  const { createServer } = await import('node:net');
  const server = createServer((c) => c.end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  // It is there for whoever may.
  await new Promise<void>((r, x) => connect(port, '127.0.0.1').on('connect', r).on('error', x));
  return { port, close: () => void server.close() };
}

test('local.lifecycle: at a start of the daemon a server waits for the sandbox, and a stop ends the wait', async (t) => {
  const comes = Promise.withResolvers<undefined>();
  const { servers, spec, box, left } = lab(t, { ready: () => comes.promise });
  box.sandbox.holds(false);
  const first = servers.use('first', spec({}), t.signal, () => Promise.resolve(1));
  const second = servers.use('second', spec({}), t.signal, () => Promise.resolve(2));
  await servers.stop('second', 'test');
  await assert.rejects(second, refusal('tool_failed'));
  comes.resolve(undefined);
  // It has looked for the sandbox only now, and this one has none.
  await assert.rejects(first, refusal('sandbox_unavailable'));
  assert.deepEqual(left(), []);
});

test('local.folders: a server that has a folder ends when the owner takes it back', ON_MAC, async (t) => {
  const { servers, evaluate, spec, box, told, left } = lab(t);
  const end = new AbortController();
  let released = 0;
  const hold = () => ({ signal: end.signal, release: () => void (released += 1) });
  const s = spec({}, { readRoots: [box.mount], hold });
  const pid = await evaluate('s', 'return process.pid', s);
  const working = evaluate('s', 'return new Promise(() => undefined)', s);
  await new Promise((r) => setTimeout(r, 200));
  end.abort();
  await assert.rejects(working);
  await servers.stop('s', 'test');
  assert.deepEqual([servers.running(), left(), isRunning(pid), released], [[], [], false, 1]);
  assert.deepEqual(told, ['start s', 'stop s']);
});

test('local.sandbox: without a sandbox nothing starts', async (t) => {
  const { servers, spec, box, left } = lab(t);
  box.sandbox.holds(false);
  await assert.rejects(
    servers.use('s', spec({}), t.signal, () => Promise.resolve(1)),
    refusal('sandbox_unavailable'),
  );
  assert.deepEqual(left(), []);
});
