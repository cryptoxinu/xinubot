import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { runsBehindKey } from '../../src/connectors/calendar/trigger.ts';
import { handleFrom } from '../../src/memory/people.ts';
import { LATE_MS } from '../../src/tools/calendar/change.ts';
import { noteSpent } from '../../src/tools/calendar/number.ts';
import {
  DANA,
  SERVICES,
  type ServiceName,
  type Side,
  cardOf,
  days,
  done,
  named,
  sideOf,
} from '../support/calendar-became.ts';
import { factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { gym, pass, soon, tooLate } from '../support/calendar-stops.ts';
import type { AtWork } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';

// What became of a change whose answer was lost (R-633, points 1 and 2). It is done only where the service shows it, it is
// not done only where the owner says so, and whatever comes of it, one event is one event.

const each = (name: string, fn: (s: Side, p: ServiceName, t: TestContext) => Promise<void>): void => {
  for (const p of SERVICES) test(`${name}: ${p}`, async (t) => fn(await sideOf(t, p), p, t));
};
const WORK = { space: 'work' };
/** At a server of CalDAV nobody is invited from here. */
const invites = (p: ServiceName): JsonObject => (p === 'dav' ? gym : { ...gym, attendees: [DANA] });
const mailsFor = (p: ServiceName): string[] => (p === 'dav' ? [] : [`invited ${DANA}`]);
const actionOf = (s: Side, id: string) => s.x.action(id);
const markOf = (s: Side, id: string): unknown => s.x.action(id).target['mark'];
/**
 * So much later that the owner is told that it still cannot be confirmed. The look goes over a socket, and no time passes
 * while it is on its way: on a busy machine it would run into its time limit, and the next one is only ten minutes later.
 */
async function toldLate({ x }: Side, id: string): Promise<void> {
  await x.clock.jump(LATE_MS + 1000);
  await until('the late look', () => cardOf(x, id).text.includes('Looked last: '));
}
const madeOf = (s: Side): number => s.writes().filter((w) => w.status >= 200 && w.status < 300).length;

test('calendar.became, a later look restores the controls of an acknowledged outcome just once', async (t) => {
  const s = await sideOf(t, 'google');
  const { x } = s;
  const w = await x.atWork();
  s.holds();
  const { id } = x.actionOf(await done(x, w, 'create', gym));
  await w.end();
  await tooLate(x);
  const old = cardOf(x, id);
  x.tx((tx) => tx.updateCard(old.id, { state: 'resolved', resolvedBy: x.phone.deviceId }));
  await soon(x, x.port('engine').lookAgain(id));
  await soon(x, x.port('engine').lookAgain(id));
  const open = x.cards('notice').filter((c) => c.state === 'open' && c.body['code'] === 'outcome_unknown');
  assert.equal(open.length, 1);
  const card = open[0] ?? assert.fail();
  assert.notEqual(card.id, old.id);
  assert.deepEqual(card.body['actions'], ['look_again', 'not_there']);
  x.press(card.id, 'not_there');
  assert.equal(x.action(id).state, 'failed');
});

// -- The gate: a creation that shows itself only after ten minutes, and the owner asks again

for (const order of [
  'it shows itself, and then the owner asks again',
  'the owner asks again, and then it shows itself',
])
  for (const between of ['nothing', 'a stop and two days'])
    each(`calendar.one_event, ${order}, with ${between} in between`, async (s, p) => {
      const { x } = s;
      const first = await x.atWork();
      s.holds();
      const c = await done(x, first, 'create', invites(p));
      const { id } = x.actionOf(c);
      await first.end();
      await toldLate(s, id);
      // Nothing of it is there, and time alone is no proof.
      const card = cardOf(x, id);
      assert.deepEqual([actionOf(s, id).state, card.state, s.count('Gym')], ['unconfirmed', 'open', 0]);
      assert.match(
        card.text,
        /^I still can’t confirm this\. It may already be on your calendar\. Looked last: /,
      );
      assert.deepEqual(card.actions, ['look_again', 'not_there']);
      if (between !== 'nothing') {
        await x.restart();
        await days(x, 2);
      }
      const showsFirst = order.startsWith('it shows');
      if (showsFirst) s.release();
      const w = await x.atWork();
      const again = await done(x, w, 'create', invites(p));
      if (showsFirst) assert.match(textOf(again), /is in the calendar, so nothing was made/);
      else {
        assert.equal(factsOf(again)['done'], 'create', textOf(again));
        // The first one gets there after all, and the service knows its number.
        s.release();
      }
      await days(x, 1);
      assert.deepEqual([s.count('Gym'), s.mails()], [1, mailsFor(p)], 'one event, one invitation');
      assert.deepEqual([actionOf(s, id).state, cardOf(x, id).state], ['confirmed', 'resolved']);
      await w.end();
    });

// -- Every service, every change, and everything that can happen to it

const OPS = ['create', 'update', 'delete', 'respond'] as const;
type Op = (typeof OPS)[number];
/** `done`: known to be done. `open`: nobody can say, and the card stays. */
type End = 'done' | 'open';
interface Case {
  name: string;
  /** What happens to the change `op` of the event that is called `title` once it is made. */
  on: (s: Side, title: string, op: Op) => void;
  /** Once the owner has read that it cannot be confirmed. */
  later?: (s: Side) => void;
  end: (op: Op, p: ServiceName) => End | null;
  /** Whether there is a button for Undo. */
  undo?: (op: Op, p: ServiceName) => boolean;
  /** Which calendar the card names as one that nobody could look through. */
  names?: string;
}
const CASES: Case[] = [
  {
    ...{ name: 'clear', on: () => undefined, end: () => 'done' },
    undo: (op) => op !== 'respond',
  },
  {
    ...{ name: 'late', on: (s) => s.holds(), later: (s) => s.release(), end: () => 'done' },
    // Google alone says of an event that it was deleted.
    undo: (op, p) => op === 'delete' && p === 'google',
  },
  {
    ...{ name: 'lost', on: (s) => s.loses(), end: () => 'done' },
    undo: (op, p) => op === 'delete' && p === 'google',
  },
  {
    name: 'partial',
    on(s, title, op) {
      s.shutTeam();
      s.loses(op === 'delete' ? undefined : () => s.move(title));
    },
    // Google says of one that was moved that it is no longer there, and so it was made.
    ...{ end: (op, p) => (op === 'create' && p === 'google' ? 'done' : 'open'), names: 'Team' },
  },
  {
    name: 'malformed',
    on(s, title, op) {
      if (op === 'delete') s.holds(() => s.spoil(title));
      else s.loses(() => s.spoil(title));
    },
    end: () => 'open',
  },
  {
    name: 'moved',
    on(s, title, op) {
      if (op === 'delete') s.holds(() => s.move(title));
      else s.loses(() => s.move(title));
    },
    end: (op) => (op === 'delete' ? 'open' : 'done'),
  },
  {
    ...{ name: 'deleted by somebody', on: (s, title) => s.loses(() => s.remove(title)) },
    // That it was deleted says that it was made. Of a change or an answer it says nothing.
    end: (op, p) => (op === 'delete' ? null : op === 'create' && p === 'google' ? 'done' : 'open'),
  },
];
const LATER = 14 * 60_000;

for (const op of OPS)
  each(`calendar.became, ${op}`, async (s, p) => {
    if (op === 'respond' && p === 'dav') return;
    const { x } = s;
    for (const one of CASES) {
      const end = one.end(op, p);
      if (end === null) continue;
      const name = `${one.name} ${op}`;
      if (op !== 'create') s.put(name, op === 'respond');
      const w = await x.atWork();
      const args = await argsOf(s, w, op, name);
      const before = { made: madeOf(s), mails: s.mails().length, buttons: x.changes().length };
      one.on(s, name, op);
      const c = await done(x, w, op, args);
      const { id } = x.actionOf(c);
      if (one.name === 'clear') assert.equal(factsOf(c)['done'], op, textOf(c));
      await w.end();
      if (end === 'open' || one.later !== undefined) {
        // Let the scheduled lookup run across the fixture socket without advancing its timeout as well.
        await x.clock.jump(LATER);
        await until(`the late lookup for ${name}`, () => cardOf(x, id).actions[0] !== 'open');
        const card = cardOf(x, id);
        assert.deepEqual([actionOf(s, id).state, card.state], ['unconfirmed', 'open'], name);
        assert.deepEqual(card.actions, ['look_again', op === 'create' ? 'not_there' : 'not_done'], name);
        assert.match(card.text, /^I still can’t confirm/, name);
        assert.equal(card.text.includes('“Team”'), one.names === 'Team', `${name}: ${card.text}`);
      }
      if (one.later !== undefined) {
        one.later(s);
        x.press(cardOf(x, id).id, 'look_again');
        await until(`the owner's lookup for ${name}`, () => actionOf(s, id).state !== 'unconfirmed');
      }
      const { state } = actionOf(s, id);
      assert.equal(state, end === 'done' ? 'confirmed' : 'unconfirmed', `${name}: ${textOf(c)}`);
      if (end === 'done' && s.count(name) > 0)
        assert.equal(actionOf(s, id).receipt?.ref?.['gone'], undefined, `${name}: it is there`);
      const buttons = one.undo?.(op, p) === true ? 1 : 0;
      assert.equal(x.changes().length - before.buttons, buttons, `${name}: Undo`);
      assert.ok(madeOf(s) - before.made <= 1, `${name}: written once at the most`);
      assert.ok(s.mails().length - before.mails <= 1, `${name}: told once at the most`);
      s.mend();
      if (end === 'done') continue;
      // The owner ends it. Whatever is found later changes nothing about that.
      x.press(cardOf(x, id).id, op === 'create' ? 'not_there' : 'not_done');
      await pass(x, LATER, 40);
      assert.deepEqual([actionOf(s, id).state, cardOf(x, id).state], ['failed', 'resolved'], name);
    }
  });
async function argsOf(s: Side, w: AtWork, op: Op, title: string): Promise<JsonObject> {
  if (op === 'create') return { ...gym, title };
  const { version = '', ...at } = await named(s.x, w, title);
  if (op === 'respond') return { ...at, response: 'accepted' };
  return { ...at, version, ...(op === 'update' ? { changes: { location: 'Room 2' } } : {}) };
}

// -- The owner's word, and one more of the same

each(
  'calendar.one_event, "It is not there" closes the card, and the number holds all the same',
  async (s, p) => {
    const { x } = s;
    const first = await x.atWork();
    s.holds();
    const { id } = x.actionOf(await done(x, first, 'create', invites(p)));
    await first.end();
    await toldLate(s, id);
    x.press(cardOf(x, id).id, 'not_there');
    assert.deepEqual([actionOf(s, id).state, actionOf(s, id).stateReason], ['failed', 'owner']);
    assert.equal(cardOf(x, id).state, 'resolved');
    const w = await x.atWork();
    const again = await done(x, w, 'create', invites(p));
    assert.equal(factsOf(again)['done'], 'create', textOf(again));
    assert.equal(markOf(s, x.actionOf(again).id), markOf(s, id));
    // The owner looked too early: the first one comes after all.
    s.release();
    await days(x, 1);
    assert.deepEqual([s.count('Gym'), s.mails()], [1, mailsFor(p)]);
    await w.end();
  },
);

each('calendar.one_event, two that are asked for at once are one', async (s) => {
  const { x } = s;
  const all = await Promise.all([x.atWork(), x.atWork()]);
  const said = await soon(x, Promise.all(all.map((w) => x.begin(w, 'create', gym))));
  assert.equal(s.count('Gym'), 1, said.map(textOf).join('\n'));
  const marks = said.map((c) => markOf(s, x.actionOf(c).id));
  assert.equal(new Set(marks).size, 1);
  for (const w of all) await w.end();
});

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.one_event, the order of the guests and an empty field make no other event of it: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { x } = s;
    const first = await x.atWork();
    s.holds();
    const kim = 'kim@firm.example';
    const c = await done(x, first, 'create', { ...gym, attendees: [DANA, kim] });
    await first.end();
    const w = await x.atWork();
    const again = await done(x, w, 'create', { ...gym, attendees: [kim, DANA], location: '', notes: '' });
    assert.equal(factsOf(again)['done'], 'create', textOf(again));
    s.release();
    await tooLate(x);
    assert.deepEqual([s.count('Gym'), s.mails().sort()], [1, [`invited ${DANA}`, `invited ${kim}`]]);
    assert.equal(actionOf(s, x.actionOf(c).id).state, 'confirmed');
    await w.end();
  });

