import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { turnOn } from '../support/choice.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { says, slackCall, slackDaemon } from '../support/slack-daemon.ts';

test('manifest.never_real: under full access a reaction and taking back an own message in Slack still ask, whether or not anything from outside was read', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, next } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  // The owner has posted there, so bots may write in it: nothing but the question itself stands in the way.
  await x.send(await x.draft('C0TEAM', { ts: said.ts }));
  await x.send(await x.draft('C0TEAM', { ts: said.ts }), 'Another text of the same day.');
  const [one = '', two = ''] = there.posted.map((p) => p.post.ts);
  assert.ok(one !== '' && two !== '');
  await turnOn(d);

  const asked = (): number => d.rows("SELECT id FROM cards WHERE kind = 'approval'").length;
  const done = (): number[] => [there.reactions.length, there.deleted.length];
  const channelId = 'C0TEAM';
  /** The bot does this, after it has read the conversation or as the first thing of its chat. */
  const asks = async (operation: string, args: JsonObject, hasRead: boolean): Promise<void> => {
    const what = `${operation}, ${hasRead ? 'after it has read' : 'with nothing read'}`;
    const [cards, before] = [asked(), done()];
    next.push(
      ...(hasRead ? [slackCall('history', { channelId })] : []),
      slackCall(operation, { channelId, ...args }),
      says('Done.'),
    );
    assert.equal(await d.ask(await d.thread(), 'Do that in Slack.'), 'needs_owner', what);
    assert.deepEqual([asked(), done()], [cards + 1, before], what);
    assert.equal(await d.settled(await d.approve()), 'succeeded', what);
  };
  await asks('react', { ts: said.ts, emoji: 'thumbsup' }, false);
  await asks('delete_own', { ts: one }, false);
  await asks('react', { ts: said.ts, emoji: 'eyes' }, true);
  await asks('delete_own', { ts: two }, true);
  // Each was done once, by the yes of the owner to that one.
  assert.deepEqual(
    there.reactions.map((r) => [r.name, r.user]),
    [
      ['thumbsup', OWNER],
      ['eyes', OWNER],
    ],
  );
  assert.deepEqual(
    there.deleted.map((r) => r.ts),
    [one, two],
  );
});
