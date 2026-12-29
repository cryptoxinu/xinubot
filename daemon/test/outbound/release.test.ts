import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ActivityRow, DraftCard, Json } from '@xinu/proto';
import { approvedForNoRun } from '../../src/engine/owner-dispatch.ts';
import { morningLine } from '../../src/outbound/activity.ts';
import type { Case } from '../../src/policy/case.ts';
import { isWithinReplies } from '../../src/policy/reply-limits.ts';
import { REPLIES_PER_DAY } from '../../src/policy/signed-items.ts';
import { isBegunByOwner } from '../../src/policy/steps.ts';
import { routes } from '../../src/routes.ts';
import type { Draft } from '../../src/voices/types.ts';
import { queueRun, rest, soon } from '../support/engine-start.ts';
import {
  HOUR,
  IF_ALLOWED,
  account,
  again,
  answer,
  codeOf,
  everything,
  signed,
  uses,
  waiting,
  withThread,
} from '../support/if-allowed.ts';
import {
  OTHER,
  type OutboundTest,
  UNDO_MS,
  WORDS,
  outboundStart,
  toMira,
} from '../support/outbound-start.ts';
import { putItem } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

/** "Done for you", as a device reads it. */
const list = (x: OutboundTest, deviceId = DEVICE): ActivityRow[] => {
  const c = { deviceId, kind: 'phone', epoch: 1 } as const;
  const input = { params: {}, query: {}, body: null };
  const said = x.tx((t) => routes.get('GET /activity')?.handle(t, input, c, undefined));
  return (said as unknown as { response: { rows: ActivityRow[] } }).response.rows;
};

interface Waits {
  x: OutboundTest;
  d: () => Draft;
  /** Its card, as the owner sees it. */
  card: () => DraftCard;
  over: Promise<unknown>;
}
/** A bot sends by itself, and its undo time has just begun. */
async function waits(x: OutboundTest, begin: () => Promise<Draft>): Promise<Waits> {
  x.staysInUndo = true;
  const over = begin().catch(() => undefined);
  for (let i = 0; i < 400 && x.count("SELECT count(*) AS n FROM actions WHERE state = 'approved'") === 0; i++)
    await rest(1);
  const d = (): Draft => x.drafts().at(-1) ?? assert.fail('there is no draft');
  assert.equal(d().state, 'prepared', x.f.lines.slice(-4).join(''));
  return { x, d, card: () => x.card(d()).body, over };
}
async function byGrant(t: TestContext): Promise<Waits> {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  return waits(x, () => x.mail(IF_ALLOWED));
}
const passes = async (x: OutboundTest, ms = UNDO_MS): Promise<void> => {
  await x.wait(ms);
  await rest();
};
/** It is the owner's again: nothing went, and nothing goes later. */
async function stays({ x, d }: Waits): Promise<void> {
  await passes(x, HOUR);
  assert.deepEqual([d().state, d().actionId, x.service.done.length, uses(x)], ['open', null, 0, 0]);
  assert.deepEqual(list(x), [], 'nothing was done');
}

test('reply.release: what a bot sends by itself waits the undo time, stands in the list at once, and goes once', async (t) => {
  const w = await byGrant(t);
  const { x, d, card } = w;
  const until = x.clock.now() + UNDO_MS;
  assert.deepEqual([card().state, card().undoUntil, card().held], ['prepared', until, undefined]);
  const [row, ...more] = list(x);
  assert.equal(more.length, 0);
  assert.deepEqual([row?.state, row?.undoUntil, row?.cardId], ['waiting', until, d().cardId]);
  assert.match(row?.title ?? '', /^Mail to .*mira/i);
  assert.ok(row?.text?.includes(WORDS));
  assert.match(row?.why ?? '', /signed/);
  assert.deepEqual(
    x.store.readTx(approvedForNoRun),
    [],
    'its run sends it, and nothing sends it without that',
  );

  assert.deepEqual(x.store.readTx(approvedForNoRun), [], 'only its run owns the pending send');
  await passes(x, UNDO_MS - 1);
  assert.equal(x.service.done.length, 0, 'not a moment before');
  await passes(x, 1);
  await w.over;
  assert.deepEqual([d().state, x.service.done.length, uses(x)], ['sent', 1, 1]);
  const [gone] = list(x);
  assert.deepEqual([gone?.state, gone?.undoUntil], ['confirmed', undefined]);
  await passes(x, HOUR);
  assert.equal(x.service.done.length, 1);
});

