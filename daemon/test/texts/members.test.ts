import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { isReachable, membersDigest, normal } from '../../src/connectors/apple-messages/members.ts';

test('texts.members: the same people give the same value, however they are written and in whatever order', () => {
  // `theDigestIsTheSameAsInTheDaemon` in TextStoreTests.swift has the same line.
  const digest = sha256Hex('+12125550101\nkim@home.example');
  assert.equal(membersDigest(['Kim@Home.example', '+1 (212) 555-0101', '+12125550101']), digest);
  assert.equal(membersDigest(['+12125550101', 'kim@home.example']), digest);
  assert.notEqual(membersDigest(['+12125550101']), digest);
  assert.notEqual(membersDigest(['+12125550102', 'kim@home.example']), digest);
});

test('texts.members: a number needs its country, and a short number or a name can be written to by nobody', () => {
  assert.equal(normal(' +1 212.555-0101 '), '+12125550101');
  assert.deepEqual(['+12125550101', 'kim@home.example'].map(isReachable), [true, true]);
  for (const no of ['212-555-0101', '55501', 'SHOP', '+0125', 'kim@', 'owner', ''])
    assert.equal(isReachable(no), false, no);
});
