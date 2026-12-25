import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WHY, automation, every } from '../support/automations.ts';
import { registerTrigger } from '../../src/scheduler/registries.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, id, schedulerLab, tells } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const report = (text: string) => ({ result: 'report', text });

test('occurrence.once: a script runs at its time, once, and its report is one card', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Three are left.');
  const made = await lab.make(automation());
  assert.equal(made.free, true, 'code alone that tells only the owner');
  assert.deepEqual(lab.all(), [], 'nothing is due');
  await lab.pass(DAY - MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  await lab.pass(MINUTE);
  assert.deepEqual(lab.states(), ['done']);
  assert.deepEqual(lab.told('text'), ['Three are left.']);
  assert.equal(lab.runs().length, 0, 'no model');
  await lab.pass(HOUR, MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
});

test('occurrence.idle: while nothing is planned no timer waits, and with a plan there is one', async (t) => {
  const lab = await schedulerLab(t);
  const before = lab.b.clock.waiting;

  await lab.make(automation());
  assert.equal(lab.b.clock.waiting, before + 1);
  await lab.pass(3 * HOUR, HOUR);
  assert.equal(lab.scripts.seen.length, 0);
  lab.b.tx((x) => lab.versions.disable(x, id()));
  await rest();
  assert.equal(lab.b.clock.waiting, before);
});

test('gate.false_costs_nothing', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: false, state: { seen: 1 } });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ prompt: 'Say what is new.', gate, trigger: every('0 * * * *') }));
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['gated_out', 'gated_out', 'gated_out']);
  assert.deepEqual(lab.runs(), []);
  assert.equal(lab.b.read((r) => r.prepare('SELECT count(*) AS n FROM usage').get([]))?.['n'], 0);
  assert.deepEqual(lab.scripts.seen.at(-1)?.input.state, { seen: 1 }, 'what it saved comes back');
  assert.deepEqual([lab.notices(), lab.told('text')], [[], []]);
});

test('gate.wakes: one run for the firing, with what the gate found as outside text', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'It is back.', state: 'new' });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ prompt: 'Say what is new.', gate, trigger: every('0 * * * *') }));
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['done']);
  const [run] = lab.runs();
  assert.deepEqual([run?.state, run?.occurrence], ['succeeded', lab.all()[0]?.id]);
  const said = lab.b.read((r) =>
    r.prepare('SELECT origin, blocks FROM messages WHERE run_id = ? ORDER BY id').all([run?.id ?? '']),
  );
  assert.deepEqual(
    said.map((m) => m['origin']),
    ['system', 'untrusted'],
  );
  assert.match(String(said[1]?.['blocks']), /It is back\./);
  lab.scripts.answer = () => ({ wake: false });
  await lab.pass(HOUR);
  assert.equal(lab.scripts.seen.at(-1)?.input.state, 'new', 'saved once the run had ended well');
});

test('prompt.daily: a prompt alone runs once a day, by hand or by the clock', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ prompt: 'Write about the day.', why: WHY, trigger: every('0 10 * * *') }));
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['nothing_to_do']);
  lab.b.tx((x) =>
    lab.b.port('fire')(x, id(), {
      key: 'n:1',
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    }),
  );
  lab.b.tx((x) =>
    x.append({
      type: 'automation.changed',
      payload: { bot: 'primary', slug: 'shop', version: 1, enabled: true, holds: [] },
    }),
  );
  await rest();
  assert.deepEqual(lab.states(), ['nothing_to_do', 'skipped']);
  assert.equal(lab.all()[1]?.reason, 'once_a_day');
  await lab.pass(DAY, HOUR);
  assert.deepEqual(lab.states(), ['nothing_to_do', 'skipped', 'nothing_to_do']);
});

test('fold.during_run', async (t) => {
  const lab = await schedulerLab(t);
  const held = Promise.withResolvers<{ result: string }>();
  lab.scripts.answer = () => (lab.scripts.seen.length === 1 ? held.promise : { result: 'nothing' });
  await lab.make(automation({ trigger: every('0 * * * *') }));
  await lab.pass(HOUR);
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['due', 'due', 'coalesced', 'coalesced']);
  const [, next, ...folded] = lab.all();
  assert.deepEqual(
    folded.map((o) => o.foldedInto),
    [next?.id, next?.id],
  );
  held.resolve({ result: 'nothing' });
  await rest();
  assert.deepEqual(lab.states(), ['nothing_to_do', 'nothing_to_do', 'coalesced', 'coalesced']);
  assert.equal((lab.scripts.seen[1]?.input as { missed?: number }).missed, 2);
});

test('holds.pairs: nothing starts while any one stands', async (t) => {
  const lab = await schedulerLab(t);
  const causes = ['owner', 'budget', 'restore', 'unread', 'failures', 'account:acc_1'];
  await lab.make(automation({ trigger: every('*/5 * * * *') }));
  const holds = () => lab.b.port('holds');
  for (const a of causes)
    for (const b of causes) {
      if (a === b) continue;
      const before = lab.scripts.seen.length;
      lab.b.tx((x) => [a, b].forEach((c) => holds().add(x, id(), c)));
      await lab.pass(5 * MINUTE);
      lab.b.tx((x) => holds().end(x, id(), a));
      await lab.pass(5 * MINUTE);
      assert.equal(lab.scripts.seen.length, before, `${a}, then ${b}`);
      lab.b.tx((x) => holds().end(x, id(), b));
      await lab.pass(5 * MINUTE);
      assert.ok(lab.scripts.seen.length > before, `after ${a} and ${b} it goes on`);
    }
});

