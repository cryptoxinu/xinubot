import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isControlSite } from '../../src/policy/hard-blocks.ts';
import { hostOf, refusedAddress, refusedHost } from '../../src/web/egress/addresses.ts';

const OWN = [
  { address: '198.20.7.9', prefix: 24 },
  { address: '2a02:1234:5678:9abc::17', prefix: 64 },
  // A tunnel that says it leads everywhere.
  { address: '45.8.8.8', prefix: 0 },
];

/** Spellings of addresses that nothing may reach. */
const REFUSED = {
  loopback: [
    ...['127.0.0.1', '127.1', '127.0.1', '127.255.255.254', '2130706433', '0x7f000001', '0x7F.0.0.1'],
    ...[
      '0177.0.0.1',
      '0177.0.0.01',
      '017700000001',
      '0x7f.1',
      '127.0.0.1.',
      '127.0.0.0x1',
      '0x7f.0x0.0x0.0x1',
    ],
    ...['１２７.０.０.１', '127。0。0。1', '127．0．0．1', '①②⑦.0.0.1', '[::1]', '::1', '[0:0:0:0:0:0:0:1]'],
    ...['[0000:0000:0000:0000:0000:0000:0000:0001]', '[::0001]'],
  ],
  names: [
    ...[
      'localhost',
      'LOCALHOST',
      'localhost.',
      'a.localhost',
      'ｌｏｃａｌｈｏｓｔ',
      'printer.local',
      'printer.local.',
    ],
    ...['PRINTER.LOCAL', 'router', 'metadata.google.internal', 'nas.lan', 'box.fritz.box', 'mac.ts.net'],
    ...['intranet', 'host.home.arpa', 'files.corp', 'wiki.internal', 'pc.home'],
  ],
  private: [
    ...[
      '10.0.0.1',
      '10.1',
      '10.255.255.255',
      '0xa000001',
      '012.0.0.1',
      '167772161',
      '172.16.0.1',
      '172.31.255.255',
    ],
    ...['0xac100001', '172.16.1', '192.168.0.1', '192.168.1', '0xc0a80001', '3232235521', '0300.0250.0.1'],
    ...['192.168.255.255', '１０.0.0.1'],
  ],
  special: [
    ...['0.0.0.0', '0', '0x0', '0.1.2.3', '00000', '100.64.0.1', '100.127.255.254', '100.100.100.200'],
    ...['169.254.169.254', '169.254.0.1', '0xa9fea9fe', '2852039166', '0251.0376.0251.0376', '169.254.43518'],
    ...['192.0.0.1', '192.0.0.192', '192.0.2.1', '198.51.100.7', '203.0.113.9', '192.88.99.1', '198.18.0.1'],
    ...['198.19.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255', '0xffffffff'],
    ...['4294967295', '168.63.129.16'],
  ],
  six: [
    ...[
      '[::]',
      '::',
      '[fe80::1]',
      'febf::1',
      '[fec0::1]',
      '[fc00::1]',
      '[fd00:ec2::254]',
      'fdff::1',
      '[ff02::1]',
    ],
    ...[
      '[ff0e::1]',
      '[100::1]',
      '[2001:db8::1]',
      '[2001:db8:ffff::1]',
      '[3fff::1]',
      '[3fff:fff::1]',
      '[4000::1]',
    ],
    ...['[5f00::1]', '[1000::1]', '[e000::1]', '[2001:2::1]', '[2001:10::1]', '[2001:20::1]'],
  ],
  inside: [
    ...['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '::ffff:10.0.0.1', '[::ffff:8.8.8.8]', '[::127.0.0.1]'],
    ...['[::7f00:1]', '[::8.8.8.8]', '[64:ff9b::127.0.0.1]', '[64:ff9b::7f00:1]', '[64:ff9b:1::a00:1]'],
    ...['[2002:7f00:1::]', '[2002:a00:1::1]', '[2002:c0a8:1::1]', '[2001::1]', '[2001:0:7f00:1::]'],
    ...['[2001:0:4136:e378:8000:63bf:80ff:fffe]', '[::ffff:0:127.0.0.1]', '[::ffff:0:7f00:1]'],
  ],
  own: [
    '198.20.7.1',
    '198.20.7.255',
    '0xc6140701',
    '[2a02:1234:5678:9abc::1]',
    '2a02:1234:5678:9abc:ffff::',
    '45.8.8.8',
  ],
  none: [
    ...['', ' ', '[fe80::1%en0]', 'fe80::1%en0', '[::1%25lo0]', '127.0.0.1:80', '127.0.0.1/8', 'a@127.0.0.1'],
    ...[
      '127.0.0.1#x.example',
      '127.0.0.1?x.example',
      '[::1',
      '::1]',
      '256.256.256.256',
      '1.2.3.4.5',
      '0x',
      'a b.example',
    ],
    ...['127.0.0.1\\.example', 'x\n.example', '%31%32%37.0.0.1', '[127.0.0.1]', `${'a'.repeat(300)}.example`],
  ],
};
const PUBLIC = [
  ...[
    '1.1.1.1',
    '8.8.8.8',
    '9.9.9.9',
    '0x08080808',
    '134744072',
    '172.15.255.255',
    '172.32.0.1',
    '192.167.255.255',
  ],
  ...[
    '100.63.255.255',
    '100.128.0.1',
    '198.17.255.255',
    '198.20.8.1',
    '169.253.0.1',
    '223.255.255.255',
    '45.8.8.9',
  ],
  ...['[2606:4700:4700::1111]', '2001:4860:4860::8888', '[2a02:1234:5678:9bbc::1]', '2620:fe::fe'],
  ...['example.com', 'EXAMPLE.org.', 'localhost.example', 'bücher.example', '10.example', 'local.example'],
];

const why = (given: string): string | null => {
  const host = hostOf(given);
  return host === null ? 'no_host' : refusedHost(host, OWN);
};

test('addresses.table', () => {
  const all = Object.values(REFUSED).flat();
  assert.ok(all.length >= 120, `${all.length} spellings`);
  assert.equal(new Set(all).size, all.length);
  for (const given of all) assert.notEqual(why(given), null, JSON.stringify(given));
  assert.ok(PUBLIC.length >= 20);
  for (const given of PUBLIC) assert.equal(why(given), null, given);
});

test('addresses.spellings: each way to write a name or a number gives the one that the lists know, or none', () => {
  const spelled: Record<string, string[]> = {
    'bank.example': [
      ...['bank.example.', 'BANK.Example', 'Bank.eXample.', 'bank。example', 'bank．example', 'bank｡example'],
      ...[
        'bank.example。',
        'ｂａｎｋ.example',
        'ＢＡＮＫ．ｅｘａｍｐｌｅ．',
        'ba\u00adnk.example',
        'ba\u200bnk.example',
        '𝐛ank.example',
      ],
    ],
    'xn--bcher-kva.example': [
      'bücher.example',
      'BÜCHER.example.',
      'bu\u0308cher.example',
      'XN--BCHER-KVA.example',
    ],
    '8.8.8.8': [
      ...[
        '8.8.8.8.',
        '134744072',
        '134744072.',
        '0x08080808',
        '010.010.010.010',
        '8.8.2056',
        '0x8.0x8.0x8.0x8',
      ],
      ...['８.８.８.８', '8。8。8。8', '⑧.8.8.8'],
    ],
    '2620:fe::fe': ['[2620:fe::fe]', '2620:FE::FE', '[2620:00fe:0:0:0:0:0:fe]'],
  };
  for (const [host, ways] of Object.entries(spelled))
    for (const given of ways) assert.equal(hostOf(given), host, JSON.stringify(given));
  const none = [
    ...[
      'bank.example..',
      'bank.example...',
      'bank.example。。',
      'bank.example.。',
      'bank..example',
      '.bank.example',
      '.',
      '..',
    ],
    ...['8.8.8.8..', '134744072..', 'localhost..', 'printer.local..', 'bank\u2024example'],
    ...[
      'me@bank.example',
      'me:word@bank.example',
      'other.example@bank.example',
      'bank.example:443',
      'bank%2eexample',
    ],
  ];
  for (const given of none) assert.equal(hostOf(given), null, JSON.stringify(given));
  // The fetcher asks this of an address before it reads its host.
  for (const end of ['', '.', '..', '。', '...'])
    assert.ok(isControlSite(new URL(`https://appleid.apple.com${end}/`)), `ends with "${end}"`);
});

test('addresses.home: the other networks of a home are its own too', () => {
  const own = [{ address: '2600:1700:aaaa:9a00::5', prefix: 64 }];
  for (const near of ['2600:1700:aaaa:9a00::9', '2600:1700:aaaa:9a01::9', '2600:1700:aaaa:9aff::9'])
    assert.equal(refusedAddress(near, own), 'own_network', near);
  assert.equal(refusedAddress('2600:1700:aaaa:9b00::9', own), null);
  assert.equal(
    refusedAddress('2600:1700:aaaa:9b00::9', [{ address: '2600:1700:aaaa:9a00::5', prefix: 48 }]),
    'own_network',
  );
});

test('addresses.reasons', () => {
  assert.equal(refusedAddress('127.0.0.1'), 'private_address');
  assert.equal(refusedAddress('198.20.7.1', OWN), 'own_network');
  assert.equal(refusedAddress('198.20.7.1'), null);
  assert.equal(refusedAddress('fe80::1%en0'), 'no_address');
  assert.equal(refusedAddress('example.com'), 'no_address');
  assert.equal(refusedHost('printer.local'), 'private_name');
});