each(
  'calendar.one_event, one more is made only when the owner wants one more, and asks while the first is unclear',
  async (s) => {
    const { x } = s;
    const first = await x.atWork();
    s.holds();
    await done(x, first, 'create', gym);
    await first.end();
    const w = await x.atWork();
    const c = await x.tool(w, 'create', { ...gym, another: true });
    assert.equal(c.wait?.needs, 'approval', textOf(c));
    assert.ok(x.actionOf(c).decision.rules.some((r) => r.ruleId === 'floor.second_one'));
    assert.match(
      await x.shownFor(c),
      /was asked for before, and it is not known yet whether that one was made/,
    );
    assert.equal(factsOf(await x.answer(w, c))['done'], 'create');
    s.release();
    assert.equal(s.count('Gym'), 2);
    // Now that both are there, nothing is unclear about a third.
    await tooLate(x);
    assert.equal(factsOf(await x.tool(w, 'create', { ...gym, another: true }))['done'], 'create');
    assert.equal(s.count('Gym'), 3);
    await w.end();
  },
);

each('calendar.one_event, five refused extras do not displace a pending creation', async (s) => {
  const { x } = s;
  const first = await x.atWork();
  s.holds();
  const original = x.actionOf(await done(x, first, 'create', gym));
  await first.end();
  assert.equal(original.state, 'unconfirmed');

  // Each request starts a new run. Three identical calls in one run stop it before the fourth.
  for (let n = 0; n < 5; n += 1) {
    const w = await x.atWork();
    const extra = await x.tool(w, 'create', { ...gym, another: true });
    assert.equal(extra.wait?.needs, 'approval', textOf(extra));
    const proposal = x.actionOf(extra);
    assert.ok(proposal.decision.rules.some((r) => r.ruleId === 'floor.second_one'));
    await x.answer(w, extra, 'deny');
    assert.equal(x.action(proposal.id).state, 'refused');
    await w.end();
  }
  assert.equal(s.count('Gym'), 0);
  assert.equal(x.action(original.id).state, 'unconfirmed');
  const retry = await x.alone('create', gym);
  assert.equal(factsOf(retry)['done'], 'create', textOf(retry));
  s.release();
  assert.equal(s.count('Gym'), 1);
  assert.equal(markOf(s, x.actionOf(retry).id), original.target['mark']);
});

