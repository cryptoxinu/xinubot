import assert from 'node:assert/strict';
import { test } from 'node:test';
import { periodAt } from '../../../src/engine/periods.ts';
import { registerTermLimit } from '../../../src/policy/registries.ts';
import { DAY, type MandateLab, hold, mandateLab, reserve, spend, usage } from '../../support/mandate-lab.ts';

const HOUR = 60 * 60_000;
const DOLLAR = 1_000_000;
/** Midnight of a day in a zone. */
const midnight = (day: string, zone: string): number =>
  Temporal.PlainDate.from(day).toZonedDateTime(zone).epochMilliseconds;
const zoneIs = (lab: MandateLab, zone: string): void =>
  lab.p.tx(
    (t) =>
      void t
        .prepare("UPDATE devices SET kind = 'phone', time_zone = ? WHERE id = ?")
        .run([zone, lab.p.phone.deviceId]),
  );
const goTo = (lab: MandateLab, at: number): void => lab.p.clock.set(at - lab.p.clock.now());
const VIENNA = 'Europe/Vienna';

test('mandate.periods', async (t) => {
  await t.test('a request counts in the day in which it began, once', async (t) => {
    const lab = await mandateLab(t);
    zoneIs(lab, VIENNA);
    const noon = midnight('2027-03-10', VIENNA);
    goTo(lab, noon - 1000);
    const w = await lab.bound(
      await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: 3 * DOLLAR } }),
    );
    const id = w.run.mandate ?? '';
    const late = hold(w.ctx, 600_000);
    goTo(lab, noon + 1000);
    assert.equal(lab.view(id).left.dayMicro, DOLLAR, 'a new day');
    w.ctx.budget.settle(late, usage(500_000));
    assert.deepEqual([lab.view(id).left.dayMicro, lab.view(id).left.monthMicro], [DOLLAR, 2.5 * DOLLAR]);
    const row = lab.p.read((r) => r.prepare('SELECT period_day, period_month FROM usage').get([]));
    assert.deepEqual({ ...row }, { period_day: '2027-03-09', period_month: '2027-03' });
  });

  for (const [what, day, hours] of [
    ['spring', '2027-03-28', 23],
    ['autumn', '2027-10-31', 25],
  ] as const)
    await t.test(`the change of the clocks in ${what}: one day of ${hours} hours`, async (t) => {
      const lab = await mandateLab(t);
      zoneIs(lab, VIENNA);
      const from = midnight(day, VIENNA);
      goTo(lab, from + 1000);
      const w = await lab.bound(
        await lab.made({
          balance: { modelDayMicro: DOLLAR, modelMonthMicro: 9 * DOLLAR },
          add: [lab.thread('th-1', { perDay: 1 })],
        }),
      );
      const open = lab.p.read((r) => periodAt(r, 'day', lab.p.clock.now()));
      assert.deepEqual([open.name, open.to - open.from], [day, hours * HOUR]);
      spend(w.ctx, DOLLAR);
      assert.equal((await lab.p.act(w.ctx, lab.replyIn('th-1'))).action?.state, 'confirmed');
      goTo(lab, from + (hours - 1) * HOUR);
      assert.deepEqual([reserve(w.ctx, 1).ok, await lab.answer(w, lab.replyIn('th-1', 'B'))], [false, 'ask']);
      goTo(lab, from + hours * HOUR + 1);
      assert.deepEqual(
        [reserve(w.ctx, 1).ok, await lab.answer(w, lab.replyIn('th-1', 'B'))],
        [true, 'allow'],
      );
    });

  await t.test('a change of the zone gives no day twice', async (t) => {
    const lab = await mandateLab(t);
    zoneIs(lab, 'Asia/Tokyo');
    goTo(lab, midnight('2027-05-20', 'Asia/Tokyo') + HOUR);
    const w = await lab.bound(
      await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: 9 * DOLLAR } }),
    );
    spend(w.ctx, DOLLAR);
    // Westwards, where it is still the day before; and back.
    for (const zone of ['America/Los_Angeles', 'Asia/Tokyo', VIENNA]) {
      zoneIs(lab, zone);
      assert.equal(reserve(w.ctx, 1).ok, false, zone);
      lab.p.clock.set(HOUR);
    }
    lab.p.clock.set(48 * HOUR);
    assert.equal(reserve(w.ctx, 1).ok, true);
    const days = lab.p.read((r) =>
      r.prepare("SELECT name, opens, closes FROM periods WHERE kind = 'day' ORDER BY opens").all([]),
    );
    assert.equal(new Set(days.map((d) => d['name'])).size, days.length, 'no name twice');
    for (const [i, d] of days.entries())
      assert.ok(i === 0 || Number(d['opens']) >= Number(days[i - 1]?.['closes']), 'and none over another');
  });

  await t.test(
    'a clock that goes a day back opens nothing again, and a mandate that is over stays over',
    async (t) => {
      const lab = await mandateLab(t);
      const { p } = lab;
      const id = await lab.made({
        balance: { modelDayMicro: DOLLAR, modelMonthMicro: 9 * DOLLAR },
        add: [lab.thread('th-1', { perDay: 1 })],
        notAfter: p.clock.now() + 3 * DAY,
      });
      const w = await lab.bound(id);
      spend(w.ctx, DOLLAR);
      await p.act(w.ctx, lab.replyIn('th-1'));
      for (const by of [-DAY, -DAY, DAY]) {
        p.clock.set(by);
        // Nobody knows which of the two times is right, so what goes on alone waits.
        assert.deepEqual(
          [reserve(w.ctx, 1).ok, await lab.answer(w, lab.replyIn('th-1', 'B'))],
          [false, 'block'],
        );
      }
      p.clock.set(DAY);
      assert.deepEqual([reserve(w.ctx, 1).ok, await lab.answer(w, lab.replyIn('th-1', 'B'))], [false, 'ask']);
      p.clock.set(DAY);
      assert.equal(reserve(w.ctx, 1).ok, true, 'a new day is one');
      p.clock.set(3 * DAY);
      assert.deepEqual([reserve(w.ctx, 1).ok, lab.m.inForce(id)], [false, false]);
      p.tx((t) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(t));
      p.clock.set(-5 * DAY);
      assert.deepEqual([lab.m.inForce(id), lab.view(id).state], [false, 'suspended']);
    },
  );
});

