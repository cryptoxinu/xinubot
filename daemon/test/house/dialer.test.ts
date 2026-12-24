import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { type Home, LOOPBACK, isOfHome } from '../../src/house/local/address.ts';
import { loopbackDialer } from '../../src/house/local/dialer.ts';
import type { LogFields, Logger } from '../../src/log.ts';

const HOME: Home = { prefixes: ['192.168.4.0/22', 'fd12:3456:789a:1::/64'], interface: 'en0' };

const refused = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_refused';
function logger(): Logger & { lines: [string, LogFields | undefined][] } {
  const lines: [string, LogFields | undefined][] = [];
  return { lines, info: (event, f) => void lines.push([event, f]), error: () => assert.fail('no error') };
}

test('house.dialer.refuses: only the home, in the one notation of an address', () => {
  for (const address of [
    ...[
      '192.168.4.1',
      '192.168.7.254',
      'fd12:3456:789a:1::9',
      'fd12:3456:789a:1:0:0:0:9',
      'FD12:3456:789A:1::9',
    ],
    ...['fe80::1%en0', '::ffff:192.168.5.5'],
  ])
    assert.equal(isOfHome(address, HOME), true, address);

  for (const address of [
    // Another network, the host itself, the way out, everything that means more than one.
    ...[
      '192.168.3.255',
      '192.168.8.0',
      '10.0.0.1',
      '172.16.0.1',
      '8.8.8.8',
      '127.0.0.1',
      '0.0.0.0',
      '255.255.255.255',
    ],
    ...['224.0.0.251', '239.255.255.250', '169.254.169.254', '100.64.0.1', '192.0.2.1'],
    ...['fd12:3456:789a:2::9', '2001:db8::1', '::1', '::', 'ff02::fb', 'fd00::1'],
    // Link-local, but of another interface, or of nobody knows which.
    ...['fe80::1', 'fe80::1%en1', 'fe80::1%', 'fe80::1%en0%en1', 'fd12:3456:789a:1::9%en1'],
    // The same machine in clothes that some resolvers take.
    ...[
      '3232236545',
      '0xC0A80401',
      '0300.0250.4.1',
      '192.168.1025',
      '192.168.4.01',
      '192.168.4.1.',
      ' 192.168.4.1',
    ],
    ...[
      '192.168.4.1 ',
      '192.168.4.1:80',
      '[fd12:3456:789a:1::9]',
      '192.168.4.1/24',
      '١٩٢.١٦٨.٤.١',
      '192。168。4。1',
    ],
    ...['::ffff:8.8.8.8', '::ffff:7f00:1', '::192.168.4.1', '64:ff9b::192.168.4.1', '2002:c0a8:401::1'],
    // A name is never looked up.
    ...['localhost', 'lamp.local', 'router', 'example.com', ''],
  ])
    assert.equal(isOfHome(address, HOME), false, address);
});

test('house.dialer.refuses: without a home there is no address at all', () => {
  for (const address of ['192.168.4.1', 'fe80::1%en0', '127.0.0.1', '::1'])
    assert.equal(isOfHome(address, { prefixes: [], interface: null }), false, address);
  assert.equal(isOfHome('127.0.0.1', LOOPBACK), true);
  assert.equal(isOfHome('::1', LOOPBACK), true);
  assert.equal(isOfHome('192.168.4.1', LOOPBACK), false);
  assert.equal(isOfHome('fe80::1%en0', LOOPBACK), false);
});

test('house.dialer.refuses: the loopback form reaches nothing else, by stream or by datagram, and says so once each', async (t) => {
  const log = logger();
  const dialer = loopbackDialer({ log, hub: 1 });
  const { signal } = new AbortController();
  for (const address of [
    '192.168.4.1',
    '8.8.8.8',
    'localhost',
    '224.0.0.251',
    'fe80::1%lo0',
    '0.0.0.0',
    '2130706433',
  ])
    await assert.rejects(dialer.connect(address, 80, { signal }), refused, address);
  for (const port of [0, -1, 65_536, 1.5])
    await assert.rejects(dialer.connect('127.0.0.1', port, { signal }), refused);
  assert.equal(log.lines.length, 11);
  assert.deepEqual(new Set(log.lines.map(([event]) => event)), new Set(['house.dial_refused']));
  // The line says what was refused by its form, not where it lies.
  assert.ok(!JSON.stringify(log.lines).includes('192.168'));

  const home = await dialer.udp('home', { family: 4 });
  t.after(() => home.close());
  for (const address of ['192.168.4.1', '224.0.0.251', '255.255.255.255', '::1'])
    await assert.rejects(home.send(new Uint8Array([1]), { address, port: 5540 }), refused, address);
  await assert.rejects(home.send(new Uint8Array([1])), refused);
});
