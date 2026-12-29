import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Proc,
  type Signal,
  type System,
  isMember,
  signalMember,
  sweep,
} from '../../src/tools/shell/members.ts';

interface Mac {
  table: Map<number, { started: string; mine: boolean; halted: boolean }>;
  sent: [number, Signal][];
  system: System;
}
/** An invented Mac. No process of a real one is looked at, and no signal is sent. */
function invented(o: { job: number[]; others: number[]; onLook?: (table: Mac['table']) => void }): Mac {
  const table: Mac['table'] = new Map();
  for (const pid of o.job) table.set(pid, { started: `100.${pid}`, mine: true, halted: false });
  for (const pid of o.others) table.set(pid, { started: `100.${pid}`, mine: false, halted: false });
  const sent: Mac['sent'] = [];
  let ms = 0;
  const system: System = {
    ids() {
      o.onLook?.(table);
      return [...table.keys()];
    },
    now(pid) {
      const p = table.get(pid);
      return p === undefined ? null : seen(pid, p.started);
    },
    belongs: (pid) => table.get(pid)?.mine === true,
    signal(pid, name) {
      sent.push([pid, name]);
      const p = table.get(pid);
      if (name === 'SIGKILL') table.delete(pid);
      else if (name === 'SIGSTOP' && p !== undefined) p.halted = true;
    },
    ms: () => ms,
    pause: (n) => void (ms += n),
  };
  return { table, sent, system };
}

const seen = (pid: number, started = `100.${pid}`): Proc => ({
  ...{ pid, ppid: 1, name: 'one', started, memory: 0, cpu: 0 },
});

test('members.only_a_proven_one_is_signalled', () => {
  const { system, sent } = invented({ job: [1, 50], others: [60, 61] });
  for (const name of ['SIGTERM', 'SIGSTOP', 'SIGKILL'] as const) {
    // Somebody else's, whatever is right about it.
    assert.equal(signalMember(system, seen(60), name), false);
    // The id of a member that was given to a later process, also to one of the same job.
    assert.equal(signalMember(system, seen(50, '99.50'), name), false);
    // Gone, the first process of the Mac, and the numbers that mean a group or everybody.
    for (const pid of [70, 1, 0, -1, -50]) assert.equal(signalMember(system, seen(pid), name), false);
  }
  assert.deepEqual(sent, []);
  assert.equal(signalMember(system, seen(50), 'SIGKILL'), true);
  assert.deepEqual(sent, [[50, 'SIGKILL']]);
});

test('members.sweep_leaves_the_others', () => {
  const { system, sent, table } = invented({ job: [50, 51, 52], others: [60, 61] });
  assert.deepEqual(sweep(system, 2000), []);
  assert.deepEqual([...table.keys()], [60, 61]);
  // All are halted before the first is ended.
  assert.deepEqual(
    sent.map(([, name]) => name),
    ['SIGSTOP', 'SIGSTOP', 'SIGSTOP', 'SIGKILL', 'SIGKILL', 'SIGKILL'],
  );
});

test('members.sweep_ends_one_that_passes_itself_on', () => {
  let next = 100;
  let looks = 0;
  const { system, table } = invented({
    ...{ job: [50], others: [60] },
    // Until it is halted it is another process at each look, and one more shows itself at a look that would be empty.
    onLook(all) {
      looks += 1;
      for (const [pid, p] of [...all])
        if (p.mine && !p.halted) {
          all.delete(pid);
          all.set(++next, { started: `100.${next}`, mine: true, halted: false });
        }
      if (looks === 2) all.set(++next, { started: `100.${next}`, mine: true, halted: false });
    },
  });
  assert.deepEqual(sweep(system, 2000), []);
  assert.deepEqual([...table.keys()], [60]);
});

test('members.sweep_has_an_end', () => {
  const { system } = invented({ job: [50], others: [60] });
  const never: System = { ...system, signal: () => undefined };
  assert.deepEqual(
    sweep(never, 2000).map((p) => p.pid),
    [50],
  );
  assert.ok(never.ms() <= 2010);
});

test('members.any_doubt_is_no', () => {
  /** The answers in the order of the questions: 0 is "allowed", 1 is "denied" and also "no such process". */
  const told = (...answers: (number | Error)[]): boolean => {
    const asked: string[] = [];
    const answer = isMember((name) => {
      asked.push(name);
      const a = answers[asked.length - 1] ?? new Error('asked too often');
      if (a instanceof Error) throw a;
      return a;
    });
    assert.deepEqual(asked, ['own', 'other', 'own'].slice(0, asked.length));
    return answer;
  };
  assert.equal(told(0, 1, 0), true);
  // A program without a sandbox, one of another sandbox, and one that ends between two questions.
  for (const answers of [
    [0, 0, 0],
    [1, 1, 1],
    [0, 1, 1],
  ])
    assert.equal(told(...answers), false);
  // Each call fails in turn, and all from one of them on.
  for (const bad of [-1, 2, NaN, new Error('no answer')])
    for (const at of [0, 1, 2]) {
      assert.equal(told(...[0, 1, 0].map((a, i) => (i === at ? bad : a))), false);
      assert.equal(told(...[0, 1, 0].map((a, i) => (i >= at ? bad : a))), false);
    }
});
