import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type HostReading,
  type Measured,
  NOT_MEASURED,
  READINESS,
  type ReadinessId,
  type ReadinessRow,
  type ReadinessState,
  installsUpdates,
  leaveIt,
  readinessHealth,
  readinessStep,
  readyWords,
  setUpHost,
} from '../../src/host/readiness.ts';

/** Made up for the tests. What the real host needs is not known before L85a. */
const MADE_UP: Measured = { lidNeeds: 'display', loginDoor: 'wanted' };
const GOOD: HostReading = {
  power: { onMains: true, battery: 100 },
  sleepAfterMinutes: 0,
  lidClosed: true,
  hasDisplay: true,
  restartsAfterPowerCut: true,
  installsUpdates: false,
  clockOffMs: -30_000,
  clockWaits: null,
  loginDoorOpen: true,
};
const UNREAD: HostReading = {
  power: { onMains: null, battery: null },
  sleepAfterMinutes: null,
  lidClosed: null,
  hasDisplay: null,
  restartsAfterPowerCut: null,
  installsUpdates: null,
  clockOffMs: null,
  clockWaits: 'first',
  loginDoorOpen: null,
};
/** One reading for each setting that is wrong. */
const WRONG: Readonly<Record<Exclude<ReadinessId, 'battery'>, Partial<HostReading>>> = {
  mains: { power: { onMains: false, battery: 80 }, lidClosed: false },
  sleep: { sleepAfterMinutes: 10 },
  lid: { hasDisplay: false },
  autorestart: { restartsAfterPowerCut: false },
  os_updates: { installsUpdates: true },
  clock: { clockOffMs: 30_001 },
  login_door: { loginDoorOpen: false },
};

class Lab {
  state: ReadinessState = {};
  rows: ReadinessRow[] = [];
  #now = 0;

