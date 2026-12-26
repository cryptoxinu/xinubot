import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  familyOf,
  faultsIn,
  footprintIn,
  footprintOf,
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
      // One that names nothing, and one that only waits to be collected.
      '  400   300   300 S    Thu Dec 24 09:15:02 2026',
      '  401   100   100 Z    Thu Dec 24 09:15:02 2026 (Chrome Helper)',
      '',
    ].join('\n'),
  );
  assert.equal(ps.length, 7);
  assert.deepEqual(
    familyOf('/d/profiles/work', ps, 300).map((p) => p.pid),
    [100, 101, 102],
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
