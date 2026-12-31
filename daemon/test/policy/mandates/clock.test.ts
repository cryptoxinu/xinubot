import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { clockConfirmed, ownerActed } from '../../../src/gateway/owner-act.ts';
import { silenceModule } from '../../../src/scheduler/silence-module.ts';
import { rest } from '../../support/engine-start.ts';
import { DAY, type MandateLab, hold, mandateLab, reserve, spend } from '../../support/mandate-lab.ts';

const HOUR = DAY / 24;
const DOLLAR = 1_000_000;
const FAR = 400 * DAY;
const withSilence = (t: TestContext): Promise<MandateLab> =>
  mandateLab(t, { more: [{ module: silenceModule(), whenPaused: true }] });
const upkeep = ({ p, m }: MandateLab): void =>
  p.tx((t) => (m as unknown as { upkeep(t: unknown): void }).upkeep(t));
const notices = ({ p }: MandateLab, code: string): string[] =>
  p
    .cards('notice')
    .filter((c) => c.body['code'] === code)
    .map((c) => c.body['text'] as string);

/** The clock shows a day that is far ahead, one request writes that down, and then it is right again. */
function wrongForAMoment(lab: MandateLab, ctx: Parameters<typeof spend>[0]): void {
  lab.p.clock.set(FAR);
  spend(ctx, 1);
  lab.p.clock.set(-FAR);
}

test('clock.wrong: a talk goes on by the days of the clock, and is never locked', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const talk = await p.atWork();
  wrongForAMoment(lab, talk.ctx);
  spend(talk.ctx, 99 * DOLLAR);
  assert.equal(reserve(talk.ctx, 2 * DOLLAR).ok, false, 'the limit of the day counts');
  for (const days of [1, 2, 7]) {
    p.clock.set(days * DAY);
    const next = await p.atWork({ thread: p.thread() });
    assert.equal(reserve(next.ctx, 2 * DOLLAR).ok, true, `${days} days later`);
  }
});

test('clock.wrong: work that nobody attends waits, and one notice says why', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const id = await lab.made();
  const w = await lab.bound(id);
  const talk = await p.atWork({ thread: p.thread() });
  wrongForAMoment(lab, talk.ctx);
  assert.equal(reserve(w.ctx, 1).ok, false);
  const d = await p.judge(w.ctx, lab.replyIn('th-1'));
  assert.deepEqual([d.answer, d.rules.map((r) => r.ruleId)], ['block', ['clock']]);
  upkeep(lab);
  p.clock.set(HOUR);
  upkeep(lab);
  assert.equal(reserve(w.ctx, 1).ok, false);
  await rest();
  assert.equal(lab.view(id).state, 'in_force', 'nothing ends by a time that nobody knows');
  const [said, ...more] = notices(lab, 'clock_wrong');
  assert.match(said ?? '', /clock of this Mac was wrong/);
  assert.equal(more.length, 0);
  assert.equal(notices(lab, 'budget_reached').length, 0, 'no limit was reached');
});

test('clock.wrong: the OK to its notice on a paired device sets it right, and nothing is spent twice', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const id = await lab.made({ awayDays: 3, add: [lab.thread('th-1', { perDay: 2 })] });
  const w = await lab.bound(id);
  assert.equal((await p.act(w.ctx, lab.replyIn('th-1', 'One'))).action?.state, 'confirmed');
  const talk = await p.atWork({ thread: p.thread() });
  p.clock.set(FAR);
  spend(talk.ctx, 60 * DOLLAR);
  p.clock.set(-FAR);
  const decide = (deviceId: string): void => p.tx((x) => clockConfirmed(x, deviceId, p.clock.now()));
  const script = p.device('a script');
  p.tx((x) => x.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([script.deviceId]));
  decide(script.deviceId);
  assert.equal(reserve(w.ctx, 1).ok, false, 'a command line is no device in the hand of the owner');
  p.tx((x) => {
    ownerActed(x, p.phone.deviceId, p.clock.now());
  });
  assert.equal(reserve(w.ctx, 1).ok, false, 'whatever else the owner does is a sign of them and no more');
  assert.equal(
    p.cards('notice').filter((c) => c.state === 'open').length,
    1,
    'the notice is there to be answered',
  );
  decide(p.phone.deviceId);
  // What was spent under the wrong date is spent today.
  assert.equal(reserve(talk.ctx, 50 * DOLLAR).ok, false);
  assert.equal(reserve(talk.ctx, 30 * DOLLAR).ok, true);
  const late = p.read((r) =>
    r.prepare('SELECT count(*) AS n FROM periods WHERE opens > ?').get([p.clock.now()]),
  );
  assert.equal(late?.['n'], 0);
  // Nobody can say what this day has seen, so work without the owner begins with the next one.
  assert.equal(reserve(w.ctx, 1).ok, false);
  p.clock.set(DAY);
  const next = await lab.bound(id, { thread: p.thread() });
  assert.equal(hold(next.ctx, 1).startsWith('rsv_'), true);
  assert.equal(await lab.answer(next, lab.replyIn('th-1', 'Two')), 'allow');
  // The sign of the owner is of the time as it is now, not of the year that never was.
  p.clock.set(4 * DAY);
  assert.equal(await lab.answer(next, lab.replyIn('th-1', 'Three')), 'block');
});

test('clock.wrong: an hour or less is no wrong clock', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const id = await lab.made();
  const w = await lab.bound(id);
  p.clock.set(HOUR / 2);
  spend(w.ctx, 1);
  p.clock.set(-HOUR / 2);
  assert.equal(reserve(w.ctx, 1).ok, true);
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
  assert.equal(notices(lab, 'clock_wrong').length, 0);
});
