import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type HostPower,
  POWER_AT_FIRST,
  type PowerEffect,
  type PowerState,
  allowsBackground,
  powerStep,
} from '../../src/host/power.ts';

/** The effects are done as the daemon will do them, so that the next reading finds the pause that stands. */
class Lab {
  state: PowerState = POWER_AT_FIRST;
  pausedBy: string | null = null;
  readonly done: string[] = [];

  read(onMains: boolean | null, battery: HostPower['battery']): PowerEffect['do'][] {
    const { state, effects } = powerStep(this.state, { onMains, battery }, this.pausedBy);
    // As after a start of the daemon: what is kept is plain JSON.
    this.state = JSON.parse(JSON.stringify(state)) as PowerState;
    for (const e of effects) {
      if (e.do === 'pause') this.pausedBy = e.by;
      if (e.do === 'resume') this.pausedBy = null;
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
    assert.equal(lab.pausedBy, percent < 10 ? 'power' : null, `the pause at ${percent}`);
  }
  assert.deepEqual(lab.done, ['notice at 19', 'pause at 9', 'tell at 9']);
  for (const percent of DOWN.toReversed()) {
    lab.read(true, percent);
    assert.equal(allowsBackground(lab.state), percent > 15, `background work at ${percent}`);
  }
  assert.deepEqual(lab.done.slice(3), ['resume at 16']);
  assert.deepEqual(lab.state, POWER_AT_FIRST);
});

test('power.decide: a pause of somebody else is neither taken over nor ended', () => {
  const lab = new Lab();
  lab.pausedBy = 'phone';
  assert.deepEqual(lab.read(false, 8), ['tell']);
  assert.equal(lab.pausedBy, 'phone');
  assert.deepEqual(lab.read(true, 80), []);
  assert.equal(lab.pausedBy, 'phone');
});

test('power.decide: once the pause of an update ends on an empty battery, this one takes its place', () => {
  const lab = new Lab();
  lab.pausedBy = 'update';
  assert.deepEqual(lab.read(false, 9), ['tell']);
  lab.pausedBy = null;
  assert.deepEqual(lab.read(false, 8), ['pause']);
  assert.deepEqual(lab.read(true, 16), ['resume']);
});

test('power.decide: whoever lets it go on by hand is not paused again until the battery was charged', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(false, 9), ['pause', 'tell']);
  lab.pausedBy = null;
  assert.deepEqual([lab.read(false, 8), lab.read(false, 7)], [[], []]);
  assert.deepEqual(lab.read(true, 50), []);
  assert.deepEqual(lab.read(false, 9), ['pause', 'tell']);
});

test('power.decide: a plug that comes and goes near the mark says the low battery once', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(false, 18), ['notice']);
  for (let i = 0; i < 5; i++) assert.deepEqual([lab.read(true, 17), lab.read(false, 17)], [[], []]);
  assert.deepEqual([lab.read(true, 20), lab.read(false, 19)], [[], ['notice']]);
});

test('power.decide: the pause ends also when only the pause was kept', () => {
  const lab = new Lab();
  lab.pausedBy = 'power';
  assert.deepEqual(lab.read(true, 15), []);
  assert.deepEqual(lab.read(true, 16), ['resume']);
});

test('power.decide: a reading that is missing or senseless changes nothing', () => {
  const lab = new Lab();
  lab.read(false, 9);
  const { state } = lab;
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
    assert.deepEqual(lab.state, state);
  }
  assert.equal(lab.pausedBy, 'power');
});

test('power.decide: a Mac without a battery is never low', () => {
  const lab = new Lab();
  assert.deepEqual(lab.read(true, 'none'), []);
  assert.equal(allowsBackground(lab.state), true);
});