test('reply.undo: taken back it is the draft of the owner, and no bot sends it any more', async (t) => {
  const w = await byGrant(t);
  const { x, d, card } = w;
  await x.tap(d(), { action: 'undo', actionId: card().actionId ?? '' });
  await rest();
  assert.deepEqual(waiting(x, d()), ['needs_owner', 'draft_review']);
  assert.deepEqual([card().state, card().undoUntil], ['open', undefined]);
  await stays(w);
  assert.equal(codeOf(await again(x, d())), 'needs_approval');
  await stays(w);
  // The owner's own Send works as ever.
  await x.send(d());
  assert.deepEqual([d().state, x.service.done.length], ['sent', 1]);
});

const MEANWHILE: [what: string, happens: (w: Waits) => void][] = [
  [
    'its permission is taken back',
    ({ x }) => x.tx((t) => t.prepare("UPDATE grants SET state = 'revoked'").run([])),
  ],
  ['its account is paused', ({ x }) => account(x, 'paused = 1')],
  ['its account belongs to somebody else', ({ x }) => account(x, 'binding = binding + 1')],
];
for (const [what, happens] of MEANWHILE)
  test(`reply.changed: when ${what} in the undo time it does not go`, async (t) => {
    const w = await byGrant(t);
    happens(w);
    await stays(w);
  });

for (const [who, from] of [
  ['the other side writes again', 'mira@holt.example'],
  ['the owner has answered', null],
] as const)
  test(`reply.changed: when ${who} in the undo time it does not go`, async (t) => {
    const { x, thread, talk } = await withThread(t);
    const w = await waits(x, () => answer(x, thread));
    talk.messages.push({
      ...{ id: 'm2', from, at: x.clock.now() + 1, text: 'Never mind, it is here.' },
    });
    await stays(w);
  });

test('reply.kill: after a kill in the undo time it is an ordinary draft', async (t) => {
  const w = await byGrant(t);
  await w.x.crash();
  await rest();
  await stays(w);
});

test('reply.pause: a pause of everything takes it back, and going on sends nothing', async (t) => {
  const w = await byGrant(t);
  const { x } = w;
  await x.e.pause('owner');
  await passes(x);
  assert.equal(x.service.done.length, 0);
  await x.e.resume('owner');
  await stays(w);
});

test('reply.at_once: with no undo time it goes at once', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  signed(x, 'thing_setting', 'undo_seconds', 0);
  x.staysInUndo = true;
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([x.now(d).state, x.service.done.length], ['sent', 1]);
});

const NEWS = [
  'The kitchen is ready, so you can bring the boxes in tomorrow.',
  'Nobody has found the second key yet, so we look for it again today.',
  'Please leave the garden gate open, because the wood comes early.',
];
/**
 * No word of the owner began the run that asks for the message: theirs belongs to another one, which is over and passed
 * on what is wanted.
 */
