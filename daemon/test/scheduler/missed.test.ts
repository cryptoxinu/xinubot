import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Firing, decide, moved, nextFiring, tooLate } from '../../src/scheduler/missed.ts';
import type { TimeTrigger } from '../../src/scheduler/automation.ts';
import { automation, every } from '../support/automations.ts';

const at = (iso: string): number => Temporal.Instant.from(iso).epochMilliseconds;
const HOUR = 3_600_000;
const firstOf = (t: TimeTrigger, zone: string, after: number): Firing => {
  const f = nextFiring(t, zone, after);
  assert.ok(f);
  return f;
};

test('missed.rules: ten missed firings give one run or none', () => {
  const trigger = every('0 * * * *', 'UTC');
  const first = firstOf(trigger, 'UTC', at('2027-01-10T00:30:00Z'));
  const now = at('2027-01-10T10:20:00Z');
  const once = decide(automation({ trigger, missed: 'run_once' }), first, 'UTC', now);
  assert.equal(once.run?.at, at('2027-01-10T10:00:00Z'));
  assert.equal(once.folded.length, 9);
  assert.equal(once.next?.at, at('2027-01-10T11:00:00Z'));

  const skip = decide(automation({ trigger, missed: 'skip' }), first, 'UTC', now);
  assert.equal(skip.run, undefined);
  assert.equal(skip.skipped.length, 10);

  // On time is no miss, whatever the answer to a missed one is.
  const onTime = decide(automation({ trigger, missed: 'skip' }), first, 'UTC', first.at + 900);
  assert.equal(onTime.run?.key, first.key);
});

test('missed.rules: the window, by itself and as it is given', () => {
  const cron = { kind: 'cron', expr: '0 6 * * *', tz: 'UTC' } as const;
  const trigger: TimeTrigger = cron;
  const first = firstOf(trigger, 'UTC', at('2027-01-10T00:00:00Z'));
  const a = automation({ trigger, missed: 'run_once' });
  assert.ok(decide(a, first, 'UTC', first.at + 12 * HOUR).run);
  assert.equal(decide(a, first, 'UTC', first.at + 24 * HOUR - 1).run?.at, first.at, 'up to its next time');
  const card = automation({ trigger, missed: 'run_once', brief: true });
  assert.equal(decide(card, first, 'UTC', first.at + 12 * HOUR + 1).run, undefined, 'a morning card is not');
  const narrow = automation({ trigger: { ...cron, window: 30 }, missed: 'run_once' });
  assert.ok(decide(narrow, first, 'UTC', first.at + HOUR / 2).run);
  assert.equal(decide(narrow, first, 'UTC', first.at + HOUR).run, undefined);
  assert.equal(tooLate(narrow, first.at, 'UTC', first.at + HOUR), true);
  assert.equal(tooLate(narrow, first.at, 'UTC', first.at + HOUR / 2), false);

  const once = automation({ trigger: { kind: 'once', at: first.at }, missed: 'run_once' });
  const only = firstOf({ kind: 'once', at: first.at }, 'UTC', 0);
  assert.ok(decide(once, only, 'UTC', first.at + 24 * HOUR).run);
  const late = decide(once, only, 'UTC', first.at + 25 * HOUR);
  assert.equal(late.run, undefined);
  assert.equal(late.next, null);
});

test('missed.rules: no more than a hundred rows, however long the Mac was off', () => {
  const trigger = every('*/5 * * * *', 'UTC');
  const first = firstOf(trigger, 'UTC', at('2026-01-01T00:00:00Z'));
  const now = at('2027-06-01T00:02:00Z');
  const found = decide(automation({ trigger, missed: 'run_once' }), first, 'UTC', now);
  assert.equal(found.run?.at, at('2027-06-01T00:00:00Z'));
  assert.ok(found.folded.length <= 100);
});

test('missed.rules: a long time away is gone through in one go, not once more for each firing', () => {
  const trigger = every('*/5 * * * *', 'Europe/Berlin');
  // Over the night in which an hour comes twice.
  const first = firstOf(trigger, 'UTC', at('2027-10-30T20:00:00Z'));
  const steps: Firing[] = [first];
  for (let n = 0; n < 99; n++) steps.push(firstOf(trigger, 'UTC', steps.at(-1)?.at ?? 0));
  const soon = decide(automation({ trigger, missed: 'run_once' }), first, 'UTC', steps.at(-1)?.at ?? 0);
  assert.deepEqual([...soon.folded, soon.run], steps);

  const began = performance.now();
  const late = decide(automation({ trigger, missed: 'run_once' }), first, 'UTC', first.at + 39 * 24 * HOUR);
  const took = performance.now() - began;
  assert.equal(late.run?.at, first.at + 39 * 24 * HOUR);
  // It took seconds when each step looked at its whole day again, with the store held all the while.
  assert.ok(took < 500, `${took} ms`);
});

test('tz.owner: once for each local day, however the owner travels', () => {
  const trigger = every('0 9 * * *', 'owner');
  const zones = [
    ...['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Pacific/Honolulu'],
    ...['Asia/Tokyo', 'Asia/Kolkata', 'Europe/Berlin', 'Atlantic/Azores', 'America/New_York'],
  ];
  const seen: string[] = [];
  let zone = 'Europe/London';
  let now = at('2027-01-10T00:00:00Z');
  let waits = firstOf(trigger, zone, now);
  for (let hour = 0; hour < 24 * 12; hour++, now += HOUR) {
    if (hour % 26 === 25) {
      zone = zones[Math.floor(hour / 26) % zones.length] ?? zone;
      waits = moved(trigger, waits, zone, now) ?? waits;
    }
    if (waits.at > now) continue;
    const found = decide(automation({ trigger, missed: 'run_once' }), waits, zone, now);
    assert.ok(found.run);
    seen.push(found.run.key, ...found.folded.map((f) => f.key));
    assert.ok(found.next);
    waits = found.next;
  }
  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.length >= 11, String(seen.length));
  const days = seen.map((k) => k.slice(2, 12)).sort();
  for (const [i, d] of days.entries())
    if (i > 0) assert.equal(Temporal.PlainDate.from(days[i - 1] ?? d).until(d).days, 1);

  // There and back within an hour, after it has fired.
  const fired = firstOf(trigger, 'Asia/Tokyo', at('2027-02-01T00:00:00Z') - 1);
  assert.equal(fired.key, 'l:2027-02-01T09:00');
  const next = nextFiring(trigger, 'America/Los_Angeles', fired.at, fired.key);
  assert.equal(next?.key, 'l:2027-02-02T09:00');
});
