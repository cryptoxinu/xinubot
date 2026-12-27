import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard } from '@xinu/proto';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { type Shown, type SlackDaemon, WROTE, slackDaemon } from '../support/slack-daemon.ts';
import { cardOnPhone, ends, programsOf } from '../support/slack-killed.ts';

/**
 * Where the daemon is killed on the way of one post, whether Slack had it by then, and what the next daemon finds:
 * `again`: the owner has not said yes yet; `held`: they have, and it waits for "Send now"; `unknown`: nobody knows whether it
 * went; `sent`: it is found there by its mark.
 */
type Kill = [point: string, went: 0 | 1, then: 'again' | 'held' | 'unknown' | 'sent'];
const LANES: Kill[][] = [
  [
    ['before_approve_commit', 0, 'again'],
    ['after_approve_commit', 0, 'held'],
    ['before_action_lease_commit', 0, 'held'],
  ],
  [
    ['after_action_lease_commit', 0, 'held'],
    ['before_dispatch_commit', 0, 'held'],
    ['after_dispatch_commit', 0, 'unknown'],
  ],
  [
    ['before_effect_call', 0, 'unknown'],
    ['after_effect_call', 1, 'sent'],
    ['before_receipt_commit', 1, 'sent'],
    ['after_receipt_commit', 1, 'sent'],
  ],
];
const textAt = (point: string): string => `${WROTE} (${point.replaceAll('_', ' ')})`;

interface Desk {
  x: SlackDaemon;
  drafts: Shown[];
  start: Awaited<ReturnType<typeof programsOf>>;
}
/** One draft for each kill, each for a conversation of its own in which nobody has posted yet. */
async function deskOf(t: TestContext, kills: readonly Kill[]): Promise<Desk> {
  const x = await slackDaemon(t);
  kills.forEach((_, n) => x.there.room(`C1${n}`, `room-${n}`, [OWNER, DANA]));
  await x.mayPost();
  const { phone } = x.d;
  const asked = await askedOnceRead(phone, [{ kind: 'thing_setting', key: 'undo_seconds', value: 1 }]);
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  const drafts: Shown[] = [];
  for (const n of kills.keys()) {
    const { ts } = x.there.say(`C1${n}`, DANA, 'Where is the key?');
    drafts.push(await x.draft(`C1${n}`, { ts }));
  }
  return { x, drafts, start: await programsOf(x) };
}

async function killed({ x, drafts, start }: Desk, kills: readonly Kill[]): Promise<void> {
  const { d, there } = x;
  const wentAt = (point: string): number =>
    there.posted.filter(({ post }) => post.text === textAt(point)).length;
  for (const [n, [point, went, then]] of kills.entries()) {
    const s = drafts[n] ?? assert.fail('there is a draft for each');
    const first = await start(point);
    // It may be gone before it has answered.
    await x.tap(s, textAt(point)).catch(() => undefined);
    assert.equal((await first.ended).signal, 'SIGKILL', point);
    assert.equal(wentAt(point), went, point);

    const next = await start();
    const now = async (what: string, fits: (b: DraftCard) => boolean): Promise<DraftCard> =>
      (await cardOnPhone(x, 'draft', `${what} (${point})`, (c) => c.id === s.cardId && fits(c.body))).body;
    if (then === 'again') {
      const body = await now('that it waits for a yes', (b) => b.text === textAt(point));
      assert.equal(body.held, undefined);
      await x.tap({ ...body, cardId: s.cardId, cardState: 'open' });
    } else if (then === 'held') {
      const { actionId = '' } = await now('that nothing goes by itself', (b) => b.held === true);
      assert.equal(wentAt(point), 0);
      await d.phone.answer(s.cardId, { action: 'send_now', actionId });
    }
    if (then === 'unknown') {
      const { settles } = await now('that nobody knows', (b) => b.settles !== undefined);
      // To look again finds nothing there, which is no proof, and so nothing is posted.
      await d.phone.answer(s.cardId, { action: 'check_again', actionId: settles?.actionId ?? '' });
      await now('that nobody knows', (b) => b.state === 'sending');
    } else await now('that it went', (b) => b.state === 'sent');
    await ends(next);
    assert.equal(wentAt(point), then === 'unknown' ? 0 : 1, point);
  }
  const all = there.posted.map(({ post }) => post.text);
  assert.equal(new Set(all).size, all.length, 'none twice');
  assert.deepEqual(
    there.writes(),
    Array(all.length).fill('chat.postMessage'),
    'and none was asked for twice',
  );
}

test('slack.post_once: killed at each point of a post, the next daemon posts nothing by itself and nothing twice', async (t) => {
  const desks: Desk[] = [];
  for (const kills of LANES) desks.push(await deskOf(t, kills));
  await Promise.all(desks.map((desk, n) => killed(desk, LANES[n] ?? [])));
});