  /** Answers which rows raise a notice. */
  look(change: Partial<HostReading> = {}, measured = MADE_UP): ReadinessId[] {
    this.#now += 1000;
    const { state, rows, notices } = readinessStep(this.state, { ...GOOD, ...change }, measured, this.#now);
    // As after a start of the daemon: what is kept is plain JSON.
    this.state = JSON.parse(JSON.stringify(state)) as ReadinessState;
    this.rows = rows;
    return notices.map((r) => r.id);
  }
  row(id: ReadinessId): ReadinessRow {
    const row = this.rows.find((r) => r.id === id);
    assert.ok(row);
    return row;
  }
  ids(state: ReadinessRow['state']): ReadinessId[] {
    return this.rows.filter((r) => r.state === state).map((r) => r.id);
  }
}

test('readiness.decide: each setting wrong in turn is one row and one notice, and right again it clears', () => {
  for (const [id, change] of Object.entries(WRONG) as [ReadinessId, Partial<HostReading>][]) {
    const lab = new Lab();
    assert.deepEqual(lab.look(), []);
    assert.deepEqual(lab.ids('right'), READINESS);
    assert.deepEqual(lab.look(change), [id]);
    assert.deepEqual(lab.ids('wrong'), [id]);
    const { since } = lab.row(id);
    assert.deepEqual([lab.look(change), lab.look(change)], [[], []], `${id} is said once`);
    assert.equal(lab.row(id).since, since);
    assert.deepEqual(lab.look(), []);
    assert.deepEqual(lab.ids('wrong'), []);
    assert.deepEqual(lab.look(change), [id], `${id} is news again`);
  }
});

test('readiness.decide: what was not read is unknown, raises nothing and keeps "Set up" open', () => {
  const lab = new Lab();
  assert.deepEqual(lab.look(UNREAD), []);
  assert.deepEqual(lab.ids('unknown'), READINESS);
  assert.deepEqual(setUpHost(lab.rows), { next: null, unknown: [...READINESS], isDone: false });
  assert.ok(readinessHealth(lab.rows).every((r) => r.state === 'unknown'));
  assert.deepEqual(lab.look({ sleepAfterMinutes: Number.NaN, clockOffMs: Number.POSITIVE_INFINITY }), []);
  assert.deepEqual(lab.ids('unknown'), ['sleep', 'clock']);
});

test('readiness.decide: a look that reads nothing between two faults makes no second notice', () => {
  const lab = new Lab();
  assert.deepEqual(lab.look(WRONG.sleep), ['sleep']);
  assert.deepEqual([lab.look(UNREAD), lab.look(WRONG.sleep)], [[], []]);
});

test('readiness.decide: before L85a the lid and the door are unknown, whatever was read', () => {
  const lab = new Lab();
  for (const change of [{}, { lidClosed: false }, WRONG.lid, WRONG.login_door]) {
    assert.deepEqual(lab.look(change, NOT_MEASURED), []);
    assert.deepEqual(lab.ids('unknown'), ['lid', 'login_door']);
  }
  assert.match(lab.row('lid').detail, /has not been measured/);
});

test('readiness.decide: the lid is judged by what this Mac needs, and "none" is an answer for the door', () => {
  const lid = (lidNeeds: Measured['lidNeeds'], change: Partial<HostReading>): string => {
    const lab = new Lab();
    lab.look(change, { ...MADE_UP, lidNeeds });
    return lab.row('lid').state;
  };
  assert.equal(lid('nothing', { hasDisplay: false }), 'right');
  assert.equal(lid('open_lid', {}), 'wrong');
  assert.equal(lid('open_lid', { lidClosed: false }), 'right');
  assert.equal(lid('display', { lidClosed: false, hasDisplay: null }), 'right');
  assert.equal(lid('display', { hasDisplay: null }), 'unknown');
  const lab = new Lab();
  assert.deepEqual(lab.look(WRONG.login_door, { ...MADE_UP, loginDoor: 'none' }), []);
  assert.equal(lab.row('login_door').detail, 'After a restart someone has to sign in at the Mac.');
});

test('readiness.decide: a laptop on its battery sleeps with its lid closed, and that is said before it does', () => {
  const lab = new Lab();
  const onBattery = { onMains: false, battery: 80 };
  const said = /On its battery this Mac falls asleep as soon as its lid is closed/;
  // Known of every laptop, so it waits for no measurement.
  assert.deepEqual(lab.look({ power: onBattery, lidClosed: true }, NOT_MEASURED), ['mains', 'lid']);
  assert.match(lab.row('lid').detail, said);
  // Before it matters: plugged in, or with the lid open, the row says it too.
  for (const change of [{ lidClosed: true }, { power: onBattery, lidClosed: false }]) {
    lab.look(change, NOT_MEASURED);
    assert.equal(lab.row('lid').state, 'unknown');
    assert.match(lab.row('lid').detail, said);
  }
  lab.look({ power: { onMains: true, battery: 'none' } }, NOT_MEASURED);
  assert.doesNotMatch(lab.row('lid').detail, said, 'a Mac without a battery has nothing of it');
});

test('readiness.decide: a low battery is a row, and its notice is left to the steps of the battery', () => {
  const lab = new Lab();
  assert.deepEqual(lab.look({ power: { onMains: false, battery: 19 }, lidClosed: false }), ['mains']);
  assert.deepEqual(lab.ids('wrong'), ['mains', 'battery']);
  lab.look({ power: { onMains: true, battery: 5 } });
  assert.equal(lab.row('battery').state, 'right');
  lab.look({ power: { onMains: true, battery: 'none' } });
  assert.equal(lab.row('battery').state, 'right');
});

test('readiness.decide: "Set up" walks one wrong row after the other, and "leave it" is shown as chosen', () => {
  const lab = new Lab();
  const change = { ...WRONG.sleep, ...WRONG.os_updates };
  assert.deepEqual(lab.look(change), ['sleep', 'os_updates']);
  assert.equal(setUpHost(lab.rows).next, 'sleep');
  lab.state = leaveIt(lab.state, 'sleep');
  assert.deepEqual(lab.look(change), []);
  assert.equal(setUpHost(lab.rows).next, 'os_updates');
  lab.look(WRONG.sleep);
  assert.deepEqual(setUpHost(lab.rows), { next: null, unknown: [], isDone: true });
  const health = readinessHealth(lab.rows).find((r) => r.component === 'host.sleep');
  assert.equal(health?.state, 'ok');
  assert.match(health?.detail ?? '', /^You chose to leave this\./);
  // Once it was right, the choice is over.
  lab.look();
  assert.deepEqual(lab.look(WRONG.sleep), ['sleep']);
});

test('readiness.decide: only a row that is wrong can be left', () => {
  const lab = new Lab();
  lab.look({ clockOffMs: null });
  for (const id of ['clock', 'sleep'] as const) assert.equal(leaveIt(lab.state, id), lab.state);
  assert.deepEqual(leaveIt({}, 'clock'), {});
});

test('readiness.decide: the answer whether the Mac can be left alone names what is wrong first', () => {
  const lab = new Lab();
  lab.look({ ...WRONG.clock, lidClosed: null });
  const lines = readyWords(lab.rows).split('\n');
  assert.equal(lines[0], 'Not yet.');
  assert.deepEqual(
    lines.slice(1, 3).map((l) => l.split(':')[0]),
    ['Clock', 'Lid'],
  );
  lab.look({}, NOT_MEASURED);
  assert.match(readyWords(lab.rows), /^I cannot say for sure/);
  assert.match(readyWords([]), /^I cannot say for sure/);
  lab.look({}, { ...MADE_UP, loginDoor: 'none' });
  assert.match(readyWords(lab.rows), /^Yes\.\n.*someone has to sign in at the Mac\.$/);
});

test('readiness.decide: whether macOS installs updates comes from the check that Xinu Host makes already', () => {
  const states = ['ok', 'fault', 'unknown'] as const;
  assert.deepEqual(
    states.map((state) => installsUpdates([{ check: 'automatic_restarts', state }])),
    [false, true, null],
  );
  assert.equal(installsUpdates([{ check: 'filevault', state: 'ok' }]), null);
});

test('readiness.decide: a Mac on a UPS hears how full that is, and nothing of a battery it does not have', () => {
  const lab = new Lab();
  const of = (onMains: boolean, battery: number | null): string => {
    lab.look({ power: { onMains, battery, isUps: true } }, NOT_MEASURED);
    return lab.row('battery').state;
  };
  assert.equal(of(true, 100), 'right');
  assert.match(lab.row('battery').detail, /^This Mac has a UPS, which is at 100 percent\.$/);
  assert.doesNotMatch(lab.row('lid').detail, /On its battery/, 'its lid is no matter of a UPS');
  assert.equal(of(false, 19), 'wrong');
  assert.match(lab.row('mains').detail, /^This Mac runs on its UPS\./);
  assert.equal(of(false, null), 'unknown');
  assert.match(lab.row('battery').detail, /a UPS, and how full it is cannot be read/);
});
