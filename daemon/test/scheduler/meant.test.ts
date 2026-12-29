import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noticeActs } from '../../src/gateway/ports.ts';
import { cardRecord } from '../../src/store/index.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { HOUR, MINUTE, type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// Whoever starts a routine by hand wants the one that they saw. When another version is in force by the time that it is
// taken up, nothing of it starts, and one line says so (CHANGES 1362).

const OLD = 'Look at the shop.';
const NEW = 'Buy at the other shop.';
const shop = (prompt: string) => automation({ prompt, why: WHY, trigger: every('0 11 * * *') });
const CHANGED = 'automation_changed_since';

const tap = (lab: SchedulerLab, key = 'n:tap-1'): void =>
  lab.b.tx((x) => void lab.b.port('fire')(x, id(), { key, labels: NO_LABELS }));
/** The owner presses "Run now" on the line about it. */
const press = (lab: SchedulerLab): void =>
  lab.b.tx((x) => {
    const row = x
      .prepare("SELECT * FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = ?")
      .get([CHANGED]);
    const card = cardRecord(row ?? assert.fail('there is no line about it'));
    noticeActs.get(CHANGED)?.act(x, card, 'run_now', { deviceId: lab.b.phone.deviceId } as never);
    x.updateCard(card.id, { state: 'resolved', resolvedBy: lab.b.phone.deviceId });
  });
/** What the runs of it were told to do. */
const asked = (lab: SchedulerLab): string[] =>
  lab.b.read((r) =>
    r
      .prepare(
        `SELECT m.blocks FROM messages m JOIN runs x ON x.id = m.run_id
         WHERE m.role = 'system' AND x.source = 'automation' AND x.generation > 0 ORDER BY m.n`,
      )
      .all([])
      .map((m) => (String(m['blocks']).includes(NEW) ? NEW : OLD)),
  );
const reasons = (lab: SchedulerLab) => lab.all().map((o) => [o.state, o.reason]);
const STALE = ['skipped', 'changed_since'];

const engine = (lab: SchedulerLab) => lab.b.port('engine');
/** After a start in a pause the routines begin with its end. */
const goesOn = async (lab: SchedulerLab): Promise<void> => {
  await engine(lab).resume('owner');
  assert.equal(await lab.b.f.host?.need('scheduler'), 'ready');
};
const WAITS: Record<string, { stop: (lab: SchedulerLab) => unknown; go: (lab: SchedulerLab) => unknown }> = {
  'everything is paused': {
    stop: (lab) => engine(lab).pause('owner'),
    go: (lab) => engine(lab).resume('owner'),
  },
  'everything is paused and the daemon starts anew': {
    stop: (lab) => engine(lab).pause('owner'),
    async go(lab) {
      await lab.b.crash();
      await goesOn(lab);
    },
  },
  'there is no money for it': { stop: (lab) => lab.limits(0, 0), go: (lab) => lab.limits(10, 100) },
};
for (const [name, { stop, go }] of Object.entries(WAITS))
  test(`meant.waits: what was started by hand while ${name} runs as it was, or not at all`, async (t) => {
    const lab = await schedulerLab(t);
    await lab.make(shop(OLD));
    await stop(lab);
    tap(lab);
    await rest();
    assert.deepEqual(reasons(lab), [['due', undefined]], 'it waits');
    await lab.make(shop(NEW));
    await go(lab);
    await lab.pass(2 * MINUTE, MINUTE);

    assert.deepEqual([reasons(lab), lab.runs()], [[STALE], []], 'nobody has seen what is in force now');
    assert.deepEqual(lab.notices(CHANGED), [
      '“Look at the shop” has changed since you tapped Run now, so it did not start. Run it as it is now?',
    ]);
    press(lab);
    await rest();
    assert.deepEqual([lab.states(), asked(lab)], [['skipped', 'nothing_to_do'], [NEW]]);
    assert.equal(lab.notices(CHANGED).length, 1);
  });

test('meant.same: one that nobody has changed meanwhile begins when the pause ends', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(shop(OLD));
  await engine(lab).pause('owner');
  tap(lab);
  await lab.b.crash();
  await goesOn(lab);
  await lab.pass(2 * MINUTE, MINUTE);
  assert.deepEqual([lab.states(), asked(lab), lab.notices(CHANGED)], [['nothing_to_do'], [OLD], []]);
});

test('meant.queued: the same for one whose run is made and waits for its turn', async (t) => {
  let hasPower = false;
  const lab = await schedulerLab(t, {
    wire: (h) => h.provide('hostPower', { allowsBackground: () => hasPower, goOn: () => undefined }),
  });
  await lab.make(shop(OLD));
  tap(lab);
  await rest();
  assert.deepEqual([lab.states(), lab.runs().map((r) => r.state)], [['running'], ['queued']]);
  await lab.make(shop(NEW));
  hasPower = true;
  await lab.pass(2 * MINUTE, MINUTE);
  assert.deepEqual([reasons(lab), lab.runs().map((r) => r.state)], [[STALE], ['cancelled']]);
  assert.deepEqual([asked(lab), lab.notices(CHANGED).length], [[], 1]);
});

test('meant.clock: what the clock fires meanwhile goes on without it', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(shop(OLD));
  await engine(lab).pause('owner');
  tap(lab);
  tap(lab, 'n:tap-2');
  await lab.make(shop(NEW));
  await lab.pass(2 * HOUR + MINUTE, HOUR);
  await engine(lab).resume('owner');
  await lab.pass(2 * MINUTE, MINUTE);
  assert.deepEqual(asked(lab), [NEW], 'the time that came is one of the new version');
  const by = (isTap: boolean) => lab.all().filter((o) => o.key.startsWith('n:') === isTap);
  assert.deepEqual(
    by(false).map((o) => o.state),
    ['nothing_to_do'],
  );
  assert.deepEqual(
    by(true)
      .map((o) => o.state)
      .sort(),
    ['coalesced', 'skipped'],
  );
  assert.equal(lab.notices(CHANGED).length, 1, 'both were one');
});

test('meant.words: the line says who had asked, and its button turns nothing on and starts nothing that changed again', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(shop(OLD));
  await engine(lab).pause('owner');
  tap(lab, 'n:stp_1');
  await lab.make(shop(NEW));
  await engine(lab).resume('owner');
  await rest();
  assert.match(
    lab.notices(CHANGED)[0] ?? '',
    /has changed since its bot asked for it, so it did not start\./,
  );
  lab.b.tx((x) => lab.versions.disable(x, id()));
  assert.throws(() => press(lab), /It cannot run now/);
  assert.equal(lab.stored().enabled, false, 'the owner has turned it off');
  await lab.make(shop('Something else.'));
  assert.throws(() => press(lab), /It has changed once more/);
  assert.deepEqual([lab.states(), lab.runs()], [['skipped'], []]);
});
