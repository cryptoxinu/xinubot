import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FED_MS,
  type HostPower,
  POWER_AT_FIRST,
  type PowerEffect,
  type PowerState,
  allowsBackground,
  heldWords,
  powerStep,
} from '../../src/host/power.ts';

/** The effects are done as the daemon will do them, so that the next reading finds the pause that stands. */
class Lab {
  state: PowerState = POWER_AT_FIRST;
  holds = false;
  readonly done: string[] = [];
  now = 0;

  /** Whether the level is that of a UPS. */
  isUps = false;

  read(onMains: boolean | null, battery: HostPower['battery']): PowerEffect['do'][] {
    const power: HostPower = { onMains, battery, ...(this.isUps ? { isUps: true } : {}) };
    const { state, effects } = powerStep(this.state, power, this.holds, this.now);
    // As after a start of the daemon: what is kept is plain JSON.
    this.state = JSON.parse(JSON.stringify(state)) as PowerState;
    for (const e of effects) {
      if (e.do === 'pause') this.holds = true;
      if (e.do === 'resume') this.holds = false;
      this.done.push(`${e.do} at ${String(battery)}`);
    }
    return effects.map((e) => e.do);
  }
}

/** 100, 99 and so on to 5. */
const DOWN = Array.from({ length: 96 }, (_, i) => 100 - i);

test('power.decide: from 100 to 5 percent and back, each step comes once and at its mark', () => {
  const lab = new Lab();
  for (const percent of DOWN) {
    lab.read(false, percent);
    assert.equal(allowsBackground(lab.state), percent >= 20, `background work at ${percent}`);
    assert.equal(lab.holds, percent < 10, `the pause at ${percent}`);
  }
  assert.deepEqual(lab.done, ['notice at 19', 'pause at 9', 'tell at 9']);
  for (const percent of DOWN.toReversed()) {
    lab.read(true, percent);
    assert.equal(allowsBackground(lab.state), percent > 15, `background work at ${percent}`);
  }
  assert.deepEqual(lab.done.slice(3), ['resume at 16']);
  assert.deepEqual(lab.state, POWER_AT_FIRST);
});

test('power.decide: it holds until the battery was charged, whatever became of its hold meanwhile', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(false, 9), ['pause', 'tell']);
  assert.deepEqual([lab.read(false, 8), lab.read(false, 7)], [[], []]);
  // A restore has taken every hold away, and the battery is still empty.
  lab.holds = false;
  assert.deepEqual(lab.read(false, 6), ['pause']);
  assert.deepEqual([lab.read(true, 6), lab.read(true, 15)], [[], []]);
  assert.deepEqual([lab.read(true, 16), lab.read(true, 50)], [['resume'], []]);
});

test('power.decide: a plug that comes and goes near the mark says the low battery once', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(false, 18), ['notice']);
  for (let i = 0; i < 5; i++) assert.deepEqual([lab.read(true, 17), lab.read(false, 17)], [[], []]);
  assert.deepEqual([lab.read(true, 20), lab.read(false, 19)], [[], ['notice']]);
});

test('power.decide: the pause ends also when only the pause was kept', () => {
  const lab = new Lab();
  lab.holds = true;
  assert.deepEqual(lab.read(true, 15), []);
  assert.deepEqual(lab.read(true, 16), ['resume']);
});

test('power.decide: plugged in, the pause ends after half an hour in which the level does not fall, whatever it is', () => {
  for (const level of [12, 6, null, Number.NaN]) {
    const lab = new Lab();
    lab.read(false, 8);
    assert.deepEqual(lab.read(true, level), []);
    lab.now += FED_MS - 1;
    assert.deepEqual(lab.read(true, level), [], `not before, at ${String(level)}`);
    lab.now += 1;
    assert.deepEqual(lab.read(true, level), ['resume'], `at ${String(level)}`);
    assert.equal(allowsBackground(lab.state), true);
    // It stays so while the plug is in, and the steps are the same as ever once it is out.
    assert.deepEqual([lab.read(true, level), lab.holds], [[], false]);
    assert.deepEqual(lab.read(false, 8), ['pause', 'tell']);
  }
});

test('power.decide: a level that falls although the Mac is plugged in, or a plug that is pulled, begins the half hour anew', () => {
  const lab = new Lab();
  lab.read(false, 9);
  lab.read(true, 9);
  lab.now += FED_MS - 1;
  assert.deepEqual(lab.read(true, 8), [], 'the charger is too weak');
  lab.now += FED_MS - 1;
  assert.deepEqual([lab.read(true, null), lab.read(true, 7)], [[], []], 'and it fell while it was not read');
  lab.now += FED_MS - 1;
  assert.deepEqual([lab.read(false, 7), lab.read(true, 7)], [[], []]);
  lab.now += FED_MS - 1;
  assert.deepEqual(lab.read(true, 8), []);
  lab.now += 1;
  assert.deepEqual(lab.read(true, 8), ['resume']);
});

test('power.words: what is said of the hold is what is so', () => {
  const lab = new Lab();
  lab.read(false, 9);
  const empty = /^The battery of this Mac is nearly empty\. Everything goes on once it is plugged in/;
  assert.match(heldWords(null), empty);
  assert.match(heldWords(lab.state), empty);
  lab.read(false, null);
  assert.match(
    heldWords(lab.state),
    /its level cannot be read now\. Everything goes on once this Mac is plugged in/,
  );
  lab.read(true, null);
  assert.match(
    heldWords(lab.state),
    /^This Mac is plugged in, but the level of its battery cannot be read\./,
  );
  lab.read(true, 9);
  assert.match(heldWords(lab.state), /^This Mac is plugged in, and its battery is still nearly empty\./);
});

test('power.decide: a reading that is missing or senseless begins nothing and ends nothing', () => {
  const lab = new Lab();
  lab.read(false, 9);
  const senseless: HostPower[] = [
    { onMains: null, battery: 80 },
    { onMains: true, battery: null },
    { onMains: true, battery: Number.NaN },
    { onMains: true, battery: 101 },
    { onMains: false, battery: -1 },
    { onMains: false, battery: 'none' },
    { onMains: null, battery: null },
  ];
  for (const { onMains, battery } of senseless) {
    assert.deepEqual(lab.read(onMains, battery), []);
    assert.equal(lab.state.phase, 'empty');
  }
  assert.equal(lab.holds, true);
});

test('power.decide: a Mac without a battery is never low', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(true, 'none'), []);
  assert.equal(allowsBackground(lab.state), true);
});

test('power.decide: a UPS has the same steps as a battery, and words of its own', () => {
  const lab = new Lab();
  lab.isUps = true;
  for (const percent of DOWN) lab.read(false, percent);
  assert.deepEqual(lab.done, ['notice at 19', 'pause at 9', 'tell at 9']);
  assert.match(heldWords(lab.state), /^The UPS of this Mac is nearly empty\./);
  lab.read(false, null);
  assert.match(heldWords(lab.state), /^The UPS of this Mac was nearly empty, and its level cannot be read/);
  lab.read(true, 6);
  assert.match(heldWords(lab.state), /^The power is back, and the UPS/);
  assert.deepEqual(lab.read(true, 16), ['resume']);
  assert.equal(lab.state.isUps, undefined);

  const power: HostPower = { onMains: false, battery: 15, isUps: true };
  const [notice] = powerStep(POWER_AT_FIRST, power, false, 0).effects;
  assert.ok(notice?.do === 'notice');
  assert.match(notice.text, /^This Mac runs on its UPS, which is at 15 percent\./);
  assert.doesNotMatch(notice.text, /battery/);
});
