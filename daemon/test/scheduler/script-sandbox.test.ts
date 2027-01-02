import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Script } from '../../src/scheduler/automation.ts';
import type { GateInput } from '../../src/scheduler/registries.ts';
import { type ReadPage, SandboxedScripts, gateOutput, scriptOutput } from '../../src/scheduler/scripts.ts';
import { developerTools } from '../../src/tools/shell/developer.ts';
import type { SandboxRunner } from '../../src/tools/shell/runner.ts';
import { plainRunner } from '../support/plain-runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

const INPUT: GateInput = {
  ...{ v: 1, bot: 'primary', automation: 'shop', occurrenceId: 'occ_1', dueAt: 1, now: 2 },
  ...{ state: { seen: 7 }, events: [] },
};
const PAGES: ReadPage[] = [
  { url: 'https://shop.example/a?x=1&y=$(id)', text: 'The first page.\n' },
  { url: 'https://shop.example/b', text: 'The second page.\n' },
];

/** The scripts as they run in the daemon, in the real sandbox. `isLinked`: the data folder lies behind a link. */
function start(t: TestContext, isLinked = false) {
  const lab = sandboxLab(t);
  if (isLinked) {
    mkdirSync(join(lab.root, 'data'));
    symlinkSync(join(lab.root, 'data'), join(lab.root, 'link'));
  }
  const folder = join(lab.root, ...(isLinked ? ['link'] : []), 'automations');
  const scripts = new SandboxedScripts({
    sandbox: () => Promise.resolve(lab.sandbox),
    folder,
    developer: developerTools(),
  });
  let n = 0;
  const run = (
    script: Script,
    o: { pages?: ReadPage[]; otherwise?: 'not recorded'; signal?: AbortSignal } = {},
  ) =>
    scripts.run(
      {
        ...{ id: `occ_${++n}`, script, input: INPUT, pages: o.pages ?? [] },
        otherwise: o.otherwise ?? 'not declared',
      },
      o.signal ?? new AbortController().signal,
    );
  return {
    lab,
    folder,
    sh: (source: string, o = {}, more: Partial<Script> = {}) => run({ language: 'sh', source, ...more }, o),
    run,
  };
}
const HELLO: Script = { language: 'sh', source: 'echo hello' };

test('script.real_path: a data folder behind a link gives the sandbox real paths, the only ones it knows', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'scripts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  symlinkSync(join(root, 'data'), join(root, 'link'));
  let runs = 0;
  const sandbox: SandboxRunner = {
    ...plainRunner,
    run(job, signal) {
      for (const path of [job.folder, job.commandFile, job.cwd, ...job.reach.writeRoots])
        assert.equal(realpathSync.native(path), path);
      runs += 1;
      return plainRunner.run(job, signal);
    },
  };
  const scripts = new SandboxedScripts({
    ...{ sandbox: () => Promise.resolve(sandbox), folder: join(root, 'link/automations'), developer: null },
  });
  const job = { id: 'occ_1', script: HELLO, input: INPUT, pages: [], otherwise: 'not declared' as const };
  assert.equal((await scripts.run(job, new AbortController().signal)).output, 'hello\n');
  assert.equal(runs, 1);
});

test('script.behind_a_link: it runs in the real sandbox too', ON_MAC, async (t) => {
  assert.equal((await start(t, true).run(HELLO)).output, 'hello\n');
});

const reasonIs = (reason: string) => (e: unknown) =>
  (e as { details?: { reason?: string } }).details?.reason === reason;

