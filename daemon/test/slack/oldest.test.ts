import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { changeRow } from '../../src/connections/rows.ts';
import { readingHealth } from '../../src/connectors/slack/oldest.ts';
import { putWatched } from '../../src/scheduler/triggers/rows.ts';
import { putDigestAutomation, slackStart } from '../support/slack-start.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('slack.oldest_read: Health says within which time every conversation was read, and when that is too long ago', async (t) => {
  const x = await slackStart(t);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  const now = x.clock.now();
  const watch = (slug: string, state: Json): void => {
    putDigestAutomation(x, slug);
    x.tx((tx) =>
      putWatched(
        tx,
        {
          ...{ bot: 'primary', slug, member: 0, source: 'message:slack', accountId: account },
          ...{ arming: 'a', state: JSON.stringify(state), nextAt: now, failures: 0 },
        },
        now,
      ),
    );
  };
  const rows = () => x.read((r) => readingHealth(r, now));
  const said = () => rows().map((c) => [c.state, c.detail]);
  assert.deepEqual(rows(), [], 'nobody waits for new messages');
  watch('before', { armed: now, places: {}, began: '1.000000' });
  assert.deepEqual(rows(), [], 'a state from before says nothing of it');

  watch('one', { looked: { C0TEAM: now - 10_000, D0DANA: now - 20_000 } });
  assert.deepEqual(rows(), [
    {
      ...{ component: `reading/${account}`, state: 'ok', title: 'New messages in Slack' },
      detail:
        'Watched conversations were checked within the last minute. Replies in older threads can be late, and those in threads over 14 days old do not start work.',
    },
  ]);
  // Of two that wait, the one that is further behind counts.
  watch('two', { looked: { C0TEAM: now, C0PLAN: now - 12 * MINUTE } });
  assert.deepEqual(said(), [
    [
      'ok',
      'Watched conversations were checked within the last 12 minutes. Replies in older threads can be late, and those in threads over 14 days old do not start work.',
    ],
  ]);
  watch('three', { looked: { C0TEAM: now - 3 * HOUR } });
  assert.deepEqual(said(), [
    [
      'degraded',
      'Watched conversations were checked within the last 3 hours. A new message may start its work late. Replies in older threads can be late, and those in threads over 14 days old do not start work.',
    ],
  ]);

  // What stands still, or needs the owner, says so elsewhere, and is not called late.
  x.tx((tx) => tx.prepare("UPDATE automations SET enabled = 0 WHERE slug = 'three'").run([]));
  assert.equal(rows()[0]?.state, 'ok');
  watch('cut', { looked: { C0TEAM: now }, incomplete: true });
  assert.equal(rows()[0]?.state, 'degraded');
  assert.match(rows()[0]?.detail ?? '', /2,000/);
  x.tx((tx) => changeRow(tx, x.clock, account, { paused: true }));
  assert.deepEqual(rows(), []);
  x.tx((tx) => changeRow(tx, x.clock, account, { paused: false }));
  x.may(account, 'starts_work', null);
  assert.deepEqual(rows(), []);
});

test('slack.offline: repeated failed looks have a Health row even before the first success', async (t) => {
  const x = await slackStart(t);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  putDigestAutomation(x, 'waiting');
  const now = x.clock.now();
  x.tx((tx) =>
    putWatched(
      tx,
      {
        ...{ bot: 'primary', slug: 'waiting', member: 0, source: 'message:slack', accountId: account },
        ...{ arming: 'a', state: JSON.stringify({ armed: now }), nextAt: now, failures: 3 },
      },
      now,
    ),
  );
  const [row] = x.read((r) => readingHealth(r, now));
  assert.equal(row?.state, 'degraded');
  assert.match(row.detail ?? '', /could not check/i);
});

test('slack.no_match: a cut list with no matching conversations is still degraded', async (t) => {
  const x = await slackStart(t);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  putDigestAutomation(x);
  const now = x.clock.now();
  x.tx((tx) =>
    putWatched(
      tx,
      {
        ...{ bot: 'primary', slug: 'missed', member: 0, source: 'message:slack', accountId: account },
        ...{ arming: 'a', state: JSON.stringify({ incomplete: true, looked: {} }), nextAt: now, failures: 0 },
      },
      now,
    ),
  );
  const [row] = x.read((r) => readingHealth(r, now));
  assert.equal(row?.state, 'degraded');
  assert.match(row.detail ?? '', /2,000/);
  assert.doesNotMatch(row.detail ?? '', /were checked within/);
});
