import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Meter, isMonth, readLimit } from '../../src/meter.ts';
import { ALL, EACH, Strangers, neighbourhood } from '../../src/strangers.ts';
import { deriveKey } from '../support/blake3.ts';

const GB = 1_000_000_000;

test('the month is counted, starts again by itself and never goes back', () => {
  let now = Date.UTC(2026, 11, 31, 23, 59);
  const meter = new Meter({ limit: 2 * GB, now: () => now });
  meter.add(GB);
  assert.deepEqual(meter.used, { month: '2026-12', bytes: GB });
  meter.resume({ month: '2026-12', bytes: 5 });
  assert.equal(meter.used.bytes, GB, 'a smaller figure changes nothing');
  assert.equal(meter.isUsedUp, false);
  meter.resume({ month: '2026-12', bytes: 2 * GB });
  assert.equal(meter.isUsedUp, true, 'what the host remembers counts after a restart');
  now += 120_000;
  assert.equal(meter.isUsedUp, false);
  meter.resume({ month: '2026-12', bytes: 2 * GB });
  assert.deepEqual(meter.used, { month: '2027-01', bytes: 0 }, 'the figure of last month is of last month');
});

test('the limit is a number above nothing, and there always is one', () => {
  assert.equal(readLimit(undefined), 40 * GB);
  assert.equal(readLimit(''), 40 * GB);
  assert.equal(readLimit('2.5'), 2.5 * GB);
  for (const wrong of ['0', '-1', 'none', 'Infinity', 'NaN', '99999'])
    assert.throws(() => readLimit(wrong), /MONTH_GB/, wrong);
  assert.equal(isMonth('2026-12'), true);
  for (const wrong of ['2026-13', '2026-1', '', 7]) assert.equal(isMonth(wrong), false);
});

test('one address has its burst and its pace, and takes nothing from the others', () => {
  let now = 0;
  const strangers = new Strangers({ now: () => now });
  const asked = (who: string, times: number): number =>
    Array.from({ length: times }, () => strangers.mayAsk(who)).filter(Boolean).length;
  assert.equal(asked('192.0.2.1', 500), EACH.burst);
  assert.equal(asked('192.0.2.2', 1), 1);
  now += 10_000;
  assert.equal(asked('192.0.2.1', 500), 10 * EACH.perSecond);
});

test('a crowd of addresses gets the common pace and no more, and is forgotten', () => {
  let now = 0;
  const strangers = new Strangers({ now: () => now });
  const crowd = (from: number): number =>
    Array.from({ length: 5000 }, (_, i) => strangers.mayAsk(`198.51.${from}.${i}`)).filter(Boolean).length;
  assert.equal(crowd(1), ALL.burst);
  now += 1000;
  assert.equal(crowd(2), ALL.perSecond);
  now += 60_000;
  assert.equal(strangers.mayAsk('203.0.113.9'), true);
});

test('a crowd does not keep out whoever proved a listed key from there in the last day', () => {
  let now = 0;
  const strangers = new Strangers({ now: () => now });
  strangers.know('2001:db8:1:2::9');
  for (let i = 0; i < 5000; i++) strangers.mayAsk(`198.51.100.${i}`);
  assert.equal(strangers.mayAsk('203.0.113.9'), false, 'for the others there is nothing left');
  const asked = Array.from({ length: 100 }, () => strangers.mayAsk('2001:db8:1:2::7')).filter(Boolean);
  assert.equal(asked.length, EACH.burst, 'and it keeps to its own pace');
  now += 86_400_000;
  assert.equal(strangers.isKnown('2001:db8:1:2::9'), false);
});

test('the addresses of one home of the newer kind count as one', () => {
  assert.equal(neighbourhood('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2');
  assert.equal(neighbourhood('2001:db8:1:2::9'), '2001:db8:1:2');
  assert.equal(neighbourhood('2001:db8::1'), '2001:db8:0:0');
  assert.equal(neighbourhood('::1'), '0:0:0:0');
  assert.equal(neighbourhood('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
  assert.equal(neighbourhood('192.0.2.1'), '192.0.2.1');
});

// From the test vectors that the makers of BLAKE3 publish: one byte, and more than one block.
test('the test client works out BLAKE3 rightly', () => {
  const context = 'BLAKE3 2019-12-27 16:29:52 test vectors context';
  const input = (n: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => i % 251));
  assert.equal(
    deriveKey(context, input(0)).toString('hex'),
    '2cc39783c223154fea8dfb7c1b1660f2ac2dcbd1c1de8277b0b0dd39b7e50d7d',
  );
  assert.notEqual(
    deriveKey(context, input(100)).toString('hex'),
    deriveKey(context, input(101)).toString('hex'),
  );
});