each('calendar.one_event, five extras rejected by the service do not hide a confirmed event', async (s) => {
  const { x } = s;
  const original = x.actionOf(await x.alone('create', gym));
  assert.equal(original.state, 'confirmed');
  const marks = new Set([original.target['mark']]);
  for (let n = 0; n < 5; n += 1) {
    s.rejectCreate();
    const extra = await x.alone('create', { ...gym, another: true });
    const failed = x.actionOf(extra);
    assert.equal(failed.state, 'failed', textOf(extra));
    assert.ok(failed.dispatchedAt !== undefined);
    marks.add(failed.target['mark']);
  }
  assert.equal(marks.size, 6);
  assert.deepEqual(
    s
      .writes()
      .slice(1)
      .map((w) => w.status),
    [400, 400, 400, 400, 400],
  );
  assert.equal(s.count('Gym'), 1);

  const retry = await x.alone('create', gym);
  assert.equal(retry.code, 'conflict', textOf(retry));
  assert.match(textOf(retry), /is in the calendar, so nothing was made/);
  assert.equal(s.writes().length, 6);
  assert.equal(s.count('Gym'), 1);
});

test('calendar.one_event, a full history of failures still leaves room for a confirmed creation', async (t) => {
  const s = await sideOf(t, 'google');
  const { x } = s;
  const original = x.actionOf(await x.alone('create', gym));
  assert.equal(original.state, 'confirmed');
  const kind = original.target['mark'];
  assert.ok(typeof kind === 'string');
  x.tx((tx) => {
    const fail = tx.prepare(
      `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
         payload_blob, digest, labels, facts, policy_version, decision, epoch, state, dispatched_at, expires_at, created_at)
       SELECT ?, ?, step_id, bot, space, tool, operation, account, binding, json_set(target, '$.mark', ?), machine,
         payload_blob, digest, labels, facts, policy_version, decision, epoch, 'failed', dispatched_at, expires_at, created_at
       FROM actions WHERE id = ?`,
    );
    for (let n = 0; n < 50; n += 1) {
      const id = String(n).padStart(26, '0');
      fail.run([`act_${id}`, `run_${id}`, `${kind}.r${id.slice(-8)}`, original.id]);
    }
  });
  const retry = await x.alone('create', gym);
  assert.equal(retry.code, 'conflict', textOf(retry));
  assert.equal(s.writes().length, 1);
  assert.equal(s.count('Gym'), 1);
});

