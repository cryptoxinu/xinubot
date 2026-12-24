import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type Hands,
  type HostResults,
  isComplete,
  measureHost,
  ours,
  programsIn,
  refusal,
  requestsBetween,
  wakeupsIn,
} from '../../src/host.ts';
import { costs, estimate, traceLoad } from '../../src/live.ts';

// Recorded from a Mac, with invented names and places.
const APP = '/Applications/Xinu Host.app';
const PS = `
    1     0  27568 /sbin/launchd
  501     1  40960 ${APP}/Contents/MacOS/Xinu Host
  502   501 102400 ${APP}/Contents/Resources/daemon/xinud
  503   502  20480 /usr/local/bin/some server
  504   502 512000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  505   504 512000 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/x
  600     1 204800 /Applications/Xinu Bot.app/Contents/MacOS/Xinu Bot
  601     1  10240 /opt/a copy/xinud
`;
const AT_REST = PS.replace(/^ +50[345] .*\n/gm, '');
const top = (a: number, b: number): string =>
  `Processes: 700 total, 3 running\nPhysMem: 63G used\n\nPID    IDLEW\n1      53   \n501    ${a}+  \n502    ${b}  \n600    9000 \n`;

test('host.script: our programs are found by their paths, with what they started, and nothing else is', () => {
  const { daemon, helper } = ours(programsIn(PS), APP);
  assert.deepEqual(
    [daemon.map((p) => p.pid), helper.map((p) => p.pid)],
    [[502, 503], [501]],
    'Chrome, the chat app and a copy elsewhere are not counted',
  );
  assert.equal(daemon[0]?.mb, 100);
  assert.deepEqual(ours([], APP), { daemon: [], helper: [] });
  const woken = wakeupsIn(top(12, 340));
  assert.deepEqual([woken.get(501), woken.get(502), woken.size], [12, 340, 4]);
});

test('host.script: a cost that grew is at least one request, and so is one that is taken as free', () => {
  const usage = (costs: Record<string, number>, count = 0): Parameters<typeof requestsBetween>[0] => ({
    byDay: Object.entries(costs).map(([day, costMicro]) => ({ day, costMicro })),
    assumedFree: { count },
  });
  assert.equal(requestsBetween(usage({ a: 5 }), usage({ a: 5 })), 0);
  assert.equal(requestsBetween(usage({ a: 5 }), usage({ a: 6 })), 1);
  assert.equal(requestsBetween(usage({ a: 5 }), usage({ a: 5, b: 1 })), 1);
  assert.equal(requestsBetween(usage({ a: 5, b: 1 }), usage({ b: 1 })), 0, 'a day that left the report');
  assert.equal(requestsBetween(usage({}), usage({}, 1)), 1);
});

test('host.script: it refuses CI, an administrator, another system and a folder in a working tree', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-host-'));
  t.after(() => rmSync(folder, { recursive: true }));
  mkdirSync(join(folder, 'tree/.git'), { recursive: true });
  const fine = { env: {}, platform: 'darwin', uid: 501, out: join(folder, 'new/one') };
  assert.equal(refusal(fine), null);
  assert.match(refusal({ ...fine, env: { CI: 'true' } }) ?? '', /CI/);
  assert.match(refusal({ ...fine, env: { GITHUB_ACTIONS: 'true' } }) ?? '', /CI/);
  assert.match(refusal({ ...fine, uid: 0 }) ?? '', /administrator/);
  assert.match(refusal({ ...fine, platform: 'linux' }) ?? '', /Mac/);
  assert.match(refusal({ ...fine, out: join(folder, 'tree/deep/er') }) ?? '', /outside every repository/);
  assert.match(refusal({ ...fine, out: import.meta.dirname }) ?? '', /outside every repository/);
});

