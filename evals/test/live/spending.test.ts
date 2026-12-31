import { billed } from '../../live/tasks/play.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import type { AgainOutcome } from '../../src/tasks/again.ts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { cost, priced, roles } from '../../live/tasks/forecast.ts';
import type { DrawnTask, Meter, Outcome } from '../../src/tasks/task.ts';
import { startPaid } from '../../live/tasks/spending.ts';

function sitting(t: TestContext) {
  const round = 'test-only';
  const approval = round + ':10000000:3:' + randomBytes(32).toString('hex');
  return (number: number) => {
    const directory = ownerRoot(t);
    const run = String(100 + number);
    const rows = Array.from({ length: number - 2 }, (_, i) => [i + 3, 103 + i, 'tasks ' + round].join('\t'));
    writeFileSync(join(directory, 'history.tsv'), rows.join('\n'));
    return { round, approval, directory, run, attempt: '1', number };
  };
}
test('tasks.live: a crash after sending, a retry and the next run share the signed limit', (t) => {
  const next = sitting(t);
  const one = next(3);
  const journal = startPaid(one);
  assert.throws(() => startPaid(one), /EEXIST/);
  assert.throws(() => startPaid({ ...next(3), attempt: '2' }), /repeated/);
  assert.throws(() => journal.reserve(2000001), /limit/);
  const job = () => new Ledger({ journal, capMicro: 5000000, warnMicro: 4000000, warn: () => undefined });
  for (let i = 0; i < 2; i++) {
    const ledger = job();
    ledger.settle(ledger.reserve(2000000), 1900000);
    ledger.settle(ledger.reserve(2000000), 1800000);
  }
  const last = job();
  last.settle(last.reserve(100000), 20, undefined, true);
  last.reserve(2000000);
  assert.equal(journal.exposure, 9500000);
  const two = next(4);
  assert.throws(() => startPaid(two), /ENOENT/);
  const dir = join(two.directory, 'previous', one.run);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'ledger.json');
  copyFileSync(join(one.directory, 'ledger.json'), path);
  const again = startPaid(two);
  assert.equal(again.exposure, 9500000);
  assert.throws(() => again.reserve(500001), /limit/);
  const settle = again.reserve(500000);
  settle(250000);
  assert.equal(again.exposure, 9750000);
  writeFileSync(path, readFileSync(path, 'utf8').replace('9500000', '0'));
  assert.throws(() => startPaid(two), /Invalid signed ledger/);
  const missing = next(5);
  writeFileSync(join(missing.directory, 'history.tsv'), '5\t105\ttasks test-only');
  assert.throws(() => startPaid(missing), /Incomplete/);
});
test('tasks.live: a cold cache and the full reply limit set the maximum, including the long Haiku tier', () => {
  assert.equal(roles.background?.id, 'claude-haiku-5-5');
  const r = {
    role: 'background' as const,
    bytes: 95000,
    tokens: 27000,
    input: 1000,
    cachedRead: 26000,
    cacheWrite: 0,
    output: 3,
    maxOutput: 400,
  };
  const p = cost(r);
  assert.ok(p.low < p.likely && p.likely < p.highest);
  assert.equal(p.highest, 103192 + 1000 + 2);
  assert.equal(cost({ ...r, cachedRead: 0, input: 27000 }).highest, p.highest);
});

test('tasks.live: K46 two three-cent runs have separate allowances and a six-cent bill', () => {
  const task = (TASKS['K46'] ?? assert.fail())((n) => n, '/');
  const ended = {
    state: 'succeeded',
    first: { state: 'succeeded', steps: 12, made: [], costMicro: 30000 },
    tools: task.needs,
    steps: 1,
    costMicro: 30000,
    said: '',
    waiting: [],
    effects: 0,
    changed: [],
    made: [],
    learnt: 1,
  } as unknown as AgainOutcome;
  const r = billed(task, ended, null, 60000);
  assert.equal(r.microUsd, 60000);
  assert.ok(!r.failed.some((f) => f.endsWith('cost')));
  assert.ok(billed(task, ended, null, 80001).failed.includes('cost'));
});

test('tasks.live: a refused request counts against the sitting and not against the budget of the task', () => {
  const task = (TASKS['K49'] ?? assert.fail())((n) => n, '/');
  const ended = {
    ...{ state: 'needs_owner', reason: 'provider', tools: task.needs, steps: 0, costMicro: 0, said: '' },
    ...{ waiting: [], effects: 0, changed: [], opened: [], read: [], used: [], answers: [], left: '' },
    ...{ before: [], after: [], receipt: '', changes: 0, loaded: [], known: false, handed: [], prompts: '' },
    comparison: { rows: [], view: '' },
  } as unknown as Outcome;
  const refused = billed(task, ended, null, 67363, 67363);
  assert.deepEqual([refused.outcome, refused.microUsd], ['unmeasured', 67363]);
  // What was really spent is still held against it.
  assert.equal(billed(task, ended, null, 67363).outcome, 'fail');
});

test('tasks.live: a run that did not do the whole job is no measured price', () => {
  const request: Meter = {
    ...{ role: 'primary', bytes: 9000, tokens: 3000, input: 3000, cachedRead: 0, cacheWrite: 0 },
    ...{ output: 20, maxOutput: 8000 },
  };
  const task = {
    ...{ id: 'K35', needs: ['errand'], ending: 'done', cards: [], chrome: {}, check: () => [] },
  } as unknown as DrawnTask;
  const whole = {
    ...{ state: 'succeeded', tools: ['errand'], steps: 4, costMicro: 0, said: 'Done.', waiting: [] },
    ...{ effects: 0, changed: [], read: [], requests: [request] },
  } as unknown as Outcome;
  assert.deepEqual(priced(task, whole), [request]);
  const early = { ...whole, state: 'needs_owner' };
  const mac = { chrome: true, sandbox: true };
  const linux = { chrome: false, sandbox: false };
  const plain = { ...task, chrome: undefined } as unknown as DrawnTask;
  assert.throws(() => priced(task, early, linux), /Chrome, which only the Mac/);
  assert.throws(() => priced(task, early, mac), /script unavailable on \w+ \(ending\)/);
  assert.throws(() => priced(plain, early, linux), /script unavailable on \w+ \(ending\)/);
  const shell = { ...plain, needs: ['shell'] };
  const ran = { ...early, tools: ['shell'] };
  assert.throws(() => priced(shell, ran, linux), /sandbox of macOS, which only the Mac/);
  assert.throws(() => priced(shell, ran, mac), /script unavailable/);
});

test('tasks.live: case limit includes previous calls, retries and concurrent holds', () => {
  const ledger = new Ledger({ capMicro: 5000000, warnMicro: 4000000, warn: () => undefined });
  ledger.beginCase(2000000);
  ledger.settle(ledger.reserve(1400000), 900000);
  ledger.reserve(1000000);
  assert.throws(() => ledger.reserve(100001), /cap/);
});