test(
  'script.no_network: no socket opens, and `get` answers the declared pages and nothing else',
  ON_MAC,
  async (t) => {
    const { sh, run } = start(t);
    let calls = 0;
    const server = createServer((s) => {
      calls += 1;
      s.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const { port } = server.address() as AddressInfo;
    const bash = await sh(
      `if (exec 3<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null; then echo open; else echo closed; fi
     curl -s --max-time 3 http://127.0.0.1:${port}/ >/dev/null && echo open || echo closed`,
    );
    assert.equal(bash.output, 'closed\nclosed\n');
    const js = await run({
      language: 'js',
      source: `import { connect } from 'node:net';
      connect(${port}, '127.0.0.1').on('connect', () => console.log('open')).on('error', () => console.log('closed'));`,
    });
    assert.equal(js.output, 'closed\n');
    assert.equal(calls, 0);

    const got = await sh(
      `get '${PAGES[0]?.url ?? ''}'; get https://shop.example/b; get https://shop.example/c 2>&1; echo $?`,
      { pages: PAGES },
    );
    assert.equal(got.output, 'The first page.\nThe second page.\nnot declared: https://shop.example/c\n3\n');
  },
);

test(
  'script.offline_test: what was not recorded is not there, whatever the script does about it',
  ON_MAC,
  async (t) => {
    const { sh } = start(t);
    const { output } = await sh('get https://shop.example/a 2>&1; echo $?', { otherwise: 'not recorded' });
    assert.equal(output, 'not recorded: https://shop.example/a\n3\n');
  },
);

test(
  'gate.sandbox: it reads its input, writes in its own folder and nowhere else, and leaves nothing',
  ON_MAC,
  async (t) => {
    const { lab, folder, sh, run } = start(t);
    writeFileSync(join(lab.outside, 'private'), 'a canary');
    const tried = await sh(
      `cat ${lab.outside}/private 2>/dev/null && echo read; ls ${lab.outside} >/dev/null 2>&1 && echo listed
     echo x > ${lab.outside}/new 2>/dev/null && echo wrote; echo x > here && cat here`,
    );
    assert.equal(tried.output, 'x\n');
    assert.ok(!existsSync(join(lab.outside, 'new')));
    const gate = await run({
      language: 'js',
      source: `let text = ''; for await (const c of process.stdin) text += c;
      const { state } = JSON.parse(text);
      console.log(JSON.stringify({ wake: state.seen === 7, context: 'It is seven.', state: { seen: 8 } }));`,
    });
    assert.deepEqual(gateOutput(gate), { wake: true, context: 'It is seven.', state: { seen: 8 } });
    // The priority of its own process: 31 is usual, and what is clamped to "utility" has 20 at most.
    const place = await sh(
      `echo "$OMP_NUM_THREADS $UV_THREADPOOL_SIZE"
       python3 -c 'import ctypes, os, struct
b = ctypes.create_string_buffer(96)
ctypes.CDLL(None).proc_pidinfo(os.getpid(), 4, 0, b, 96)
print(struct.unpack_from("i", b.raw, 92)[0] <= 20)'`,
    );
    assert.equal(place.output, '2 2\nTrue\n', 'it works beside everything else');
    assert.deepEqual(readdirSync(join(folder, 'jobs')), [], 'its folder went with it');
  },
);

test(
  'gate.bad_output: a crash, a long wait, too much, two answers or none that can be read are failures',
  ON_MAC,
  async (t) => {
    const { sh } = start(t);
    const fails = async (source: string, reason: string, more: Partial<Script> = {}): Promise<void> => {
      await assert.rejects(
        async () => gateOutput(await sh(source, {}, more)),
        reasonIs(reason),
        `${source.slice(0, 40)}: ${reason}`,
      );
    };
    await fails('exit 4', 'exit');
    await fails('kill -9 $$', 'exit');
    await fails('sleep 60', 'timeout', { timeoutSeconds: 1 });
    await fails('echo \'{"wake":true}{"wake":true}\'', 'output');
    await fails('echo \'{"wake":true}\'; echo \'{"wake":true}\'', 'output');
    await fails('echo no', 'output');
    await fails('echo \'{"wake":"yes"}\'', 'output');
    await fails('echo \'{"wake":true,"cost":1}\'', 'output');
    await fails('true', 'output');
    await assert.rejects(async () => gateOutput(await sh('head -c 1000000 /dev/zero | tr "\\0" x')));
    const report = await sh('echo \'{"result":"report","text":"Three are left."}\'');
    assert.deepEqual(scriptOutput(report), { result: 'report', text: 'Three are left.' });

    const stop = new AbortController();
    const late = sh('sleep 60', { signal: stop.signal });
    stop.abort();
    await assert.rejects(late, reasonIs('cancelled'));
  },
);
