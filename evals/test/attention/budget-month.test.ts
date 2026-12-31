import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HeldBackAnswer, NoticeCard } from '../../../proto/gen/ts/index.ts';
import { helperMethods } from '../../../proto/gen/ts/validators.ts';
import { registerJob } from '../../../daemon/src/scheduler/registries.ts';
import { automationApp } from '../../../daemon/test/support/automation-app.ts';
import { automation, every } from '../../../daemon/test/support/automations.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../../../daemon/test/support/fake-push.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DAYS = 30;
/** The most notifications of a day that nobody waits for. */
const MOST = 8;
/** A normal day has three things to tell. This is four times that, and a part of it comes at night. */
const SLOTS = [
  { hour: 2, things: 2 },
  { hour: 9, things: 4 },
  { hour: 14, things: 3 },
  { hour: 20, things: 3 },
];
const A_DAY = SLOTS.reduce((n, s) => n + s.things, 0);
/** The Mac wakes so long after something was due, and stays awake for longer than what was missed waits then. */
const LATE = 2 * MINUTE;
const AWAKE = 3 * MINUTE;
/** What tells the owner something. */
const PARTS = ['scheduler', 'push', 'attention'];
/**
 * Minutes pass at one stroke here, so whatever asks Xinu Host or starts in that moment has no answer in its time. These are
 * the errors that this causes, each by what it says of its cause. Any other is a fault, also of the same part.
 */
const OF_THE_CLOCK: Readonly<Record<string, (e: LoggedError) => boolean>> = {
  // The three that tell the owner something have to be there all the same.
  'module.off': (e) =>
    isLate(e, 'it did not start within 10 seconds') && !PARTS.includes(e.module ?? 'unknown'),
  'engine.host_probe': (e) => isLate(e, 'the host got no answer'),
  // The dates of Xinu Host are read from its last answer about itself, and there was none.
  'dates.source': ({ source, error, message }) =>
    source === 'host' && error === 'tool_failed' && message === 'Xinu Host did not answer',
};
interface LoggedError {
  event: string;
  module?: string;
  source?: string;
  error?: string;
  message?: string;
}
const isLate = ({ error, message }: LoggedError, says: string): boolean =>
  error === 'timeout' && message === says;
/**
 * A call to Xinu Host was on its way when the clock jumped over its deadline. It is one that the host has, and of one that
 * changes something nobody knows what became of it. What tells the owner something is not let off, but for the question how
 * busy the Mac is, without whose answer nothing waits.
 */
function isLateHost({ event, error, message = '' }: LoggedError): boolean {
  const [, name = ''] = /^(\S+) got no answer$/.exec(message) ?? [];
  const method = Object.entries(helperMethods).find(([n]) => n === name)?.[1];
  const isOfPart = event !== 'scheduler.host_probe' && PARTS.includes(event.split('.')[0] ?? '');
  if (method?.from !== 'daemon' || isOfPart) return false;
  return error === (method.changes ? 'outcome_unknown' : 'timeout');
}
const isOfTheClock = (line: string): boolean => {
  const e = JSON.parse(line) as LoggedError;
  // Nobody has signed in to it here.
  return e.module === 'claude-plan' || OF_THE_CLOCK[e.event]?.(e) === true || isLateHost(e);
};
/** Each thing is a run of the scheduler, a card and perhaps a push, and the other tests share the machine. */
const PATIENCE = 60_000;

test('attention.clock_errors: the errors that a clock which jumps causes are known by their cause, and any other is a fault', () => {
  const at = (event: string, error: string, message?: string, more: Record<string, string> = {}): boolean =>
    isOfTheClock(JSON.stringify({ level: 'error', event, ...more, error, message }));
  const START = 'it did not start within 10 seconds';
  const host = { source: 'host' };
  assert.ok(at('module.off', 'timeout', START, { module: 'skills' }));
  assert.ok(at('helper.health', 'timeout', 'system.health got no answer'));
  assert.ok(at('engine.host_probe', 'timeout', 'the host got no answer'));
  assert.ok(at('helper.awake', 'outcome_unknown', 'system.keep_awake got no answer'));
  assert.ok(at('host.look', 'timeout', 'system.readiness got no answer'));
  assert.ok(at('scheduler.host_probe', 'timeout', 'system.health got no answer'));
  assert.ok(at('dates.source', 'tool_failed', 'Xinu Host did not answer', host));
  for (const is of [
    at('module.off', 'timeout', START, { module: 'push' }),
    at('module.off', 'tool_failed', 'its file is broken', { module: 'skills' }),
    at('engine.host_probe', 'TypeError'),
    at('helper.awake', 'outcome_unknown', 'Xinu Host went away'),
    at('helper.awake', 'tool_failed', 'system.keep_awake got no answer'),
    at('host.look', 'outcome_unknown', 'system.readiness got no answer'),
    at('host.look', 'timeout', 'system.unheard_of got no answer'),
    at('push.send', 'outcome_unknown', 'system.keep_awake got no answer'),
    at('scheduler.host_probe', 'tool_failed', 'the disk could not be read or written'),
    at('dates.source', 'TypeError', undefined, host),
    at('dates.source', 'tool_failed', 'Xinu Host did not answer', { source: 'relay' }),
    at('mail.send', 'timeout', 'mail.send got no answer'),
    at('views.show', 'timeout', START),
  ])
    assert.equal(is, false);
});