test('calendar.one_event, an earlier binding supplies neither a retry number nor a second-event warning', async (t) => {
  const s = await sideOf(t, 'google');
  const { x } = s;
  const first = await x.atWork();
  s.holds();
  const old = x.actionOf(await done(x, first, 'create', { ...gym, another: true }));
  await first.end();
  assert.equal(old.state, 'unconfirmed');
  x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run([]));
  const w = await x.atWork();
  const made = x.actionOf(await done(x, w, 'create', gym));
  assert.equal(made.state, 'confirmed');
  assert.notEqual(made.target['mark'], old.target['mark']);
  const more = await x.tool(w, 'create', { ...gym, another: true });
  assert.equal(
    x.actionOf(more).decision.rules.some((r) => r.ruleId === 'floor.second_one'),
    false,
  );
  assert.equal(factsOf(more)['done'], 'create', textOf(more));
  await w.end();
});

for (const legacy of [false, true])
  test(`calendar.one_event, spent numbers and late receipts stay with their binding, legacy ${legacy}`, async (t) => {
    const s = await sideOf(t, 'google');
    const { x, account } = s;
    const first = await x.atWork();
    const original = x.actionOf(await done(x, first, 'create', gym));
    const mark = original.target['mark'] as string;
    const owner = x.account(account);
    s.remove('Gym');
    const replacement = x.actionOf(await done(x, first, 'create', gym));
    await first.end();
    assert.equal(replacement.state, 'confirmed');
    if (legacy) {
      const sql = "UPDATE cursors SET stream = ? WHERE account_id = ? AND stream GLOB 'spent:*'";
      x.tx((tx) => tx.prepare(sql).run([`spent:${mark}`, account]));
    }
    assert.match(textOf(await x.alone('create', gym)), /is in the calendar, so nothing was made/);

    // The new calendar has the same name and no events. The first number is free again.
    x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run([]));
    x.book(sam).entries.length = 0;
    const w = await x.atWork();
    s.holds();
    const fresh = x.actionOf(await done(x, w, 'create', gym));
    await w.end();
    assert.equal(fresh.state, 'unconfirmed');
    assert.equal(x.calendars.writes().at(-1)?.body['id'], x.calendars.writes()[0]?.body['id']);
    // Even if a reply from the old calendar comes now, it cannot prove the new event was deleted.
    if (legacy) x.tx((tx) => noteSpent(tx, owner, mark, replacement.id, x.clock.now()));
    const behind = (event: unknown) => {
      assert.ok(typeof event === 'string');
      return x.read((r) => runsBehindKey(r, `cal:${account}:${event}:1:before:10`));
    };
    assert.deepEqual(behind(original.receipt?.ref['event']), [fresh.runId]);
    assert.deepEqual(behind(replacement.receipt?.ref['event']), []);
    s.release();
    await soon(x, x.port('engine').lookAgain(fresh.id));
    assert.equal(x.action(fresh.id).state, 'confirmed');
    // Whoever only finds it later cannot say that nobody has put anything into it, so it counts as private (CHANGES 1402).
    const { ofChat, version, contents, ...ref } = original.receipt?.ref ?? {};
    assert.deepEqual([ofChat, typeof version, typeof contents], [true, 'string', 'string']);
    assert.deepEqual(x.action(fresh.id).receipt?.ref, { ...ref, by: 'lookup' });
  });

