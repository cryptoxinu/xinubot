import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_ASKED, STAY_AWAKE, awakeRow, awakeStep, isHeldAwake } from '../../src/host/awake.ts';
import { HOST_MS } from '../../src/helper/host-ports.ts';

const HELD = { active: true };
const REFUSED = { active: false };

test('awake.decide: the hold outlasts one round that was missed, and not three', () => {
  assert.deepEqual(STAY_AWAKE, { on: true, reason: 'service', ttlSeconds: 900 });
  let s = awakeStep(NOT_ASKED, 0, HELD);
  s = awakeStep(s, HOST_MS, null);
  assert.equal(awakeRow(s, HOST_MS).state, 'ok');
  assert.equal(isHeldAwake(s, 2 * HOST_MS), true);
  assert.equal(isHeldAwake(awakeStep(s, 2 * HOST_MS, HELD), 4 * HOST_MS), true);
  s = awakeStep(s, 2 * HOST_MS, null);
  assert.equal(isHeldAwake(s, 3 * HOST_MS), false);
  assert.equal(awakeRow(s, 3 * HOST_MS).state, 'degraded');
});

test('awake.decide: a refusal is a row at once, and it goes when the hold is back', () => {
  const refused = awakeStep(awakeStep(NOT_ASKED, 0, HELD), 1000, REFUSED);
  const row = awakeRow(refused, 1000);
  assert.deepEqual([row.component, row.state], ['host.awake', 'degraded']);
  assert.match(row.detail ?? '', /^This Mac may fall asleep\./);
  assert.equal(awakeRow(awakeStep(refused, 2000, HELD), 2000).state, 'ok');
});

test('awake.decide: before the first question nothing is claimed, and each row names what it cannot stop', () => {
  assert.equal(awakeRow(NOT_ASKED, 0).state, 'unknown');
  assert.equal(awakeRow(awakeStep(NOT_ASKED, 0, null), 0).state, 'degraded');
  for (const answer of [HELD, REFUSED]) {
    const { detail = '' } = awakeRow(awakeStep(NOT_ASKED, 0, answer), 0);
    assert.match(detail, /closed lid.*Sleep.*empty battery/);
  }
});
