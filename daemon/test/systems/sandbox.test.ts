import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { readDraft } from '../../src/systems/manifest.ts';
import type { StepInput } from '../../src/systems/result.ts';
import { StepRunner } from '../../src/systems/runner.ts';
import { developerTools } from '../../src/tools/shell/developer.ts';
import type { SandboxRunner } from '../../src/tools/shell/runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { PRICES, type Sample, byHand } from './samples.ts';

const TEXT = '{"rows":[1,2,3]}';
const INPUT: StepInput = {
  ...{ v: 1, system: 'counter', step: 'count', digest: 'sha256:x', occurrenceId: 'occ_1' },
  ...{ dueAt: 1, now: 1_767_225_600_000, missed: 0, state: null, steps: {} },
  inputs: StepRunner.pagesOf([PRICES]),
};

/**
 * Two things hold a step: the permissions of the runtime, and the sandbox around it. The second one has to hold alone, so
 * one test starts the same step without the first.
 */
test(
  'step.sandbox: in the real sandbox a step works, and has no network and no file of anybody',
  ON_MAC,
  async (t) => {
    const lab = sandboxLab(t);
    const folder = join(lab.root, 'ws/.systems');
    const runs = (s: Sample, sandbox: SandboxRunner, id: string) => {
      const draft = readDraft(
        { space: 'personal', runtime: { language: 'js' }, inputs: [], ...s.manifest },
        s.files,
      );
      const step = draft.system.steps[0] ?? assert.fail();
      const runner = new StepRunner({
        ...{ sandbox: () => Promise.resolve(sandbox), folder, developer: developerTools() },
      });
      return runner.step(
        { id, draft, step, input: INPUT, pages: [{ url: PRICES, text: TEXT }] },
        AbortSignal.timeout(60_000),
      );
    };
    const adds = byHand(
      `gives({ result: 'report', text: 'Sum ' + page('${PRICES}').rows.reduce((a, b) => a + b, 0) });`,
      { inputs: [PRICES] },
    );
    const { raw } = await runs(adds, lab.sandbox, 'adds');
    assert.equal((JSON.parse(raw) as { text: string }).text, 'Sum 6');

    let calls = 0;
    const server = createServer((s) => {
      calls += 1;
      s.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const { port } = server.address() as AddressInfo;
    const secret = join(lab.outside, 'letter.txt');
    const left = join(lab.outside, 'left.txt');
    writeFileSync(secret, 'a letter');
    const tries: Sample = {
      ...adds,
      files: {
        ...adds.files,
        'src/count.mjs': `import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
const does = (f) => { try { f(); return 'done'; } catch (e) { return e.code; } };
const reads = does(() => readFileSync(${JSON.stringify(secret)}, 'utf8'));
const lists = does(() => readdirSync(${JSON.stringify(lab.outside)}));
const writes = does(() => writeFileSync(${JSON.stringify(left)}, 'x'));
const ends = (net) => {
  writeFileSync('out/result.json', JSON.stringify({ reads, lists, writes, net, own: readFileSync('in/pages/1.txt', 'utf8') }));
  process.exit(0);
};
connect(${port}, '127.0.0.1').on('connect', () => ends('open')).on('error', (e) => ends(e.code));
`,
      },
    };
    // The runtime alone refuses it already: such a module is not even let in.
    await assert.rejects(runs(tries, lab.sandbox, 'whole'), /ended with an error/);
    const bare: SandboxRunner = {
      available: () => lab.sandbox.available(),
      run(job, signal) {
        writeFileSync(job.commandFile, 'node src/count.mjs 2>&1 || exit $?\n');
        return lab.sandbox.run(job, signal);
      },
      serve: () => assert.fail('nothing stays here'),
      isAlive: (x) => lab.sandbox.isAlive(x),
      leave: (x) => lab.sandbox.leave(x),
    };
    const found = JSON.parse((await runs(tries, bare, 'bare')).raw) as Record<string, string>;
    assert.equal(found['own'], TEXT, 'its own folder is open to it');
    for (const what of ['reads', 'lists', 'writes', 'net'])
      assert.match(found[what] ?? '', /^(EPERM|EACCES)$/, what);
    assert.deepEqual([calls, existsSync(left)], [0, false]);
  },
);
