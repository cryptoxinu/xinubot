import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { DANA, KIM } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

const MINUTE = 60_000;

test('digest.in_morning_card, slack.audience_only: what was gathered stands in the one morning card under Slack, and nothing of it goes back to the workspace', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  const now = d.host.clock.now();
  const asked = there.say('C0TEAM', DANA, '<@U0SAM>, is the scan of your knee back?', {
    at: now - 9 * MINUTE,
  });
  const code = there.say('D0DANA', DANA, 'The sign-in code is 481 516, use it soon.', {
    at: now - 8 * MINUTE,
  });
  there.say('C0TEAM', KIM, 'Lunch was nice.', { at: now - 7 * MINUTE });
  const app = automationApp(d.phone);
  // The morning card comes within the hour, so what is gathered before it waits for it.
  const soon = new Date(now + 30 * MINUTE);
  const card = automation({
    ...{ slug: 'morning', name: 'The day', prompt: 'Write about the day.', brief: true },
    trigger: every(`${soon.getUTCMinutes()} ${soon.getUTCHours()} * * *`, 'UTC'),
  });
  // As it ships: gathered on weekdays before the morning card, which alone speaks of it.
  const made = await app.put(
    automation({
      ...{ slug: 'slack', name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      ...{ trigger: every('25 7 * * 1-5'), gate: { builtin: 'slack.unread', params: {} } },
      delivery: { space: 'personal', notify: 'brief' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  const morning = await app.put(card);
  if (!morning.free) await app.enable(morning.ref);
  const item = (title: string, room: string, ts: string): JsonObject => ({
    ...{ title, summary: 'In one line.', source: { kind: 'slack', ref: `${account}/${room}/${ts}` } },
    ...{ asksOwner: true, actions: ['open', 'dismiss'] },
  });
  next.push(
    {
      get events() {
        const id = /"digest":"(dig_[0-9a-f-]+)"/.exec(x.given())?.[1] ?? 'none';
        return slackCall('history', { digest: id }).events;
      },
    },
    call('send_card', {
      ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
      items: [
        item('Dana asks about the scan', 'C0TEAM', asked.ts),
        item('Dana sent a code', 'D0DANA', code.ts),
      ],
    }),
    says('Done.'),
  );
  await app.run('slack');
  const states = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'slack'").map((o) => o['state']);
  await until(
    'it is gathered',
    () => states().length === 1 && states()[0] !== 'due' && states()[0] !== 'running',
  );
  assert.deepEqual(states(), ['done'], d.lines.slice(-8).join(''));

  const { card: composed, takes } = await d.host.port('brief').compose();
  const [own] = d.rows("SELECT id FROM cards WHERE kind = 'digest'");
  assert.deepEqual(takes, [own?.['id']]);
  const items = composed.items.filter((i) => i.source.kind === 'slack');
  assert.deepEqual(
    items.filter((i) => i.asksOwner).map((i) => [i.section, i.title, i.actions.includes('open')]),
    [
      ['Personal · Slack', 'Dana asks about the scan', true],
      ['Personal · Slack', 'Dana sent a code', true],
    ],
  );
  // It told nobody by itself, and what was gathered stays with the owner.
  const told = d.rows("SELECT item_id FROM attention_log WHERE channel IN ('notify', 'urgent')");
  assert.ok(!told.some((x) => x['item_id'] === own?.['id']));
  assert.deepEqual(there.writes(), []);
});
