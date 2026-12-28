import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationsAnswer, JsonObject, ReadyAnswer, ReadyDone } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { DANA } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

const ID = 'slack-digest';

test('ready.slack: without an account it is not offered, and with one the digest waits, switched off, for one yes', async (t) => {
  const none = await slackDaemon(t, { isConnected: false });
  const offered = async (x: typeof none) =>
    ((await x.d.phone.call('GET', '/automations/ready')) as unknown as ReadyAnswer).ready.find(
      (i) => i.id === ID,
    );
  const blanks: JsonObject = { bot: 'primary', space: 'personal', at: '07:25' };
  assert.equal(await offered(none), undefined);
  await assert.rejects(none.d.phone.change('POST', `/automations/ready/${ID}`, { ...blanks, act: 'on' }), {
    code: 'not_found',
  });

  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  const idea = (await offered(x)) ?? assert.fail('it is offered');
  assert.deepEqual([idea.when.usual, idea.about, idea.on], ['07:25', undefined, undefined]);
  const all = async () =>
    ((await d.phone.call('GET', '/automations')) as unknown as AutomationsAnswer).automations;
  assert.ok(!(await all()).some((a) => a.slug === ID), 'nothing is there before a tap');

  const done = (await d.phone.change('POST', `/automations/ready/${ID}`, {
    ...{ ...blanks, act: 'on' },
  })) as unknown as ReadyDone;
  const sheet = done.sheet ?? assert.fail('it needs a signature');
  assert.equal(sheet.when, 'every weekday at 07:25, where you are');
  assert.deepEqual(sheet.automation['gate'], { builtin: 'slack.unread', params: {} });
  assert.deepEqual(sheet.automation['tools'], ['slack.history', 'slack.thread']);
  assert.deepEqual(sheet.automation['delivery'], { space: 'personal', notify: 'brief' });
  assert.equal((await all()).find((a) => a.slug === ID)?.enabled, false, 'off until it is signed');
  const app = automationApp(d.phone);
  await app.enable(sheet.ref);
  assert.equal((await offered(x))?.on?.slug, ID);

  // As it is signed it makes the digest, with these two tools and its check, and writes nothing to Slack.
  const asked = there.say('C0TEAM', DANA, '<@U0SAM>, is the room booked?', {
    at: d.host.clock.now() - 60_000,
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
        {
          ...{ title: 'Dana asks about the room', summary: 'In one line.', asksOwner: true },
          source: { kind: 'slack', ref: `${account}/C0TEAM/${asked.ts}` },
          actions: ['open', 'dismiss'],
        },
      ],
    }),
    says('Done.'),
  );
  await app.run(ID);
  const states = (): unknown[] =>
    d.rows('SELECT state FROM occurrences WHERE automation = ?', ID).map((o) => o['state']);
  await until('it is over', () => states().length === 1 && !['due', 'running'].includes(String(states()[0])));
  assert.deepEqual(states(), ['done'], d.lines.slice(-8).join(''));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'digest'");
  assert.match(String(card?.['body']), /Dana asks about the room/);
  assert.deepEqual(there.writes(), []);

  // A pause of the account takes the offer away.
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([account]));
  assert.equal(await offered(x), undefined);
});
