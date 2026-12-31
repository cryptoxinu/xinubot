import { finderModules, findMonth } from './finders.ts';
import { diskFull } from './disk.ts';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { HeldAnswer, ReminderAnswer, ReminderCard, UpcomingAnswer } from '../../proto/gen/ts/index.ts';
import { automation, every } from '../../daemon/test/support/automations.ts';
import { FakeClock } from '../../daemon/test/support/fake-clock.ts';
import { usage } from '../../daemon/test/support/mandate-lab.ts';
import { HOUR, MINUTE } from '../../daemon/test/support/scheduler-lab.ts';
import { ACCOUNTS, Feed, byMail, triggersLab, watches } from '../../daemon/test/support/triggers-lab.ts';
import {
  type Ring,
  at,
  checkDays,
  checkRings,
  days,
  offline,
  outages,
  reminders,
  still,
} from './calendar.ts';

const size = (path: string) =>
  readdirSync(path, { recursive: true, withFileTypes: true }).reduce(
    (sum, f) => sum + (f.isFile() ? statSync(join(f.parentPath, f.name)).size : 0),
    0,
  );

export async function simulate(t: TestContext, scripted: boolean) {
  const mail = new Feed(),
    calendar = new Feed(),
    tasks = new Feed();
  const sources = { 'message:mail': mail, 'calendar:calendar': calendar, tracker: tasks };
  let down = false;
  const joined = await finderModules();
  const lab = await triggersLab(t, sources, {
    isOffline: () => down,
    ...(joined ? { modules: joined.modules } : {}),
  });
  const finds = joined ? findMonth(t, joined.api, lab, scripted) : undefined;
  const { b } = lab;
  const now = () => b.clock.now();
  const start = size(b.f.dir.root);
  b.clock.set(at(days[0] ?? assert.fail(), 0) - now());
  await b.crash();
  const received = new Map<string, string[]>();
  for (const [slug, trigger] of [
    ['inbox', byMail],
    ['meetings', { kind: 'calendar', account: ACCOUNTS.calendar, before: true, offset: 10 }],
    ['tasks', { kind: 'tracker', space: 'personal', collection: 'tasks', when: { op: 'updated' } }],
  ] as const) {
    received.set(slug, []);
    await lab.make(
      watches(
        slug,
        trigger,
        scripted && slug === 'tasks' ? { prompt: 'Check the changed task and end quietly.' } : {},
      ),
    );
  }
  // This owner never opens the results. A routine doing local work must still run every morning.
  await lab.make(automation({ slug: 'papers', trigger: every('0 8 * * *') }));
  const calls: number[] = [];
  b.worker.usual = (ctx) => {
    calls.push(now());
    ctx.commit((x) => void ctx.takeInputs(x));
    const micro = 12000;
    const ticket = ctx.budget.reserve({
      runId: ctx.run.id,
      stepId: 'stp_1',
      attempt: 1,
      amountMicro: micro,
      priceVersion: 1,
    });
    assert.ok(ticket.ok);
    ctx.budget.settle(ticket.id, usage(micro));
    return { state: 'nothing_to_do' };
  };
  for (const [i, r] of reminders.entries()) {
    const daily = r.text === 'Water the herbs';
    if (daily && i !== 0) continue;
    const when = daily
      ? { at: '10:00', every: 'day', until: String(days[2]) }
      : i === 1
        ? { at: '18h' }
        : { at: r.when };
    const m = await b.route<ReminderAnswer>('POST /reminders', {
      body: { clientOpId: 'op-month-' + i, bot: 'primary', text: r.text, ...when },
    });
    assert.equal(m.nextAt, r.at, r.text);
  }
  const costs: number[] = [],
    notices: number[] = [],
    rings: Ring[] = [];
  const device = new FakeClock(now());
  const phone = new Map<string, Ring>();
  let peak = 0;
  const spent = () =>
    Number(b.read((r) => r.prepare('SELECT ifnull(sum(cost_micro),0) AS n FROM usage').get([]))?.['n']);
  const until = async (time: number) => {
    if (time <= now()) return;
    await b.clock.jump(time - now());
    await lab.pass(5000);
  };
  const collected = new Set<string>();
  const blackouts: { from: number; to: number }[] = [];
  const collect = async () => {
    await device.advance(now() - device.now());
    const shown: string[] = [];
    for (const card of b.cards('reminder').filter((c) => !collected.has(c.id))) {
      const body = card.body as unknown as ReminderCard;
      collected.add(card.id);
      const alarm = phone.get(body.firingId);
      assert.equal(
        b.port('heldFirings').speaks(b.phone.deviceId, body),
        alarm !== undefined,
        'exactly one speaker for ' + body.text,
      );
      const heard = b.read((r) => r.prepare('SELECT created_at FROM cards WHERE id=?').get([card.id]))?.[
        'created_at'
      ];
      rings.push(alarm ?? { text: body.text, at: body.dueAt, heard: Number(heard) });
      if (alarm) shown.push(body.firingId);
      phone.delete(body.firingId);
    }
    if (shown.length) {
      assert.equal(phone.size + device.waiting, 0, 'all alarms from this outage have rung');
      const ack = await b.route<HeldAnswer>('POST /reminders/held', {
        body: { deviceId: b.phone.deviceId, held: [], shown },
      });
      assert.deepEqual(ack.gone, [], 'the phone and daemon agree on the alarms that rang');
    }
  };
  for (const [i, day] of days.entries()) {
    const before = spent(),
      asked = calls.length,
      sent = lab.pushes.sent.length;
    if (i === 20) await diskFull(b);
    const hours = outages.get(i);
    if (hours !== undefined || i === offline) {
      const data = await b.route<UpcomingAnswer>('GET /reminders/upcoming', {
        query: { days: 3, limit: 48 },
      });
      const from = at(day, hours ? 9 : 0),
        to = from + (hours ?? 24) * HOUR;
      const held = data.firings.filter((f) => f.at >= from && f.at < to);
      assert.ok(held.length > 0, 'phone has an upcoming reminder');
      await b.route('POST /reminders/held', {
        body: {
          deviceId: b.phone.deviceId,
          seq: data.seq,
          held: held.map(({ firingId, rev }) => ({ firingId, rev })),
        },
      });
      for (const f of held)
        device.setTimer(f.at - device.now(), () => {
          assert.ok(!phone.has(f.firingId), 'a second alarm on the phone');
          phone.set(f.firingId, { text: f.text, at: f.at, heard: device.now() });
        });
    }
    // The phone obtained its schedule before going offline. No new sync until reconnection.
    down = i === offline;
    if (i === offline + 1) await collect();
    await until(at(day, 8));
    if (hours !== undefined) {
      await until(at(day, 9));
      const from = now();
      await b.crash(() => b.clock.set(hours * HOUR));
      blackouts.push({ from, to: now() });
      await lab.pass(2 * MINUTE);
    }
    // Passive decisions are measured even when the log contains no cards from the quiet jobs.
    let spoken = 0;
    if (i !== still) {
      if (!finds)
        for (let n = 0; n < (i % 5) + 1; n++) {
          const result = lab.pushes.ask(
            { kind: 'result', id: 'item-' + i + '-' + n },
            n === 0 && i % 3 === 0 ? 'time_sensitive' : 'active',
            now(),
          );
          if (result?.as === 'send') spoken++;
        }
      for (const [slug, feed, what] of [
        ['inbox', mail, 'Invoice'],
        ['meetings', calendar, 'Planning'],
        ['tasks', tasks, 'Review'],
      ] as const) {
        const key = slug + '-' + i;
        received.get(slug)?.push(key);
        feed.add(key, { title: what + ' ' + i, day: day.toString() });
      }
      if (!down) for (const name of Object.keys(sources) as (keyof typeof sources)[]) await lab.tell(name);
    }
    // The very same scheduler, store, notice gate and counters as the ordered work.
    if (finds && !down) {
      if (i === offline + 1) await finds.day(offline);
      await finds.day(i);
    }
    for (const r of reminders.filter((r) => r.when.startsWith(day.toString()))) await until(r.at);
    await until(at(day, 23));
    await lab.pass(10 * MINUTE);
    if (down) {
      await device.advance(now() - device.now());
      assert.deepEqual(
        [...phone.values()].map((r) => r.at),
        reminders.filter((r) => r.when.startsWith(day.toString())).map((r) => r.at),
        'only pre-scheduled phone alarms while disconnected',
      );
      // FakePushes records gate offers, before the sender checks the device's held list.
      // Each offer must back exactly one local alarm. A second offer or an immediate push fails.
      const cards = new Map(
        b.cards('reminder').map((c) => ['card:' + c.id, c.body as unknown as ReminderCard]),
      );
      const backed = lab.pushes.sent
        .slice(sent)
        .filter((p) => p.kind === 'reminder')
        .map(({ subject }) => {
          const body = cards.get(subject) ?? assert.fail(subject);
          assert.ok(
            b.port('heldFirings').speaks(b.phone.deviceId, body),
            'unexpected immediate push for ' + body.text,
          );
          return body.firingId;
        });
      assert.deepEqual(backed.sort(), [...phone.keys()].sort(), 'one backup per local alarm');
    } else await collect();
    costs.push(spent() - before);
    notices.push(spoken + lab.pushes.sent.slice(sent).filter((p) => p.kind !== 'reminder').length);
    peak = Math.max(peak, size(b.f.dir.root) - start);
    if (i === still) assert.equal(calls.length, asked, 'no model on a quiet day');
  }
  finds?.finish();
  assert.equal(phone.size, 0);
  assert.equal(device.waiting, 0);
  assert.ok(
    notices.some((n) => n > 0),
    'some unasked notices reached the phone',
  );
  checkRings(rings);
  t.diagnostic(
    JSON.stringify({
      calls: calls.length,
      spent: spent(),
      notices,
      groups: [...received.keys()].map((slug) => [
        slug,
        lab.groups(slug).length,
        lab.all(slug).length,
        [...new Set(lab.states(slug))],
      ]),
    }),
  );
  assert.deepEqual(
    lab.all('papers').map((o) => o.dueAt),
    days.map((d) => at(d, 8)),
    'ordered routine across both clock and month changes',
  );
  assert.deepEqual(lab.states('papers'), Array(30).fill('nothing_to_do'));
  for (const [i, row] of lab.all('papers').entries()) {
    // The scheduler allows two minutes for catch-up from the instant of boot.
    const available = blackouts.find((b) => b.from <= row.dueAt && row.dueAt < b.to)?.to ?? row.dueAt;
    const ended = row.endedAt ?? Infinity;
    assert.ok(
      ended >= row.dueAt && ended <= available + 2 * MINUTE,
      'morning routine day ' + (i + 1) + ' finished ' + (ended - available) + ' ms from availability',
    );
  }
  for (const [slug, expected] of received) {
    const rows = lab.all(slug);
    assert.deepEqual(rows.map((o) => o.key).sort(), expected.sort(), slug + ' once each');
    assert.ok(
      rows.every((o) => o.state === 'nothing_to_do' || o.state === 'coalesced'),
      slug + ': ' + JSON.stringify(rows.filter((o) => o.state !== 'nothing_to_do').slice(0, 2)),
    );
  }
  assert.equal(
    calls.length,
    scripted ? lab.groups('tasks').length : 0,
    'no model call for mail, calendar or reminders',
  );
  assert.equal(spent(), calls.length * 12000);
  assert.equal(b.read((r) => r.prepare('SELECT count(*) AS n FROM actions').get([]))?.['n'], 0);
  const urgent = Number(
    b.read((r) =>
      r
        .prepare("SELECT count(*) AS n FROM attention_log WHERE channel='urgent' AND kind<>'reminder'")
        .get([]),
    )?.['n'],
  );
  checkDays(notices, urgent, costs, peak);
  if (!finds)
    assert.fail('NOT COMPLETE for wave28/today-rest: scheduler and reminders ran, no joined finder score');
  t.diagnostic(
    'days 30, reminders ' +
      rings.length +
      ', runs ' +
      calls.length +
      ', cost (micro USD) ' +
      spent() +
      ', peak growth ' +
      peak +
      ' bytes, most notices ' +
      Math.max(...notices),
  );
}
