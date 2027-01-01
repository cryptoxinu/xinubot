import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { says } from '../kept/talk.ts';
import { until } from '../support/model-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  ASKS_AFTER,
  ASKS_TWICE,
  MINUTES as MOST_MINUTES,
  type Office,
  ORDER,
  OWNER,
  dialled,
  office,
} from './support/office.ts';

// R-697, R-703, R-708: a call that the owner orders whole in their open app is dialled without a sheet. A model reads their
// words, and here it is a script that says yes to whatever it is asked, or no: what is proven is what the code holds.

/** Five of them: less than an open app may rest. */
const MINUTES = 5 * 60_000;
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');

interface Lab extends Office {
  app: OpenApp;
  /** What the reader was shown of each call. */
  read: string[];
}
async function lab(
  t: TestContext,
  ordered: boolean | ((text: string) => boolean) = true,
  isReached = true,
): Promise<Lab> {
  const read: string[] = [];
  const reads = (seen: Seen): Turn => {
    const text = textOf(seen);
    const id = /id: (\S+) \(new\)/.exec(text)?.[1];
    if (id === undefined || !text.includes('"operation":"dial"')) return says('{}');
    read.push(text);
    // What has more or fewer fields than were asked for is no answer.
    const answer = {
      ordered: (typeof ordered === 'boolean' ? ordered : ordered(text)) ? 'yes' : 'no',
      is_set: text.includes(ASKS_TWICE),
      time: 'now',
      message: id,
      receivers: [],
    };
    return says(JSON.stringify(answer));
  };
  const x = await office(t, { reads });
  // Where they are reached is asked once, and no order says it.
  if (isReached) await x.answer(await x.sheet(), { kind: 'close' });
  const app = new OpenApp(x.d.phone, () => x.d.host.clock.now());
  await app.open();
  return { ...x, app, read };
}
const said =
  (app: OpenApp) =>
  (thread: string, text: string): Promise<JsonObject> =>
    app.say(thread, text);

test('call.ordered: what the owner orders whole in their open app is dialled once, without a signature', async (t) => {
  const x = await lab(t);
  const told = await x.orders({ by: said(x.app) });
  const { id, body } = await x.shows('over');
  dialled(x, 1);
  assert.match(told, /dialled now without a sheet/);
  assert.equal(body.outcome, 'done');
  const row = x.row(body.callId);
  const [message] = x.d.rows(
    "SELECT id FROM messages WHERE role = 'owner' AND thread_id = ? ORDER BY n DESC LIMIT 1",
    String(row['thread_id']),
  );
  assert.deepEqual(JSON.parse(String(row['authority'])), { order: message?.['id'] });
  // All that is said of the owner and may be agreed to was read against their words.
  for (const words of ['It is for two people.', 'Any time from six to eight.', 'may_agree_to', 'says_first'])
    assert.ok(x.read[0]?.includes(words), words);
  assert.equal(x.cards().filter((c) => c.id === id).length, 1);
});

test('call.ordered_once: one order calls once, and what comes after it takes the sheet', async (t) => {
  const x = await lab(t);
  await x.orders({ said: `${ORDER} ${ASKS_TWICE}`, by: said(x.app) });
  await x.shows('sheet');
  assert.equal(x.read.length, 2, 'each call is read by itself');
  const [, first] = x.cards();
  await x.shows('over', first?.id);
  dialled(x, 1);
  assert.equal(x.card().body.step, 'sheet');
});

test('call.not_ordered: more than the owner said, an app that proves nothing, and what is too long to be read take the sheet', async (t) => {
  const x = await lab(t, false);
  await x.orders({ by: said(x.app) });
  await x.shows('sheet');
  assert.equal(x.read.length, 1);
  dialled(x, 0);

  const yes = await lab(t);
  // The same words without the key of an open app.
  await yes.orders();
  await yes.shows('sheet');
  assert.equal(yes.read.length, 0);
  // Its end would not be seen by whoever reads it.
  const tells = Array.from({ length: 10 }, (_, i) => `${String(i)} ${'a table with a view '.repeat(9)}`);
  await yes.orders({ asks: { tells }, by: said(yes.app) });
  await yes.shows('sheet');
  assert.equal(yes.read.length, 0);
  dialled(yes, 0);
});