test('holds.account: a connection that does not work keeps back what names it, and nothing else', async (t) => {
  const lab = await schedulerLab(t, {
    wire: () =>
      registerTrigger('message', {
        ...{ check: () => undefined, arm: () => undefined, disarm: () => undefined },
        ...{ describe: () => 'when a message comes', firedBy: 'message' },
      }),
  });
  const [one, other] = ['acc_01JZZZZZZZZZZZZZZZZZZZZZZ1', 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ2'];
  lab.b.tx((x) => {
    for (const account of [one, other])
      x.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'mail', 'Mail', 'ok', 0, 1, 1, 1, '{}', 0)`,
      ).run([account]);
  });
  const by = (account: string) =>
    automation({ slug: 'by-mail', trigger: { kind: 'message', account, filter: [] } });
  await lab.make(by(one));
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const says = lab.b.port('accountHolds');
  const comes = (key: string) =>
    lab.b.tx((x) => lab.b.port('fire')(x, id('by-mail'), { key, labels: NO_LABELS }));

  lab.b.tx((x) => says.hold(x, one));
  comes('first');
  await lab.pass(HOUR);
  assert.deepEqual([lab.states('by-mail'), lab.states()], [['due'], ['nothing_to_do']]);
  lab.b.tx((x) => says.release(x, other));
  await rest();
  assert.deepEqual(lab.states('by-mail'), ['due'], 'another one works again');
  lab.b.tx((x) => says.release(x, one));
  await rest();
  assert.deepEqual(lab.states('by-mail'), ['nothing_to_do'], 'what came meanwhile is done');

  // A version that names another one waits for the first no more, which may never come back.
  lab.b.tx((x) => says.hold(x, one));
  assert.equal(lab.stored('by-mail').holds.length, 1);
  await lab.make(by(other));
  assert.deepEqual(lab.stored('by-mail').holds, []);
});

test('digest.change_stops: a change on the disk stops it with one notice, and the old file lets it go on', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const path = 'bots/primary/automations/shop/automation.json';
  const old = lab.b.onDisk(path) ?? '';
  lab.b.write(path, old.replace('nothing', 'something'));
  await lab.pass(2 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['skipped', 'skipped']);
  assert.equal(lab.scripts.seen.length, 0);
  assert.equal(lab.notices('automation_changed').length, 1);
  lab.b.write(path, old);
  await lab.pass(HOUR);
  assert.equal(lab.scripts.seen.length, 1);
});

test('counters.apart: the third failure tells, the tenth holds, and a success begins anew', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.make(automation({ trigger: every('*/5 * * * *') }));
  await lab.pass(15 * MINUTE, 5 * MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed').length], [3, 1]);
  lab.scripts.answer = () => ({ result: 'nothing' });
  await lab.pass(5 * MINUTE);
  assert.equal(lab.stored().failures, 0);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.pass(50 * MINUTE, 5 * MINUTE);
  assert.deepEqual(
    lab.stored().holds.map((h) => h.cause),
    ['failures'],
  );
  const { length } = lab.scripts.seen;
  await lab.pass(HOUR, 5 * MINUTE);
  assert.equal(lab.scripts.seen.length, length);
  assert.deepEqual([lab.stored().unread, lab.stored().budgetHits], [0, 0]);
});

test('unread.three: three reports that nobody opened, and opening one lets it go on', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Again.');
  await lab.make(automation({ trigger: every('0 * * * *') }));
  await lab.pass(5 * HOUR, HOUR);
  assert.equal(lab.told('text').length, 3);
  assert.deepEqual(
    lab.stored().holds.map((h) => h.cause),
    ['unread'],
  );
  const { threadId } = lab.stored();
  lab.b.tx((x) =>
    x.putState({ key: `read:${threadId ?? ''}`, value: { seq: 1_000 }, deviceId: lab.b.phone.deviceId }),
  );
  await rest();
  assert.deepEqual(lab.stored().holds, []);
  assert.equal(lab.told('text').length, 4, 'what was missed meanwhile runs once');
  assert.equal(lab.stored().unread, 1);
});

test('jobs.busy_host', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  lab.b.host.loadPerCore = 3;
  await lab.pass(HOUR + 9 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 1, 'after ten minutes it starts anyway');
  await lab.pass(50 * MINUTE, 10 * MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
  lab.b.host.loadPerCore = 0;
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 2);
});

test('jobs.busy_host: while the Mac is short of memory it waits, too', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  lab.b.host.memoryPressure = 'warning';
  await lab.pass(HOUR + 5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  lab.b.host.memoryPressure = 'normal';
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
});

test('jobs.busy_host: five that were missed in an hour are made up for once each, one at a time', async (t) => {
  const lab = await schedulerLab(t);
  for (const n of [0, 1, 2, 3, 4])
    await lab.make(automation({ slug: `job-${n}`, trigger: every(`${n * 5} * * * *`) }));
  const ends: (() => void)[] = [];
  lab.scripts.answer = () =>
    new Promise((resolve) => {
      ends.push(() => resolve({ result: 'nothing' }));
    });
  await lab.b.crash(() => {
    lab.b.clock.set(HOUR + MINUTE);
  });
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 0, 'the daemon has only just started');
  await lab.pass(MINUTE);
  for (const n of [1, 2, 3, 4, 5]) {
    assert.equal(lab.scripts.seen.length, n, 'the next one waits for the end of this one');
    ends[n - 1]?.();
    await rest();
  }
  assert.deepEqual([lab.scripts.seen.length, lab.scripts.most], [5, 1]);
  for (const n of [0, 1, 2, 3, 4]) assert.deepEqual(lab.states(`job-${n}`), ['nothing_to_do']);
});
