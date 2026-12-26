import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { failureOf } from '../../../src/runtime/codex-plan/errors.ts';
import { offeredIn } from '../../../src/runtime/codex-plan/check.ts';
import { Limits } from '../../../src/runtime/codex-plan/limits.ts';
import { AppServerLine, MOST_LINE_BYTES, Refused } from '../../../src/runtime/codex-plan/rpc.ts';
import type { JobResult } from '../../../src/tools/shell/runner.ts';
import { limitsAt } from '../../support/fake-codex.ts';
import { FakeClock } from '../../support/fake-clock.ts';

function line(): {
  line: AppServerLine;
  clock: FakeClock;
  stdin: PassThrough;
  out: PassThrough;
  sent: () => JsonObject[];
  heard: { notices: [string, JsonObject][]; requests: [Json, string][] };
} {
  const [stdin, out, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
  const clock = new FakeClock();
  const heard = { notices: [] as [string, JsonObject][], requests: [] as [Json, string][] };
  const written: Buffer[] = [];
  stdin.on('data', (b: Buffer) => written.push(b));
  const exited = new Promise<JobResult>(() => undefined);
  return {
    ...{ clock, stdin, out, heard },
    line: new AppServerLine({ stdin, stdout: out, stderr, exited }, clock, {
      onNotice: (method, params) => heard.notices.push([method, params]),
      onRequest: (id, method) => heard.requests.push([id, method]),
    }),
    sent: () =>
      Buffer.concat(written)
        .toString()
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as JsonObject),
  };
}

test('codex.rpc: answers find their question, in any order and in any pieces', async () => {
  const x = line();
  const [a, b] = [x.line.ask('one'), x.line.ask('two', { n: 1 })];
  x.out.write('{"id":2,"result":{"who":"two"}}\n{"id":1,"res');
  x.out.write('ult":{"who":"one"}}\n{"method":"told","params":{"é":"ü"}}\n{"id":"q","method":"asked"}\n');
  assert.deepEqual([await a, await b], [{ who: 'one' }, { who: 'two' }]);
  await x.clock.advance(0);
  assert.deepEqual(x.heard, { notices: [['told', { é: 'ü' }]], requests: [['q', 'asked']] });
  assert.deepEqual(x.sent(), [
    { method: 'one', id: 1 },
    { method: 'two', id: 2, params: { n: 1 } },
  ]);
});

test('codex.rpc: an answer that comes while the question is still being written is not lost', async () => {
  const x = line();
  x.stdin.on('data', () => x.out.write('{"id":1,"result":{"who":"quick"}}\n'));
  assert.deepEqual(await x.line.ask('one', {}, 1000), { who: 'quick' });
  assert.equal(x.clock.waiting, 0);
});

test('codex.rpc: an error, a silence and an end each reject', async () => {
  const x = line();
  const refused = x.line.ask('one');
  x.out.write('{"id":1,"error":{"code":-32600,"message":"no"}}\n');
  await assert.rejects(refused, (e) => e instanceof Refused && e.code === -32600);
  const silent = assert.rejects(x.line.ask('two', {}, 1000), /did not answer two/);
  await x.clock.advance(1000);
  await silent;
  const open = assert.rejects(x.line.ask('three'), /has ended/);
  x.out.destroy();
  await open;
  assert.equal(await x.line.over, null);
  await assert.rejects(x.line.ask('four'), /has ended/);
});

test('codex.rpc: what is no message, or is without end, ends the line', async () => {
  for (const words of ['hello\n', '[1]\n', '7\n']) {
    const x = line();
    x.out.write(words);
    assert.match((await x.line.over)?.message ?? '', /no message/);
  }
  const x = line();
  const piece = Buffer.alloc(1024 * 1024, 0x20);
  for (let n = 0; n <= MOST_LINE_BYTES / piece.length; n++) x.out.write(piece);
  assert.match((await x.line.over)?.message ?? '', /no message/);
});

test('codex.limits: the fuller window counts, and what an update leaves out stands', () => {
  const l = new Limits();
  assert.deepEqual(l.room('m'), { left: 'unknown', usedPct: null }, 'nothing was said yet');
  l.read({
    rateLimits: {
      ...{ limitId: 'codex', primary: { usedPercent: 20, resetsAt: 100 } },
      secondary: { usedPercent: 60, resetsAt: 900 },
    },
  });
  assert.deepEqual(l.room('m'), { left: 'some', usedPct: 60, fullAgainAt: 900_000 });
  l.update({
    rateLimits: { limitId: 'codex', primary: { usedPercent: 100, resetsAt: 100 }, secondary: null },
  });
  assert.deepEqual(l.room('m'), {
    ...{ left: 'none', usedPct: 100, fullAgainAt: 100_000, goesOnAt: 100_000 },
  });
});

