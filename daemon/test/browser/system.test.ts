import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Proc,
  familyOf,
  faultsIn,
  footprintIn,
  footprintOf,
  identifiedBy,
  processesIn,
  socketsIn,
} from '../../src/browser/chrome/system.ts';

test('chrome.family: the processes of one profile and no other', () => {
  const ps = processesIn(
    [
      '  100     1   100 Ss   Thu Dec 24 09:15:02 2026 /Apps/Chrome --user-data-dir=/d/profiles/work --headless',
      '  101   100   100 S    Thu Dec 24 09:15:03 2026 /Apps/Chrome Helper (Renderer) --type=renderer',
      '  102   101   100 S    Thu Dec 24 09:15:03 2026 /Apps/Chrome Helper',
      '  200     1   200 S+   Thu Dec  3 09:15:02 2026 /Apps/Chrome --user-data-dir=/d/profiles/work2',
      '  201     1   201 S    Thu Dec  3 09:15:02 2026 /Apps/Chrome --user-data-dir=/d/profiles/work/acc_1 --x',
      '  300     1   300 S    Thu Dec 24 09:15:02 2026 /bin/daemon --profile=/d/profiles/work',
      // One outside the family, and one that only waits to be collected.
      '  400   300   300 S    Thu Dec 24 09:15:02 2026 /bin/tool',
      '  401   100   100 Z    Thu Dec 24 09:15:02 2026 (Chrome Helper)',
      '',
    ].join('\n'),
  );
  assert.equal(ps.length, 7);
  assert.deepEqual(
    familyOf('/d/profiles/work', ps, 300).map((p) => p.pid),
    [100, 101, 102],
  );
  assert.deepEqual(
    familyOf('/d/profiles/work', ps, 300, undefined, undefined, 'tree').map((p) => p.pid),
    [100, 101, 102, 201],
  );
  // One that names nothing, and whose parent is gone, is found by its group.
  assert.deepEqual(
    familyOf('/d/profiles/none', ps, 300, new Set([200])).map((p) => p.pid),
    [200],
  );
  // A line that cannot be read could be any process.
  assert.throws(() =>
    processesIn('  100     1   100 Ss   Thu Dec 24 09:15:02 2026 /Apps/Chrome\nps: no memory'),
  );
  assert.throws(() => processesIn('  100     1   100 Ss   Thu Foo 99 09:15:02 2026 /Apps/Chrome'));
});

/** A Mac whose table and whose kernel say what a test wants, look by look. The last word of each stays. */
function macOf(tables: readonly Proc[][], kernel: (pid: number, look: number) => Proc | null) {
  const looks = { kernel: 0, table: 0 };
  return {
    looks,
    table: () => Promise.resolve(tables[Math.min(looks.table++, tables.length - 1)] ?? []),
    kernel(pids: readonly number[]) {
      const look = looks.kernel++;
      const row = (p: Proc | null) => p && [p.pid, p.pgid, p.ppid, 501, p.startedAt, 7, '/Apps/Chrome'];
      return Promise.resolve(pids.map((pid) => row(kernel(pid, look))));
    },
  };
}
const proc = (pid: number, more: Partial<Proc> = {}): Proc => ({
  ...{ pid, ppid: 1, pgid: 100, startedAt: 1000, command: '/Apps/Chrome' },
  ...more,
});
const [MAIN, HELPER, TAB] = [proc(100), proc(101, { ppid: 100 }), proc(102, { ppid: 101 })];
const pidsOf = (ps: readonly Proc[]): number[] => ps.map((p) => p.pid);

test('chrome.identities: a process that ends while it is looked at does not make the look fail', async () => {
  // The helper ends, and its child gets another parent.
  const child = { ...TAB, ppid: 1 };
  const mac = macOf([[MAIN, child]], (pid) => ({ 100: MAIN, 102: child })[pid] ?? null);
  const found = await identifiedBy(mac, [MAIN, HELPER, TAB]);
  assert.deepEqual(pidsOf(found), [100, 102]);
  assert.deepEqual([found[1]?.ppid, found[1]?.uid, found[1]?.executable], [1, 501, '/Apps/Chrome']);
  assert.deepEqual(mac.looks, { kernel: 2, table: 1 }, 'only what is open is looked at again');
  // Its number belongs to another one now.
  const other = { ...HELPER, startedAt: 2000 };
  assert.deepEqual(
    pidsOf(
      await identifiedBy(
        macOf([[MAIN, other]], (pid) => (pid === 100 ? MAIN : other)),
        [MAIN, HELPER],
      ),
    ),
    [100],
  );
});

test('chrome.identities: a process that is there and that nobody can identify never counts as gone', async () => {
  const late = macOf([[MAIN, HELPER]], (pid, look) => (pid === 100 ? MAIN : look < 3 ? null : HELPER));
  assert.deepEqual(pidsOf(await identifiedBy(late, [MAIN, HELPER])), [100, 101]);
  const never = macOf([[MAIN, HELPER]], (pid) => (pid === 100 ? MAIN : null));
  await assert.rejects(identifiedBy(never, [MAIN, HELPER]), /incomplete process identities/);
  // Nor when the Mac gives no whole table to compare it with.
  const silent = { ...never, table: () => Promise.reject(new Error('/bin/ps gave no whole answer')) };
  await assert.rejects(identifiedBy(silent, [MAIN, HELPER]), /no whole answer/);
  assert.deepEqual(await identifiedBy(never, []), []);
});

