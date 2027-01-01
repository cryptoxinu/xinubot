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
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { StepFailed } from '../../src/systems/failed.ts';
import { readDraft, testsOf } from '../../src/systems/manifest.ts';
import type { StepInput } from '../../src/systems/result.ts';
import { StepRunner } from '../../src/systems/runner.ts';
import type { JobResult, SandboxRunner } from '../../src/tools/shell/runner.ts';
import { plainRunner } from '../support/plain-runner.ts';
import { ANSWERS, ASKS, keyOf } from '../../src/systems/kit.ts';
import { byHand } from './samples.ts';

const NOW = Date.UTC(2026, 6, 14, 5, 6, 7, 89);
function lab(t: TestContext, sandbox: SandboxRunner | null = plainRunner, isLinked = false) {
  const made = mkdtempSync(join(tmpdir(), 'systems-'));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  const folder = isLinked ? join(made, 'link') : made;
  if (isLinked) {
    mkdirSync(join(made, 'data'));
    symlinkSync(join(made, 'data'), folder);
  }
  const runner = new StepRunner({ sandbox: () => Promise.resolve(sandbox), folder, developer: null });
  let n = 0;
  const run = async (
    body: string,
    more: Partial<StepInput> = {},
    step: JsonObject = {},
    beside: Record<string, string> = {},
  ) => {
    const s = byHand(body, {}, step);
    const draft = readDraft(
      { space: 'personal', runtime: { language: 'js' }, inputs: [], ...s.manifest },
      s.files,
    );
    const input: StepInput = {
      ...{
        v: 1,
        system: 'counter',
        step: 'count',
        digest: 'd',
        occurrenceId: `occ${n}`,
        dueAt: NOW,
        now: NOW,
      },
      ...{ missed: 0, state: null, steps: {}, inputs: {}, ...more },
    };
    const pages = Object.keys(input.inputs).map((url) => ({ url, text: `the text of ${url}` }));
    const at = { id: `job${n++}`, draft, step: draft.system.steps[0] ?? assert.fail(), input, pages, beside };
    return runner.step(at, AbortSignal.timeout(60_000));
  };
  const left = (): string[] => (existsSync(join(folder, 'jobs')) ? readdirSync(join(folder, 'jobs')) : []);
  return { runner, run, left };
}
const reasonOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (e) {
    if (e instanceof StepFailed) return `${e.reason}: ${e.message}`;
    return String(e);
  }
  return 'no error';
};

/** Everything of a computer that is another one the next time. */
const LOOKS = `const at = [
  Date.now(), new Date().toISOString(), new Date(0).toISOString(), String(new Date(2026, 0, 1).getTimezoneOffset()),
  Math.random(), Math.random(), crypto.randomUUID(), performance.now(), process.pid, String(process.hrtime.bigint()),
  new Intl.DateTimeFormat('en-US').format(), Object.keys(process.env).join(), new Date() instanceof Date,
];
gives({ result: 'report', text: JSON.stringify(at) });`;

test('step.repeats: the same input gives the same result to the last letter, today and in thirty days', async (t) => {
  const { run, left } = lab(t);
  const first = await run(LOOKS);
  const again = await Promise.all(Array.from({ length: 3 }, () => run(LOOKS, { occurrenceId: 'occ0' })));
  for (const x of again) assert.deepEqual(x, first);
  const [now, iso, zero, zone] = JSON.parse((JSON.parse(first.raw) as { text: string }).text) as unknown[];
  assert.deepEqual(
    [now, iso, zero, zone],
    [NOW, '2026-07-14T05:06:07.089Z', '1970-01-01T00:00:00.000Z', '0'],
  );
  const other = await run(LOOKS, { occurrenceId: 'occ0', now: NOW + 1 });
  assert.notEqual(other.resultSha, first.resultSha, 'another input is another matter');
  assert.deepEqual(left(), [], 'nothing of a run stays on the disk');
});