test('mandate.left: what is left stands under the tightest limit, and names it', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ balance: { modelDayMicro: 5 * DOLLAR, modelMonthMicro: 20 * DOLLAR } });
  const w = await lab.bound(id);
  const left = () => {
    const { dayMicro, monthMicro, heldMicro, decides } = lab.m.left(id);
    return [dayMicro / DOLLAR, monthMicro / DOLLAR, heldMicro / DOLLAR, decides];
  };
  assert.deepEqual(left(), [5, 20, 0, 'mandate_day']);
  spend(w.ctx, DOLLAR);
  const held = hold(w.ctx, 2 * DOLLAR);
  assert.deepEqual(left(), [2, 17, 2, 'mandate_day']);
  lab.limit('bot_day:primary', 4);
  assert.deepEqual(left(), [1, 17, 2, 'bot_day']);
  lab.limit('month', 3.5);
  assert.deepEqual(left(), [0, 0, 2, 'unattended_month'], 'the share of work without the owner');
  lab.limit('month', 1000);
  w.ctx.budget.settle(held, null);
  assert.deepEqual(left(), [3, 19, 0, 'bot_day']);
  const no = reserve(w.ctx, 3 * DOLLAR + 1);
  assert.deepEqual([no.ok, !no.ok && no.limit], [false, 'bot_day']);
  p.tx((t) => t.prepare("DELETE FROM policy_items WHERE kind = 'limit' AND key = 'month'").run([]));
  assert.deepEqual(
    left().slice(0, 2),
    [0, 0],
    'without the limits of the system nothing that costs goes out',
  );
});

test('mandate.left: at the limit the work ends, with one card that offers more', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: 9 * DOLLAR } });
  const w = await lab.bound(id);
  spend(w.ctx, 800_000);
  const notices = (code: string): number => p.cards('notice').filter((c) => c.body['code'] === code).length;
  assert.equal(p.events('mandate.changed').length, 1);
  spend(w.ctx, 100_000);
  const warned = p.cards('notice').length;
  reserve(w.ctx, 200_000);
  reserve(w.ctx, 200_000);
  assert.deepEqual([notices('budget_reached'), warned <= 1], [1, true]);
  const [more, ...others] = (await lab.all()).waiting;
  assert.equal(others.length, 0);
  assert.deepEqual(
    [more?.why, more?.sheet.balance.modelDayMicro, more?.terms.every((x) => x.digest !== undefined)],
    ['more', 2 * DOLLAR, true],
  );
  await assert.rejects(
    p.signedRoute('POST /limits/raise', {
      ...{ kind: 'limit', limit: `mandate_day:${id}`, ceilingMicro: 90 * DOLLAR },
    }),
    'it is raised by a sheet alone',
  );
  await lab.confirm(lab.sign(more ?? assert.fail()));
  assert.equal(reserve(w.ctx, 200_000).ok, true);
});

test('mandate.left: a count never says more than the limit around it', async (t) => {
  const lab = await mandateLab(t, {
    wire: () => registerTermLimit('fixture_send', 'send', () => ({ perDay: 30, limit: 'sends_per_day' })),
  });
  const offer = await lab.stage({ add: [lab.thread('th-1', { perDay: 40 })] });
  assert.deepEqual(
    offer.bounds.map(({ value, limit }) => [value, limit]),
    [[30, 'sends_per_day']],
  );
  await lab.confirm(lab.sign(offer));
  assert.equal(lab.view(offer.sheet.mandateId).terms[0]?.leftToday, 30);
});