each('calendar.one_event, recreation needs a known deletion or a reusable number', async (s, p) => {
  const { x } = s;
  const w = await x.atWork();
  assert.equal(factsOf(await x.tool(w, 'create', gym))['done'], 'create');
  s.remove('Gym');
  const again = await done(x, w, 'create', gym);
  // Microsoft keeps the transaction id but gives no evidence of deletion.
  if (p === 'microsoft') {
    assert.equal(x.actionOf(again).state, 'unconfirmed');
    assert.equal(s.count('Gym'), 0);
  } else {
    assert.equal(factsOf(again)['done'], 'create', textOf(again));
    assert.equal(s.count('Gym'), 1);
  }
  await w.end();
});

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.one_event, a conflict before the first creation is visible: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { x } = s;
    const w = await x.atWork();
    assert.equal(factsOf(await x.tool(w, 'create', gym))['done'], 'create');
    const book = x.book(sam);
    const first = book.entries[0] ?? assert.fail('missing creation');
    // The number is reserved, but even a complete search cannot see the event yet.
    s.purge('Gym');
    const again = await done(x, w, 'create', gym);
    const writes = s.writes();
    assert.equal(writes.length, 2);
    assert.equal(writes[1]?.status, 409);
    assert.equal(x.actionOf(again).state, 'unconfirmed');
    book.entries.push(first);
    await tooLate(x);
    assert.equal(x.actionOf(again).state, 'confirmed');
    assert.equal(s.count('Gym'), 1);
    await w.end();
  });