test('step.repeats: two results for one input are a failure, and none of them is kept', async (t) => {
  const { run } = lab(t);
  // Its own folder is the one thing that differs between the two runs.
  const path = "gives({ result: 'report', text: import.meta.dirname });";
  assert.match(await reasonOf(run(path)), /^not_repeatable: the same input gave two results/);
});

test('step.closed: no network, no other module and no file of anybody', async (t) => {
  const { run } = lab(t);
  const gone =
    "gives({ result: 'report', text: [typeof fetch, typeof WebSocket, typeof navigator].join() });";
  assert.equal((JSON.parse((await run(gone)).raw) as { text: string }).text, 'undefined,undefined,undefined');
  for (const name of ['node:net', 'node:https', 'node:child_process', 'node:os', 'node:crypto', 'left-pad'])
    assert.match(
      await reasonOf(run(`await import('${name}');`)),
      new RegExp(`^exit: .*cannot use ${name}`, 's'),
      name,
    );
  const outside = "readFileSync('/etc/hosts', 'utf8'); gives({ result: 'nothing' });";
  assert.match(await reasonOf(run(outside)), /^exit: .*(ERR_ACCESS_DENIED|Access to this API)/s);
  assert.match(
    await reasonOf(run("writeFileSync('src/count.mjs', ''); gives({ result: 'nothing' });")),
    /^exit: /,
  );
});

test('step.input: a step finds the text of each address, and what it prints is kept for whoever repairs it', async (t) => {
  const { run } = lab(t);
  const url = 'https://example.com/a';
  const inputs = StepRunner.pagesOf([url]);
  const ran = await run(
    `console.log('it looks'); gives({ result: 'report', text: readFileSync(input.inputs['${url}'], 'utf8') });`,
    { inputs },
  );
  assert.equal((JSON.parse(ran.raw) as { text: string }).text, `the text of ${url}`);
  assert.equal(ran.log, 'it looks\n');
  assert.match(
    await reasonOf(run("throw new Error('the page has no rows');")),
    /^exit: .*the page has no rows/s,
  );
  assert.match(await reasonOf(run('')), /^output: it wrote no out\/result\.json/);
  assert.match(
    await reasonOf(run("gives({ result: 'report', text: 'x'.repeat(70000) });")),
    /^output: .*larger than 64 KB/,
  );
});

test('step.asks: a step that wants to know something says so and ends, and with the answers it goes to its end', async (t) => {
  const { run } = lab(t);
  const body = `import { asks } from '../kit/ask.mjs';
const [a, b] = asks([
  { use: 'rates', path: '/v1', query: { of: 'EUR' } },
  { use: 'search', path: '/find', body: { q: 1 } },
]);
gives({ result: 'report', text: a.json().n + b.text() + a.status + b.ok });`;
  const wanted = [
    { use: 'rates', path: '/v1?of=EUR' },
    { use: 'search', path: '/find', body: '{"q":1}', type: 'application/json' },
  ];
  const first = await run(body, {}, {}, { [ANSWERS]: '{}' });
  assert.deepEqual([JSON.parse(first.asks ?? ''), first.raw], [wanted, '']);
  const known = Object.fromEntries(
    wanted.map((x, i) => [keyOf(x), { status: 200 + i, type: 'x', file: `in/answers/${i + 1}` }]),
  );
  const beside = { [ANSWERS]: JSON.stringify(known), 'in/answers/1': '{"n":7}', 'in/answers/2': ' words ' };
  const last = await run(body, {}, {}, beside);
  assert.equal(last.asks, undefined);
  assert.equal((JSON.parse(last.raw) as { text: string }).text, '7 words 200true');
  assert.match(await reasonOf(run(body)), /^exit: .*asks\(\) works in a step of a system with "uses"/s);
  // One that writes the file by itself has asked too, and what it says beside that counts for nothing.
  const own = await run(`writeFileSync('${ASKS}', '[]'); gives({ result: 'report', text: 'x' });`);
  assert.deepEqual([own.asks, own.raw], ['[]', '']);
});

