import assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import { test } from 'node:test';
import { hasNoNetwork } from '../../src/scheduler/network.ts';

const face = (address: string, internal = false): NetworkInterfaceInfo => ({
  ...{ address, internal, family: 'IPv4', netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null },
});

test('scheduler.network: only an address of a network outside counts, and not one of a tunnel or of a machine in here', () => {
  const inside = {
    lo0: [face('127.0.0.1', true)],
    en0: [face('fe80::1')],
    utun4: [face('192.0.2.4')],
    bridge100: [face('192.0.2.5')],
  };
  assert.equal(hasNoNetwork({}), true);
  assert.equal(hasNoNetwork(inside), true);
  assert.equal(hasNoNetwork({ ...inside, en1: [face('192.0.2.7')] }), false);
  assert.equal(hasNoNetwork({ ...inside, bridge0: [face('192.0.2.7')] }), false);
});