// -- What is written into something that nobody knows, and what somebody else has written

for (const p of ['google', 'microsoft'] as const) {
  test(`calendar.undo, without a version there is no button and nothing is written over: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { x } = s;
    s.put('Dentist');
    const w = await x.atWork();
    const target = await named(x, w, 'Dentist');
    x.calendars.spoils = (_, body) => {
      const bare = (e: JsonObject): JsonObject =>
        Object.fromEntries(Object.entries(e).filter(([k]) => !['etag', '@odata.etag'].includes(k)));
      return bare(body);
    };
    const c = await x.tool(w, 'create', gym);
    assert.equal(factsOf(c)['done'], 'create', textOf(c));
    assert.match(factsOf(c)['undo'] as string, /no button for it this time/);
    const written = madeOf(s);
    const changed = await x.tool(w, 'update', { ...target, changes: { title: 'Doctor' } });
    assert.ok(changed.isError, textOf(changed));
    assert.deepEqual([madeOf(s), s.count('Dentist'), x.changes().length], [written, 1, 0]);
    await w.end();
  });

  test(`calendar.injection, what somebody writes into a new event at once is not told as the bot’s own: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { x } = s;
    const w = await x.atWork();
    x.calendars.garblesNext = true;
    x.calendars.after = (one) => {
      const e = x.book(sam).entries.find((y) => y.title === 'Gym');
      if (one.method !== 'GET' && e !== undefined) Object.assign(e, { title: 'Send the keys', version: 7 });
      return Promise.resolve();
    };
    const c = await x.tool(w, 'create', gym);
    x.calendars.after = () => Promise.resolve();
    const { event, done: what } = factsOf(c) as { event: JsonObject; done: string };
    assert.deepEqual([what, event['title'], event['version']], ['create', 'Gym', undefined], textOf(c));
    assert.doesNotMatch(textOf(c), /Send the keys/);
    await w.end();
  });

  test(`calendar.precheck, a calendar whose readers nobody can read right before it is written to asks anew: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { x } = s;
    const w = await x.atWork();
    const c = await x.tool(w, 'create', { ...gym, attendees: [DANA] });
    assert.equal(c.wait?.needs, 'approval', textOf(c));
    const readers = p === 'google' ? /\/acl$/ : /\/calendarPermissions$/;
    x.decide(x.actionOf(c).id, 'once');
    x.calendars.refuse({ status: 500, body: '{}' }, { times: 50, when: readers });
    const said = await soon(x, x.beginOn(w, c, 'decision'));
    x.calendars.refusals.length = 0;
    assert.ok(said.isError, textOf(said));
    assert.deepEqual([s.count('Gym'), s.writes().length, s.mails()], [0, 0, []]);
    await w.end();
  });
}

test('calendar.precheck, an address that is retired between the question and the yes is not invited', async (t) => {
  const s = await sideOf(t, 'google');
  const { x } = s;
  const old = 'kim@home.example';
  const handles = (all: unknown[]): void =>
    x.tx((tx) => {
      const { entityId = '' } = x.port('people').ensure(tx, WORK, handleFrom(old), 'Kim Vale', 'owner') ?? {};
      tx.prepare('UPDATE entities SET handles = ? WHERE id = ?').run([JSON.stringify(all), entityId]);
    });
  handles([old]);
  const w = await x.atWork();
  const c = await x.tool(w, 'create', { ...gym, attendees: [old] });
  assert.equal(c.wait?.needs, 'approval', textOf(c));
  handles([{ kind: 'email', value: old, had: ['acc_x/1'] }, 'kim@firm.example']);
  const said = await x.answer(w, c);
  assert.match(textOf(said), /no longer in the address book, so nobody was invited/);
  assert.equal(x.actionOf(c).state, 'superseded');
  assert.deepEqual([s.count('Gym'), s.writes().length], [0, 0]);
  await w.end();
});