const CANARY = 'canary-7f3a';
/** A Mac on which each request takes 200 ms, with the clock of the test. */
function mac(o: { yes?: (question: string) => boolean; spends?: boolean } = {}): Hands & {
  ran: { program: string; args: readonly string[]; input?: string }[];
  asked: string[];
} {
  let now = Date.parse('2027-01-15T08:00:00Z');
  let stoppedAt: number | null = null;
  let turn = 0;
  let reads = 0;
  let usages = 0;
  const ran: { program: string; args: readonly string[]; input?: string }[] = [];
  const asked: string[] = [];
  const client = (args: readonly string[]): string => {
    switch (args[2] ?? '') {
      case 'diagnose':
        return '{"link":{}}\n';
      case 'usage':
        usages += 1;
        return JSON.stringify({
          byDay: [{ day: '2027-01-15', costMicro: o.spends === true ? usages : 7 }],
          assumedFree: { count: 0 },
        });
      case 'new':
        return `{"id":"t1","title":"${CANARY}"}\n`;
      case 'send':
        turn += 1;
        reads = 0;
        return `{"messageId":"m${turn}","runId":"r${turn}"}\n`;
      case 'read':
        reads += 1;
        return reads === 1
          ? `{"role":"owner","runId":"r${turn}","blocks":[{}]}\n`
          : `{"role":"bot","runId":"r${turn}","blocks":[{"text":"${CANARY}"}]}\n`;
      default:
        throw new Error(`no such command ${args[2] ?? ''}`);
    }
  };
  return {
    ran,
    asked,
    now: () => now,
    wait: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    say: () => undefined,
    ask: (question) => {
      asked.push(question);
      return Promise.resolve(o.yes?.(question) ?? true);
    },
    run: (program, args, input) => {
      ran.push({ program, args, ...(input === undefined ? {} : { input }) });
      now += 200;
      if (program.endsWith('/xinu-stop')) {
        stoppedAt = now;
        return Promise.resolve('Stopped.\n');
      }
      if (program === '/bin/ps') {
        // The owner chooses Start three seconds after the Stop.
        const down = stoppedAt !== null && now - stoppedAt < 3000;
        return Promise.resolve(down ? '    1     0  27568 /sbin/launchd\n' : AT_REST);
      }
      if (program === '/usr/bin/top')
        return Promise.resolve(top(ran.filter((r) => r.program === program).length * 10, 0));
      if (program === '/usr/bin/du') return Promise.resolve(`20480\t/places/${CANARY}/data\n`);
      return Promise.resolve(client(args));
    },
  };
}
const WHERE = {
  app: APP,
  data: `/places/${CANARY}/data`,
  client: ['/opt/node', 'xinu.mjs'],
  bot: 'chief',
} as const;
const O = { commit: 'c0ffee', fixtures: 'f', previous: null };
const shown = (r: HostResults): Record<string, unknown> =>
  Object.fromEntries(r.metrics.map((m) => [m.id, [m.value, m.status]]));

test('host.script: a whole run takes every number, asks before each step and starts no program with extra rights', async () => {
  const h = mac();
  const yesterday = { startedAt: '2027-01-13T08:00:00.000Z', dataMb: 10 } as HostResults;
  const r = await measureHost(h, WHERE, { ...O, previous: yesterday });
  const { 'startup.ms': start, ...others } = shown(r);
  assert.deepEqual(others, {
    'daemon.rss_cold': [100, 'pass'],
    'daemon.rss_used': [100, 'pass'],
    'helper.rss_cold': [40, 'pass'],
    'helper.rss_used': [40, 'pass'],
    'host.idle_model_calls': [0, 'pass'],
    'host.idle_children': [0, 'pass'],
    'idle.wakeups': [10, 'watch'],
    'disk.growth_day': [5, 'watch'],
    'push.latency': [null, 'not_measured'],
  });
  // From the last look without a daemon: two looks of 200 ms, the wait between them and the request itself.
  assert.deepEqual(start, [650, 'pass']);
  assert.ok(isComplete(r.metrics));
  assert.equal(h.asked.length, 4 + 10);
  assert.match(h.asked.find((q) => q.includes('Send them?')) ?? '', /at most about \d+\.\d\d dollars/);
  // Whatever model the bot has: no other with a known price costs more for the same ten turns.
  const told = Number(/at most about (\d+\.\d\d) dollars/.exec(h.asked.join('\n'))?.[1]);
  const dearest = Math.max(...costs(traceLoad()).map((c) => c.dollars));
  assert.ok(told >= dearest - 0.005, `${told} and ${dearest}`);
  assert.ok(dearest > Math.max(...estimate(traceLoad()).map((e) => e.dollars ?? 0)), 'not a middle model');
  const programs = new Set(h.ran.map((x) => x.program));
  assert.deepEqual([...programs].sort(), [
    ...[`${APP}/Contents/MacOS/xinu-stop`, '/bin/ps', '/opt/node', '/usr/bin/du', '/usr/bin/top'],
  ]);
  assert.equal(h.ran.filter((x) => x.input !== undefined).length, 10, 'one text for each turn');
  // Of our own thread alone anything is read, and of what was read nothing is kept.
  assert.deepEqual(
    new Set(h.ran.flatMap(({ args }) => (args[2] === 'read' ? [args[3]] : []))),
    new Set(['t1']),
  );
  assert.ok(!JSON.stringify(r).includes(CANARY));
});

test('host.script: what the owner skips is not measured, and says so', async () => {
  const h = mac({ yes: (q) => q.startsWith('The size') });
  const r = await measureHost(h, WHERE, O);
  assert.deepEqual(new Set(r.metrics.map((m) => m.status)), new Set(['not_measured']));
  assert.equal(r.metrics.find((m) => m.id === 'startup.ms')?.reason, 'the owner skipped this step');
  assert.match(r.metrics.find((m) => m.id === 'disk.growth_day')?.reason ?? '', /a day before/);
  assert.equal(r.dataMb, 20, 'the next run can compare with it');
  assert.ok(!isComplete(r.metrics));
  assert.deepEqual([...new Set(h.ran.map((x) => x.program))], ['/usr/bin/du'], 'nothing was stopped or sent');
});

test('host.script: nine starts are no measurement, and a request in the idle hour fails its budget', async () => {
  const h = mac({ yes: (q) => !q.startsWith('Start 10'), spends: true });
  const r = await measureHost(h, WHERE, O);
  assert.deepEqual(shown(r)['startup.ms'], [null, 'not_measured']);
  assert.deepEqual(shown(r)['host.idle_model_calls'], [1, 'fail']);
});