test('step.given: what others wrote is read as data, and never run as code', async (t) => {
  const { run } = lab(t);
  const beside = { 'in/event/1.mjs': "export default 'ran';", 'in/event/2.json': '{"n":3}' };
  const loads = (path: string, how = ''): string =>
    `const { default: x } = await import('${path}'${how}); gives({ result: 'report', text: JSON.stringify(x) });`;
  assert.match(await reasonOf(run(loads('../in/event/1.mjs'), {}, {}, beside)), /^exit: .*cannot use/s);
  const data = await run(loads('../in/event/2.json', ", { with: { type: 'json' } }"), {}, {}, beside);
  assert.equal((JSON.parse(data.raw) as { text: string }).text, '{"n":3}');
  const empty =
    "import { readdirSync } from 'node:fs'; gives({ result: 'report', text: 'has ' + readdirSync(input.folders.a).length });";
  const there = await run(empty, { folders: { a: 'in/folders/a' } });
  assert.equal((JSON.parse(there.raw) as { text: string }).text, 'has 0', 'an empty folder is there');
});

test('step.limits: whatever the sandbox ended names its limit, and without a sandbox nothing runs', async (t) => {
  const ends = (r: Partial<JobResult>): SandboxRunner => ({
    ...plainRunner,
    run(job) {
      const output = join(job.folder, 'output');
      writeFileSync(output, 'so far');
      assert.equal(job.limits.timeoutMs, 30_000);
      assert.deepEqual(job.reach.readFiles, []);
      return Promise.resolve({
        ...{ status: 'exited', output, durationMs: 1, used: { memoryBytes: 0, cpuMs: 0 } },
        ...r,
      });
    },
  });
  const body = "gives({ result: 'nothing' });";
  assert.match(await reasonOf(lab(t, ends({ status: 'timed_out' })).run(body)), /^timeout: /);
  assert.match(await reasonOf(lab(t, ends({ limit: 'memory' })).run(body)), /^memory: .*its limit of memory/);
  assert.match(await reasonOf(lab(t, ends({ exitCode: 3 })).run(body)), /^exit: .*so far/s);
  assert.match(await reasonOf(lab(t, null).run(body)), /the sandbox does not hold here/);
  const shut = { ...plainRunner, available: () => Promise.resolve(false) };
  assert.match(await reasonOf(lab(t, shut).run(body)), /the sandbox does not hold here/);
});

test('step.real_path: behind a link the sandbox still gets the real path, the only one that it knows', async (t) => {
  const folders: string[] = [];
  const sandbox: SandboxRunner = {
    ...plainRunner,
    run(job, signal) {
      for (const path of [job.folder, job.cwd, ...job.reach.writeRoots])
        assert.equal(realpathSync.native(path), path);
      assert.equal(realpathSync.native(job.commandFile), job.commandFile);
      folders.push(job.folder);
      return plainRunner.run(job, signal);
    },
  };
  const { run, left } = lab(t, sandbox, true);
  await run("gives({ result: 'nothing' });");
  assert.equal(folders.length, 2);
  assert.deepEqual(left(), []);
});

test('system.tests: a test that falls says so, and a file without a test counts for nothing', async (t) => {
  const { runner } = lab(t);
  const s = byHand('');
  const count = (text: string): Promise<number> => {
    const files = { ...s.files, 'tests/one.test.mjs': text };
    const draft = readDraft(
      { space: 'personal', runtime: { language: 'js' }, inputs: [], ...s.manifest },
      files,
    );
    return runner.tests({ id: `t${text.length}`, draft, files: testsOf(draft) }, AbortSignal.timeout(60_000));
  };
  const one = (body: string): string => `import assert from 'node:assert/strict';
import { test } from 'node:test';
${body}`;
  assert.equal(await count(one("test('a', () => assert.ok(true)); test('b', () => assert.ok(true));")), 2);
  assert.match(await reasonOf(count(one("test('a', () => assert.equal(1, 2));"))), /^exit: /);
  assert.equal(await count(one('')), 0);
  // The clock of a test is the same always.
  assert.equal(await count(one("test('a', () => assert.equal(Date.now(), Date.UTC(2026, 0, 1)));")), 1);
});