test('launch.memory_sum: the memory of these processes and no others', () => {
  const text = 'PID    MEM\n100    120M+\n101*   1.5G\n102    512K\n999    8G\n';
  const said = (pid: number, bytes: number): string =>
    `Helper (Renderer) [${pid}]: 64-bit    Footprint: ${bytes} B (16384 bytes per page)\n\nAuxiliary data:\n    phys_footprint: ${bytes} B\n    phys_footprint_peak: 99999999 B\n`;
  assert.equal(footprintOf(said(100, 1000) + said(101, 24), [100, 101]), 1024);
  assert.equal(footprintOf(said(100, 1000), [100, 101]), null);
  assert.equal(footprintIn(text, [100, 101, 102]), 120 * 1024 ** 2 + 1.5 * 1024 ** 3 + 512 * 1024);
});

test('chrome.proxy_only: what listens, goes past the proxy or can be steered is a fault', () => {
  const tcp = socketsIn(
    'p100\nf30\nPTCP\nn127.0.0.1:50000->127.0.0.1:4100\nTST=ESTABLISHED\nf31\nPTCP\nn198.51.100.5:50001->93.184.216.34:443\nTST=ESTABLISHED\n' +
      'f32\nPTCP\nn127.0.0.1:9222\nTST=LISTEN\nf33\nPUDP\nn*:5353\nf34\nPUDP\nn*:61000\n',
    false,
  );
  assert.equal(tcp.length, 5);
  assert.deepEqual(faultsIn(tcp, 4100), [
    'it has a connection beside the proxy',
    'it listens on 127.0.0.1:9222',
    'it uses UDP beside the proxy',
  ]);
  const unix = socketsIn('p100\nf40\nn/d/SingletonSocket\nf41\nn/d/devtools.sock\n', true);
  assert.deepEqual(faultsIn(unix, 4100), ['it has a debugging socket']);
});

test('chrome.known: a helper without arguments, ancestry or the original group stays visible', () => {
  const [helper] = processesIn('  101 1 101 S Thu Dec 24 09:15:03 2026');
  assert.ok(helper);
  assert.throws(() => familyOf('/profile', [helper], 300), /missing arguments/);
  assert.deepEqual(familyOf('/profile', [helper], 300, new Set(), new Set([101])), [helper]);
});

test('chrome.precise: an account, executable or microsecond change invalidates a signal', async () => {
  const { sameProcess } = await import('../../src/browser/chrome/system.ts');
  const p = {
    pid: process.pid + 1,
    ppid: 1,
    pgid: 9,
    uid: process.getuid?.() ?? -1,
    startedAt: 100,
    startedMicros: 12,
    executable: '/Chrome',
    command: 'Chrome',
  };
  assert.equal(sameProcess(p, p), true);
  for (const change of [{ uid: -1 }, { executable: '/other' }, { startedMicros: 13 }])
    assert.equal(sameProcess(p, { ...p, ...change }), false);
});

test('chrome.signal: right before it only the same process counts, and one that is gone keeps no other from its end', async (t) => {
  const { endMatching, stillThere } = await import('../../src/browser/chrome/system.ts');
  const uid = process.getuid?.() ?? -1;
  const proc = (pid: number): Proc => ({
    ...{ pid, ppid: 1, pgid: 9, uid, startedAt: 100, startedMicros: 12 },
    ...{ executable: '/Chrome', command: 'Chrome' },
  });
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((n) => proc(process.pid + n)) as [Proc, Proc, Proc, Proc, Proc];
  const row = (p: Proc, o: Partial<Proc> = {}): unknown[] => {
    const x = { ...p, ...o };
    return [x.pid, x.pgid, x.ppid, x.uid, x.startedAt, x.startedMicros, x.executable];
  };
  const ps = [a, b, c, d, e];
  const now = stillThere(ps, [
    // With another parent and group it is still the same one.
    row(a, { ppid: 7, pgid: 8 }),
    null,
    row(c, { startedMicros: 13 }),
    row(d, { uid: uid + 1 }),
    row(e),
  ]);
  assert.deepEqual(now, [{ ...a, ppid: 7, pgid: 8 }, e]);
  assert.deepEqual(stillThere([a], [row(a, { executable: '/other' })]), []);

  const given: number[] = [];
  let code = '';
  t.mock.method(process, 'kill', (pid: number) => {
    given.push(pid);
    if (pid === a.pid) throw Object.assign(new Error(code), { code });
    return true;
  });
  for (code of ['ESRCH', 'EPERM']) endMatching(ps, now, 'SIGTERM', () => true);
  assert.deepEqual(given.splice(0), [a.pid, e.pid, a.pid, e.pid]);
  code = 'EINVAL';
  assert.throws(() => endMatching(ps, now, 'SIGTERM', () => true), { code });
});

test('chrome.whole_table: a failed listing or a missing daemon never establishes absence', async () => {
  const { wholeTable } = await import('../../src/browser/chrome/system.ts');
  const row = '  101 1 101 S Thu Dec 24 09:15:03 2026 /daemon';
  assert.throws(() => wholeTable(1, row, 101), /whole answer/);
  assert.throws(() => wholeTable(0, row, 102), /whole answer/);
  assert.equal(wholeTable(0, row, 101).length, 1);
});