const byItself = (x: OutboundTest, text: string): void =>
  x.writes(() => {
    x.tx((tx) => {
      const other = x.e.newId('run');
      tx.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at, ended_at)
         SELECT ?1, ?1, thread_id, 'primary', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, ?2, ?2
         FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1`,
      ).run([other, x.clock.now()]);
      tx.prepare(
        `UPDATE runs SET request_ref = 'msg:' || m.id
         FROM (SELECT id, run_id FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1) AS m WHERE runs.id = m.run_id`,
      ).run([]);
      tx.prepare("UPDATE messages SET run_id = ? WHERE role = 'owner'").run([other]);
    });
    return text;
  });
const says = async (x: OutboundTest, n: number, by: 'bot' | 'owner' = 'bot'): Promise<Draft> => {
  const text = NEWS[n] ?? assert.fail('there are no more');
  if (by === 'bot') byItself(x, text);
  else x.writes(text);
  return x.now(await x.draft({ ...IF_ALLOWED, brief: text }));
};
// A discard holds later mail to this person. An open draft competes with it.
// Let the owner send the held draft and finish its run before testing the next limit.
async function sentByOwner(x: OutboundTest, d: Draft): Promise<void> {
  await x.send(d);
  await soon(x, 'the reviewed mail is settled', () => waiting(x, d)[0] === 'succeeded');
  assert.equal(x.now(d).state, 'sent');
}
test('reply.count: by the rules alone so many go in a day and the next one says why it stays; tomorrow counts anew', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  signed(x, 'thing_setting', REPLIES_PER_DAY, 1);
  assert.equal((await says(x, 0)).state, 'sent');
  const second = await says(x, 1);
  assert.equal(second.state, 'open');
  assert.match(
    x.card(second).body.notSent ?? '',
    /By your rules no more messages go out today without being shown to you/,
  );
  assert.equal(x.service.done.length, 1);
  await sentByOwner(x, second);
  await x.wait(25 * HOUR);
  const third = await says(x, 2);
  assert.equal(third.state, 'sent', JSON.stringify(x.card(third).body));
  assert.equal(x.service.done.length, 3);
});
test('reply.owners: what the owner orders goes at any number, and takes nothing of what a bot may send by itself', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  signed(x, 'thing_setting', REPLIES_PER_DAY, 1);
  assert.equal((await says(x, 0, 'owner')).state, 'sent');
  assert.equal((await says(x, 1, 'owner')).state, 'sent');
  signed(x, 'thing_setting', REPLIES_PER_DAY, 0);
  assert.equal((await says(x, 2, 'owner')).state, 'sent', 'also when a bot may send nothing by itself');
});
test('reply.schedules: a schedule that the owner set up is held to no number, and one that a bot made for itself is', async (t) => {
  const x = await outboundStart(t);
  signed(x, 'thing_setting', REPLIES_PER_DAY, 0);
  const may = (provenance: string, authority: string | null): boolean => {
    const slug = `s-${provenance}-${authority ?? 'none'}`.replaceAll('_', '-');
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO automations (bot, slug, file_sha, version, approved_version, authority, enabled, priority, provenance,
             unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
           VALUES ('primary', ?, 'sha', 1, 1, ?, 1, 'normal', ?, 0, 0, 0, '[]', 'work', 0, 0, 1)`,
        )
        .run([slug, authority === null ? null : JSON.stringify({ by: authority }), provenance]),
    );
    const id = queueRun(x, { thread: x.thread(), automation: slug });
    const a = { tool: 'draft_message', operation: 'send', actionId: 'act_new' };
    return x.tx((tx) => {
      const c = { t: tx, a, now: x.clock.now(), run: x.run(id) } as unknown as Case;
      return isWithinReplies(c, isBegunByOwner);
    });
  };
  assert.deepEqual(
    [may('user', 'free'), may('template', 'free'), may('bot', 'signed'), may('bot', 'mandate')],
    [true, true, true, true],
  );
  assert.deepEqual([may('bot', 'free'), may('bot', 'full_access')], [false, false]);
});
test('reply.changed: a number that the owner lowers in the undo time counts for what waits', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  byItself(x, WORDS);
  everything(x);
  const w = await waits(x, () => x.mail(IF_ALLOWED));
  signed(x, 'thing_setting', REPLIES_PER_DAY, 0);
  await passes(x, HOUR);
  assert.deepEqual([w.d().state === 'sent', x.service.done.length], [false, 0]);
});
test('reply.off: zero shows every one first, and what the owner signed for by itself goes on', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  signed(x, 'thing_setting', REPLIES_PER_DAY, 0);
  const d = await says(x, 0);
  assert.equal(d.state, 'open');
  assert.match(
    x.card(d).body.notSent ?? '',
    /By your rules no more messages go out today without being shown to you/,
  );
  assert.equal(x.service.done.length, 0);
  await sentByOwner(x, d);
  x.grants(toMira);
  const next = await says(x, 1);
  assert.equal(next.state, 'sent', JSON.stringify(x.card(next).body));
  assert.deepEqual([x.service.done.length, uses(x)], [2, 1]);
});
test('reply.count: a number that the owner did not sign lets no more go than the usual one, and nonsense none', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  const planted = (value: Json): void =>
    x.tx((tx) => {
      tx.prepare("DELETE FROM policy_items WHERE key = 'send.replies_per_day'").run([]);
      putItem(tx, { kind: 'thing_setting', key: REPLIES_PER_DAY, value, signature: null, at: x.clock.now() });
    });
  planted('many');
  const none = await says(x, 0);
  assert.equal(none.state, 'open');
  assert.equal(x.service.done.length, 0);
  await sentByOwner(x, none);
  planted(200);
  assert.equal((await says(x, 1)).state, 'sent');
  assert.equal(x.service.done.length, 2);
});

test('activity.one_list: only what a device may see, and nothing private on the morning card', async (t) => {
  const w = await byGrant(t);
  const { x, d } = w;
  await passes(x);
  await w.over;
  const line = (): string[] => x.store.readTx((r) => morningLine(r, 'work', 0).map((i) => i.title));
  assert.equal(list(x, OTHER).length, 1);
  assert.deepEqual(line(), ['One thing was done for you without asking']);
  x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([DEVICE, d().threadId]));
  assert.deepEqual([list(x).length, list(x, OTHER).length, line()], [1, 0, []]);
});
test('activity.one_list: what the owner sent with a tap is not in it', async (t) => {
  const x = await outboundStart(t);
  await x.send(await x.mail());
  assert.equal(x.service.done.length, 1);
  assert.deepEqual(list(x), []);
});