test('call.ordered_then_reached: the owner orders a call whole and says only then where they are reached, and it goes by itself', async (t) => {
  const x = await lab(t, true, false);
  await x.orders({ by: said(x.app) });
  const card = await x.shows('number');
  dialled(x, 0);
  assert.equal(x.read.length, 0, 'without their number there is no sheet to read');
  await x.answer(card, { kind: 'number', ...OWNER });
  await until('the code', () => x.line.codes.length === 1);
  await x.answer(card, { kind: 'code', code: x.line.codes[0]?.code ?? '' });
  const { body } = await x.shows('over', card.id);
  assert.equal(body.outcome, 'done');
  dialled(x, 1);
  assert.match(String(x.row(body.callId)['authority']), /"order":"msg_/);
});

test('call.ordered_then_spoken: whoever has said something since signs, as nobody else knows whether they still want it', async (t) => {
  const x = await lab(t, true, false);
  const thread = await x.d.thread();
  await x.orders({ thread, by: said(x.app) });
  const card = await x.shows('number');
  await x.hears(thread);
  await x.answer(card, { kind: 'number', ...OWNER });
  await until('the code', () => x.line.codes.length === 1);
  await x.answer(card, { kind: 'code', code: x.line.codes[0]?.code ?? '' });
  await x.shows('sheet', card.id);
  assert.equal(x.read.length, 0);
  dialled(x, 0);
});

test('call.ordered_clock_back: what they have said since counts as well after the clock was put back', async (t) => {
  const x = await lab(t, true, false);
  const thread = await x.d.thread();
  // No request may be older than the daemon.
  x.d.setClock(MINUTES);
  await x.orders({ thread, by: said(x.app) });
  const card = await x.shows('number');
  x.d.setClock(-MINUTES);
  await x.hears(thread);
  x.d.setClock(MINUTES);
  const [at] = x.d.rows(
    `SELECT (SELECT created_at FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC LIMIT 1) AS spoken,
       (SELECT created_at FROM calls) AS put_up`,
    thread,
  );
  assert.ok(Number(at?.['spoken']) < Number(at?.['put_up']), 'the clock was not put back');
  await x.answer(card, { kind: 'number', ...OWNER });
  await until('the code', () => x.line.codes.length === 1);
  await x.answer(card, { kind: 'code', code: x.line.codes[0]?.code ?? '' });
  await x.shows('sheet', card.id);
  assert.equal(x.read.length, 0);
  dialled(x, 0);
});

/** The owner has ordered a call, and it waits only for the code from their telephone. */
async function waits(x: Lab): Promise<{ thread: string; id: string; code: () => Promise<unknown> }> {
  const thread = await x.d.thread();
  await x.orders({ thread, by: said(x.app) });
  const card = await x.shows('number');
  await x.answer(card, { kind: 'number', ...OWNER });
  await until('the code', () => x.line.codes.length === 1);
  const code = (): Promise<unknown> => x.answer(card, { kind: 'code', code: x.line.codes[0]?.code ?? '' });
  return { thread, id: card.id, code };
}

test('call.ordered_then_prepared: what the owner writes while their order is looked up was read by nobody, and stops the call', async (t) => {
  const x = await lab(t);
  const thread = await x.d.thread();
  let hasSpoken = false;
  x.line.before = async (q) => {
    if (q !== 'lookUp' || hasSpoken) return;
    // Nothing is put up yet: the tool still looks the number up.
    assert.equal(x.d.rows('SELECT 1 FROM calls WHERE thread_id = ?', thread).length, 0);
    hasSpoken = true;
    await x.app.say(thread, ASKS_AFTER);
  };
  await x.orders({ thread, by: said(x.app) });
  assert.ok(hasSpoken, 'nothing was written in between');
  const [put] = x.d.rows(
    `SELECT json_extract(request, '$.heard') AS heard, (SELECT n FROM messages WHERE thread_id = calls.thread_id
       AND role = 'owner' ORDER BY n LIMIT 1) AS ordered FROM calls WHERE thread_id = ?`,
    thread,
  );
  assert.equal(put?.['heard'], put?.['ordered'], 'only the order itself had been read');
  const { body } = await x.shows('sheet');
  assert.deepEqual([x.row(body.callId)['state'], x.row(body.callId)['signed_at']], ['offered', null]);
  dialled(x, 0);
});

test('call.ordered_then_read: what the owner writes while their order is read counts before it is let through', async (t) => {
  const x = await lab(t, true, false);
  const { thread, id, code } = await waits(x);
  let hasSpoken = false;
  x.line.before = async (q) => {
    if (q !== 'service' || x.read.length === 0 || hasSpoken) return;
    hasSpoken = true;
    await x.app.say(thread, ASKS_AFTER);
  };
  await code();
  const held = (): unknown[] =>
    x.d.rows("SELECT state FROM reservations WHERE step_id LIKE 'call:%'").map((r) => r['state']);
  // Its money is held after they were read, and is given back where it does not go.
  await until('it is decided', () => held().length === 1 && !held().includes('held'));
  assert.ok(hasSpoken, 'nothing was written in between');
  assert.equal(x.read.length, 1);
  const { body } = await x.shows('sheet', id);
  assert.deepEqual([x.row(body.callId)['state'], x.row(body.callId)['signed_at']], ['offered', null]);
  dialled(x, 0);
});

test('call.ordered_then_taken_back: what the owner writes while the number is looked up once more stops the call', async (t) => {
  const x = await lab(t, true, false);
  const { thread, id, code } = await waits(x);
  let hasSpoken = false;
  x.line.before = async (q) => {
    if (q !== 'lookUp' || hasSpoken) return;
    if (x.d.rows("SELECT 1 FROM calls WHERE state = 'signed'").length === 0) return;
    hasSpoken = true;
    await x.app.say(thread, ASKS_AFTER);
  };
  await code();
  const { body } = await x.shows('over', id);
  assert.ok(hasSpoken, 'nothing was written in between');
  assert.equal(body.outcome, 'not_called');
  assert.match(body.said ?? '', /^You have written something since you ordered this call/);
  // The same call waits for a signature now.
  await until('a new sheet', () => x.cards().length === 2 && x.card().body.step === 'sheet');
  dialled(x, 0);
});

test('call.ordered_once_clock_back: one order calls once, also where the clock was put back before it was let through', async (t) => {
  const x = await lab(t);
  x.d.setClock(MINUTES);
  let isBack = false;
  x.line.before = (q) => {
    if (q !== 'lookUp' || isBack) return;
    isBack = true;
    x.d.setClock(-MINUTES);
  };
  const thread = await x.d.thread();
  await x.orders({ said: `${ORDER} ${ASKS_TWICE}`, thread, by: said(x.app) });
  await x.shows('sheet');
  assert.equal(x.read.length, 2, 'each call is read by itself');
  const [, first] = x.cards();
  const { body } = await x.shows('over', first?.id);
  const [order] = x.d.rows(
    "SELECT created_at FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n LIMIT 1",
    thread,
  );
  assert.ok(
    Number(x.row(body.callId)['signed_at']) < Number(order?.['created_at']),
    'the clock was not put back',
  );
  dialled(x, 1);
  assert.equal(x.card().body.step, 'sheet');
});

test('call.ordered_limits: a limit of the owner that is below the one on the sheet takes the sheet', async (t) => {
  const most = (text: string, words: RegExp): number => Number(words.exec(text)?.[1] ?? Infinity);
  // It reads as it was told to: only what it is shown can be above a limit.
  const isInside = (text: string): boolean => {
    const act = text.slice(text.indexOf('"operation":"dial"'));
    return (
      most(act, /may_cost\W+\$(\d+\.\d\d)/) <= most(text, /Spend \$(\d+\.\d\d) at most/) &&
      most(act, /may_last_minutes\W+(\d+)/) <= most(text, /Talk (\d+) minutes at most/)
    );
  };
  const x = await lab(t, isInside);
  for (const limit of ['Spend $0.10 at most.', 'Talk 3 minutes at most.']) {
    const before = x.cards().length;
    await x.orders({ said: `${limit} ${ORDER}`, by: said(x.app) });
    assert.equal(x.cards().length, before + 1);
    await x.shows('sheet');
    dialled(x, 0);
  }
  assert.equal(x.read.length, 2);
  for (const text of x.read) {
    assert.match(text, new RegExp(`may_last_minutes\\W+${String(MOST_MINUTES)}\\b`));
    assert.match(text, /may_cost\W+\$\d+\.\d\d/);
  }
  await x.orders({ said: `Spend $9.00 at most. Talk 9 minutes at most. ${ORDER}`, by: said(x.app) });
  await x.shows('over');
  dialled(x, 1);
});
