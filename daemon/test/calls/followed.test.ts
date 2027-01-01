import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../kept/talk.ts';
import { type Office, office } from './support/office.ts';

// A call on the lock screen of the phone (R-697): it is followed as a run is, and ends there when the call ends.

const FOLLOWS = { kind: 'live_activity', topic: 'bot.xinu.test.push-type.liveactivity' };

/** What the lock screen was told by this address: the event and the state, each change once. */
const toldAt = (apple: FakePush, token: string): string[] =>
  apple.got
    .filter((p) => p.headers['apns-push-type'] === 'liveactivity' && p.token === token)
    .map(({ payload }) => {
      const aps = payload['aps'] as { event: string; 'content-state': { state: string } };
      return `${aps.event} ${aps['content-state'].state}`;
    })
    .filter((said, i, all) => said !== all[i - 1]);

interface Followed extends Office {
  apple: FakePush;
  callId: string;
}
/** A call goes on, and the phone follows it under the address `the-call`. */
async function followed(t: TestContext): Promise<Followed> {
  const apple = await new FakePush().open(t);
  const x = await office(t, { more: { apple: apple.options, secrets: { 'push.apns': PUSH_SECRET } } });
  x.line.way = 'stays';
  const { sheet } = await x.sheet();
  await x.sign(sheet);
  await until('they talk', () => x.card().body.live !== undefined);
  await follows(x, 'the-call', x.card().body.runId);
  await until('the lock screen knows of it', () => toldAt(apple, 'the-call').length === 1);
  return { ...x, apple, callId: sheet.actionId };
}
const follows = (x: Office, token: string, runId: string | undefined): Promise<unknown> =>
  x.d.phone.change('POST', '/push/register', {
    ...{ ...FOLLOWS, token, environment: 'production', runId: runId ?? assert.fail('it has no run') },
    pushKey: new PhoneBox().pushKey,
  });

test('call.followed: the lock screen says when the owner is wanted and when it is over, and nothing of what was said', async (t) => {
  const x = await followed(t);
  // The work in which the call was ordered has a state of its own: it was done when the sheet stood there.
  await follows(x, 'the-order', String(x.row(x.callId)['run_id']));
  await until('the order is over', () => toldAt(x.apple, 'the-order').length === 1);
  assert.deepEqual(toldAt(x.apple, 'the-order'), ['end succeeded']);

  x.line.they('Wait, am I talking to a robot?');
  await until('the owner is wanted', () => toldAt(x.apple, 'the-call').at(-1) === 'update needs_owner');
  await x.answer(x.card(), { kind: 'hang_up' });
  await x.shows('over');
  await until(
    'it leaves the lock screen',
    () => toldAt(x.apple, 'the-call').at(-1)?.startsWith('end') === true,
  );
  assert.deepEqual(toldAt(x.apple, 'the-call'), ['update running', 'update needs_owner', 'end succeeded']);
  assert.doesNotMatch(JSON.stringify(x.apple.got.map((p) => p.payload)), /robot|Fennel|table for two/);
  await until(
    'nobody follows it any more',
    () => x.d.rows("SELECT 1 FROM push_tokens WHERE kind = 'live_activity'").length === 0,
  );
});

test('call.followed_restart: the daemon ends in the middle of it, and the next one ends it on the lock screen too', async (t) => {
  const x = await followed(t);
  const { d, apple, line, web } = x;
  await d.stop();
  assert.deepEqual(toldAt(apple, 'the-call'), ['update running'], 'nobody knows yet how it ends');
  const next = await wholeDaemon(t, () => says('Fine.'), {
    ...{ web, phone: line.phone, apple: apple.options },
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
  });
  assert.equal(await next.host.need('calls'), 'ready');
  await until(
    'it leaves the lock screen',
    () => toldAt(apple, 'the-call').at(-1)?.startsWith('end') === true,
  );
  assert.equal(line.now().isOver, true, 'nobody there talks to a daemon that is gone');
  const [talk] = next.rows('SELECT ended_at FROM call_talks WHERE call_id = ?', x.callId);
  assert.equal(typeof talk?.['ended_at'], 'number');
});