test('attention.budget_month: a month at four times the normal day never rings more than 8 times a day, never twice, and lists what it held', async (t) => {
  const apple = await new FakePush().open(t);
  const box = new PhoneBox();
  let told = 0;
  const d = await wholeDaemon(t, [], {
    ...{ apple: apple.options, secrets: { 'push.apns': PUSH_SECRET } },
    rules: () =>
      registerJob('test_news', () => Promise.resolve({ result: 'report', text: `News ${(told += 1)}.` }), {
        effectOf: () => 'free',
      }),
  });
  for (const part of PARTS) assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => tx.prepare("UPDATE devices SET time_zone = 'UTC' WHERE kind = 'phone'").run([]));
  await d.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });

  // The month begins when the last hour of a day is over, so that each of its days is whole.
  const now = (): number => d.host.clock.now();
  const start = (Math.floor((now() + 3 * HOUR) / DAY) + 1) * DAY;
  d.later(start - 3 * HOUR - now());
  const app = automationApp(d.phone);
  for (const { hour, things } of SLOTS)
    for (let n = 1; n <= things; n++)
      await app.on(
        automation({
          ...{ slug: `news-${hour}-${n}`, name: `News ${hour}-${n}` },
          trigger: every(`0 ${hour} * * *`, 'UTC'),
          // Nobody opens any of it, and still none of it may go quiet by itself.
          ...{ job: { runner: 'test_news', params: {} }, priority: 'high' },
        }),
      );

  const count = (sql: string): number => Number(d.rows(sql)[0]?.['n']);
  const cards = (): { id: string; at: number }[] =>
    d
      .rows("SELECT id, created_at FROM cards WHERE kind = 'text' ORDER BY created_at")
      .map((c) => ({ id: String(c['id']), at: Number(c['created_at']) }));
  /** What the phone has shown, by the card, and how often on each day. */
  const rang: string[] = [];
  const perDay: number[] = [];
  let opened = apple.alerts.length;

  /** What was held back in the last week, as the page shows it, is every card that did not ring, and no other. */
  const checkHeld = async (): Promise<HeldBackAnswer['rows']> => {
    // The daemon looks at its own clock a moment later, so nothing may lie where the week begins.
    d.later(HOUR);
    const from = now() - 7 * DAY;
    const { rows } = (await d.phone.call('GET', '/attention/held?days=7')) as unknown as HeldBackAnswer;
    const offered = cards().filter((c) => c.at >= from);
    const silent = offered.filter((c) => !rang.includes(c.id)).map((c) => c.id);
    const listed = rows.filter((r) => offered.some((c) => c.id === r.itemId)).map((r) => r.itemId);
    assert.ok(silent.length > 0);
    assert.deepEqual(listed.sort(), silent.sort());
    for (const r of rows) {
      const hour = new Date(r.at).getUTCHours();
      assert.equal(r.reason, hour < 7 || hour >= 22 ? 'quiet_hours' : 'budget', JSON.stringify(r));
    }
    return rows;
  };

  /**
   * No time passes at one stroke while a push is on its way: its key would come too late, and it would go out a minute
   * after that.
   */
  const atRest = (): Promise<void> =>
    until(
      'nothing is on its way',
      () =>
        apple.busy === 0 &&
        count("SELECT count(*) AS n FROM pushes WHERE state IN ('waiting', 'sending')") === 0,
      PATIENCE,
    );

  let due = 0;
  for (let day = 0; day < DAYS; day++) {
    perDay.push(0);
    for (const { hour, things } of SLOTS) {
      due += things;
      const at = start + day * DAY + hour * HOUR;
      const wanted = due;
      await atRest();
      await d.waited(at + LATE - now());
      await until(
        'it is due',
        () => count(`SELECT count(*) AS n FROM occurrences WHERE due_at >= ${at}`) >= things,
        PATIENCE,
      );
      await atRest();
      await d.waited(AWAKE);
      await until(
        `all is told of day ${day + 1} at ${hour}`,
        () => count("SELECT count(*) AS n FROM cards WHERE kind = 'text'") === wanted,
        PATIENCE,
      );
      // Whatever rings has been decided on and has reached Apple.
      await until(
        'each has its row in the log',
        () =>
          count(
            "SELECT count(DISTINCT item_id) AS n FROM attention_log WHERE item_id IN (SELECT id FROM cards WHERE kind = 'text')",
          ) === wanted,
        PATIENCE,
      );
      await atRest();
      // The line about the night can come while these are opened. Then it is one of the next.
      const came = apple.alerts.slice(opened);
      opened += came.length;
      for (const p of came) {
        const body = await box.open(d.phone.id, p.payload);
        rang.push(body.cardId ?? body.url);
        perDay[day] = (perDay[day] ?? 0) + 1;
      }
    }
    if ((day + 1) % 7 === 0) await checkHeld();
  }

  assert.equal(cards().length, DAYS * A_DAY);
  /** What counted as a ring on a day that has another number of them, and what became of it. */
  const counted = perDay.flatMap((n, day) =>
    n === MOST
      ? []
      : d
          .rows(
            `SELECT l.item_id, l.kind, l.channel, l.reason, l.created_at, p.state, p.reason AS why FROM attention_log l
             LEFT JOIN pushes p ON p.subject LIKE '%' || l.item_id
             WHERE l.channel <> 'card' AND l.created_at >= ? AND l.created_at < ? ORDER BY l.id`,
            ...[start + day * DAY, start + (day + 1) * DAY],
          )
          .map(
            (x) =>
              `day ${day + 1}, ${n} rang: ${JSON.stringify({ ...x, rang: rang.includes(String(x['item_id'])) })}`,
          ),
  );
  assert.deepEqual(
    perDay,
    Array.from({ length: DAYS }, () => MOST),
    `there was more to tell on each day than may ring, and never one more did\n${counted.join('\n')}`,
  );
  assert.equal(new Set(rang).size, rang.length, 'nothing rang twice');
  const night = cards().filter((c) => new Date(c.at).getUTCHours() < 7);
  assert.equal(night.length, DAYS * 2);
  assert.ok(!night.some((c) => rang.includes(c.id)), 'nothing rang at night');

  // The question in the talk has the same answer, and no model is asked for it.
  const before = await checkHeld();
  assert.equal(await d.ask(await d.thread(), 'What did you hold back?'), 'succeeded');
  const [last] = d.rows(
    "SELECT body FROM cards WHERE kind = 'notice' AND body ->> '$.code' = 'attention_held' ORDER BY rowid DESC LIMIT 1",
  );
  const answer = JSON.parse(String(last?.['body'])) as NoticeCard;
  const { rows } = (await d.phone.call('GET', '/attention/held?days=7')) as unknown as HeldBackAnswer;
  // One more thing can be held back while the owner asks. The page has the newest first, so each moment of the time
  // between the two looks is a part of the later one, and the answer is that of one of them.
  const since = rows.length - before.length;
  assert.deepEqual(rows.slice(since), before);
  for (const r of rows.slice(0, since)) t.diagnostic(`held back while the owner asked: ${JSON.stringify(r)}`);
  const said = Array.from({ length: since + 1 }, (_, n) => {
    const then = rows.slice(n);
    const by = (reason: string): number => then.filter((r) => r.reason === reason).length;
    return `I held back ${then.length} things in the last 7 days: ${by('quiet_hours')} came while it was quiet and ${by('budget')} came after the last notification of a day. Everything is in the inbox and in its talk.`;
  });
  assert.ok(said.includes(answer.text), `${answer.text}\n${said.join('\n')}`);
  assert.equal(d.script.seen.length, 0);
  for (const part of PARTS) assert.equal(await d.host.need(part), 'ready', part);
  assert.deepEqual(
    d.lines.filter((l) => l.includes('"level":"error"') && !isOfTheClock(l)),
    [],
  );
});
