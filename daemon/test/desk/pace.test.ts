import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_HOSTS, MOST_SENT, MOST_TRIES, type PaceLimit, WayPace } from '../../src/desk/pace.ts';
import type { PaceWord } from '../../src/web/egress/proxy.ts';
import { FakeClock } from '../support/fake-clock.ts';

const MINUTE = 60_000;
function lab(isHeld = false) {
  const clock = new FakeClock();
  const over: PaceLimit[] = [];
  const pace = new WayPace({ clock, kept: { isHeld }, onOver: (limit) => void over.push(limit) });
  const tries = (n: number, host: (i: number) => string): Set<PaceWord> =>
    new Set(Array.from({ length: n }, (_, i) => pace.tries(host(i))));
  return { clock, over, pace, tries };
}
const same = (): string => 'site.example';

test('pace.limits: connections in a minute that rolls, and it is said once', async () => {
  const x = lab();
  assert.deepEqual(x.tries(MOST_TRIES, same), new Set(['goes']));
  // Not the minute of the clock but the last sixty seconds.
  await x.clock.advance(MINUTE - 1);
  assert.equal(x.pace.tries('site.example'), 'over');
  assert.equal(x.pace.tries('site.example'), 'held');
  await x.clock.advance(60 * MINUTE);
  assert.equal(x.pace.tries('site.example'), 'held', 'time alone lets nothing go on');
  assert.deepEqual(x.over, ['tries']);
  x.pace.goOn();
  assert.deepEqual(x.tries(MOST_TRIES, same), new Set(['goes']), 'it is counted from the beginning');

  const y = lab();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(y.tries(MOST_TRIES, same), new Set(['goes']));
    await y.clock.advance(MINUTE);
  }
});

test('pace.limits: different hosts in a minute, and the same one counts once', async () => {
  const x = lab();
  const other = (i: number): string => `s${i}.example`;
  assert.deepEqual(x.tries(MOST_HOSTS, other), new Set(['goes']));
  assert.equal(x.pace.tries(other(0)), 'goes');
  assert.equal(x.pace.tries('one-more.example'), 'over');
  assert.deepEqual(x.over, ['hosts']);

  const y = lab();
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(
      y.tries(MOST_HOSTS, (n) => `s${i}-${n}.example`),
      new Set(['goes']),
    );
    await y.clock.advance(MINUTE);
  }
});

test('pace.limits: what goes out in an hour', async () => {
  const x = lab();
  assert.equal(x.pace.sent(MOST_SENT / 2), 'goes');
  await x.clock.advance(30 * MINUTE);
  assert.equal(x.pace.sent(MOST_SENT / 2), 'goes');
  await x.clock.advance(30 * MINUTE);
  assert.equal(x.pace.sent(MOST_SENT / 2), 'goes', 'the first half is an hour old');
  assert.equal(x.pace.sent(1), 'over');
  assert.equal(x.pace.sent(1), 'held');
  assert.deepEqual(x.over, ['sent']);
});

test('pace.limits: one that was closed before a restart stays closed', () => {
  const x = lab(true);
  assert.equal(x.pace.tries('site.example'), 'held');
  assert.equal(x.pace.isHeld, true);
  x.pace.goOn();
  assert.equal(x.pace.tries('site.example'), 'goes');
});