test('codex.limits: a limit of one model is that model’s, and credits never make room', () => {
  const l = new Limits();
  l.read({
    ...limitsAt(10),
    rateLimitsByLimitId: {
      small: { limitId: 'small', normalModelSlug: 'gpt-small', primary: { usedPercent: 100, resetsAt: 5 } },
    },
  });
  assert.equal(l.room('gpt-small').left, 'none');
  assert.equal(l.room('gpt-large').left, 'some');
  const credits = { hasCredits: true, unlimited: false, balance: '50' };
  l.read(limitsAt(100, { credits }));
  assert.equal(l.room('m').left, 'none');
  l.read(limitsAt(50, { credits }, null));
  assert.equal(l.room('m').left, 'unknown');
  l.read(limitsAt(50, { credits }));
  assert.equal(l.room('m').left, 'some', 'the vendor itself says that the included use goes on');
});

test('codex.limits: a time is told only from what is used up', () => {
  const l = new Limits();
  const window = (usedPercent: number, resetsAt: number): JsonObject => ({ usedPercent, resetsAt });
  l.read(limitsAt(0, { primary: window(50, 7) }, false));
  assert.deepEqual(l.room('m'), { left: 'none', usedPct: 50, fullAgainAt: 7_000 });
  l.read(limitsAt(0, { primary: window(100, 7), secondary: window(100, 90) }));
  assert.equal(l.room('m').goesOnAt, 90_000, 'both have to begin afresh');
  l.read(limitsAt(0, { primary: window(99, 7), secondary: window(10, 90), rateLimitReachedType: 'primary' }));
  assert.deepEqual([l.room('m').left, l.room('m').goesOnAt], ['none', 7_000], 'a share is rounded');
});

test('codex.errors: a limit, a lost sign-in and an outage are told apart', () => {
  assert.deepEqual(failureOf('usageLimitExceeded'), { status: 429, error: 'rate_limit', isLimit: true });
  assert.equal(failureOf('unauthorized').error, 'authentication_failed');
  assert.equal(failureOf('serverOverloaded').error, 'overloaded');
  assert.equal(failureOf({ httpConnectionFailed: { httpStatusCode: 401 } }).error, 'authentication_failed');
  assert.deepEqual(failureOf({ httpConnectionFailed: { httpStatusCode: 502 } }), {
    status: 502,
    isLimit: false,
  });
  assert.deepEqual(failureOf('a new one'), { status: null, isLimit: false });
  assert.deepEqual(failureOf(null), { status: null, isLimit: false });
});

test('codex.offered: every way in which a request can offer something is read', () => {
  const f = (name: string): JsonObject => ({ type: 'function', name });
  assert.deepEqual(
    offeredIn({ tools: [f('a'), { type: 'web_search' }, { type: 'custom', name: 'patch' }] }),
    [...['a', 'web_search:', 'custom:patch']],
  );
  assert.deepEqual(
    offeredIn({ input: [{ type: 'message' }, { type: 'additional_tools', tools: [f('a'), f('b')] }] }),
    [...['a', 'b']],
  );
  assert.deepEqual(offeredIn({ tools: [{ type: 'namespace', name: 'own', tools: [f('a')] }] }), [
    'own.',
    'own.a',
  ]);
  const roof = (name: string, ...tools: JsonObject[]): JsonObject => ({ type: 'namespace', name, tools });
  const entry = (...tools: JsonObject[]): JsonObject => ({ input: [{ type: 'additional_tools', tools }] });
  assert.deepEqual(
    offeredIn(entry(roof('functions', f('a'), f('b')))),
    ['a', 'b'],
    'as the real program does',
  );
  assert.deepEqual(
    offeredIn(entry(roof('functions', f('a'), { type: 'custom', name: 'exec' }), roof('others', f('b')))),
    ['a', 'custom:exec', 'others.', 'others.b'],
  );
  assert.deepEqual(offeredIn(entry(roof('functions', roof('functions', f('a'))))), [
    'functions.',
    'functions.a',
  ]);
  assert.deepEqual(offeredIn({ tools: [7, { name: 'no kind' }] }), ['?', '?:no kind']);
  assert.deepEqual(offeredIn({}), []);
});
