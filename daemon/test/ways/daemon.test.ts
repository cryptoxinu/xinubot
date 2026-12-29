import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, WaysAnswer } from '@xinu/proto';
import { endQuestions } from '../../src/gateway/asked.ts';
import { NONE } from '../../src/tools/labels.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const ZONE = 'Europe/Vienna';
const day = (n: number): string =>
  Temporal.Now.zonedDateTimeISO(ZONE).toPlainDate().add({ days: n }).toString();
const DANA = 'dana@firm.example';
const creates = (more: JsonObject): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: {
          ...{ op: 'call', name: 'calendar', operation: 'create' },
          args: { title: 'Offer', ...more },
        },
      },
    },
    { stop: 'tool_calls' },
  ],
});
const invites = (at: string): Turn => creates({ start: { at }, attendees: [DANA] });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const NOT_ORDERED = JSON.stringify({ ordered: false });
const TITLE = 'How the owner decides:';

async function played(t: TestContext) {
  const next: Turn[] = [];
  /** Whether a message of theirs is the order for it already is another question to the model. Here it never is. */
  const isOrdered = (seen: Parameters<typeof textOf>[0]): boolean => textOf(seen).includes('<owner_said>');
  const x = await calendarDaemon(t, (seen) => (isOrdered(seen) ? says(NOT_ORDERED) : next.shift()), {
    zone: ZONE,
  });
  const { d } = x;
  const path = '/ways?space=personal';
  const opened = await d.phone.raw('GET', path);
  assert.equal(opened.status, 200, 'The paired phone can open GET /ways');
  assert.ok(opened.signed);
  const latest = (): string => d.lines.slice(-8).join('');
  const page = async (): Promise<WaysAnswer> => (await d.phone.call('GET', path)) as unknown as WaysAnswer;
  const act = (body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/ways', { space: 'personal', ...body });
  /** The bot proposes a meeting, and the owner signs the card or puts it away. */
  const proposed = async (at: string, isYes: boolean): Promise<void> => {
    next.push(invites(at), says('Good.'));
    assert.equal(await d.ask(await d.thread(), 'Invite Dana for the offer.'), 'needs_owner', latest());
    if (isYes) {
      assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', latest());
      return;
    }
    const [a] = d.rows("SELECT id, run_id FROM actions WHERE state = 'proposed'");
    await d.phone.change('POST', `/actions/${String(a?.['id'])}/decision`, { decision: 'deny' });
    assert.equal(await d.settled(String(a?.['run_id']), 'needs_owner'), 'succeeded', latest());
  };
  /** What the model reads beside a message. */
  const told = async (threadId: string, words: string): Promise<string> => {
    next.push(says('Fine.'));
    assert.equal(await d.ask(threadId, words), 'succeeded', latest());
    return textOf(d.script.seen.at(-1));
  };
  return { ...x, next, latest, page, act, proposed, told };
}

test('daemon.ways: what the owner declines and signs reaches the next run, with its reason, and gives no right', async (t) => {
  const x = await played(t);
  const { d } = x;
  await x.calendar('google', sam);
  assert.deepEqual((await x.page()).ways, []);
  for (let i = 0; i < 4; i += 1) await x.proposed(`${day(3 + i)}T08:00`, false);
  await x.proposed(`${day(3)}T11:00`, true);

  const rule = /They take no meetings before 08:30\. \(all 4 times, last on /;
  const thread = await d.thread();
  const heard = await x.told(thread, 'Find a time for a meeting with Dana next week.');
  assert.ok(heard.includes(TITLE), heard.slice(-3000));
  assert.match(heard, rule);
  assert.match(await x.told(thread, 'Why did you do it this way?'), /this is what you were given then/);

  // A card comes all the same, at a time that they always take.
  await x.proposed(`${day(4)}T11:00`, true);

  const { ways } = await x.page();
  const start = ways.find((w) => w.key === 'start') ?? assert.fail(JSON.stringify(ways));
  assert.deepEqual(
    [start.text, start.area, start.removed],
    ['You take no meetings before 08:30.', 'scheduling', false],
  );
  await x.act({ act: 'remove', key: 'start' });
  assert.equal((await x.page()).ways.find((w) => w.key === 'start')?.removed, true);
  assert.doesNotMatch(await x.told(await d.thread(), 'Find a time for a meeting.'), /08:30/);
  await x.act({ act: 'correct', key: 'start', text: 'I take no meetings before 9 unless a customer asks' });
  assert.match(
    await x.told(await d.thread(), 'Find a time for a meeting.'),
    /They said: “I take no meetings before 9 unless a customer asks”/,
  );
  await x.act({ act: 'area', area: 'scheduling', on: false });
  assert.deepEqual((await x.page()).off, ['scheduling']);
  const again = async (): Promise<string> => x.told(await d.thread(), 'Find a time for a meeting.');
  const words = 'unless a customer asks';
  assert.ok(!(await again()).includes(words), 'neither here nor among what is recalled');
  await x.act({ act: 'area', area: 'scheduling', on: true });
  assert.ok((await again()).includes(words));
  await x.act({ act: 'remove', key: 'start' });
  assert.ok(!(await again()).includes(words), 'what was removed is not recalled either');
  await x.act({ act: 'restore', key: 'start' });
  await x.act({ act: 'correct', key: 'start', text: 'I take no meetings before 9 unless a customer asks' });
  assert.ok((await again()).includes(words), 'said again, it holds again');
  await x.act({ act: 'area', area: 'tone', on: false });
  await x.act({ act: 'clear' });
  const { ways: none, off } = await x.page();
  assert.deepEqual([none, off], [[], ['tone']]);
  const bare = await again();
  assert.ok(!bare.includes(words) && !bare.includes(TITLE), 'nothing is left of it');
  // A press on Undo is an act of theirs as well. What invites nobody is done without a card, and can be undone.
  x.next.push(creates({ start: { at: `${day(5)}T15:00` } }), says('It is in.'));
  assert.equal(await d.ask(await d.thread(), 'Keep an hour for the offer.'), 'succeeded', x.latest());
  const [notice] = d.rows(
    "SELECT id, action_id FROM cards WHERE body ->> 'code' = 'calendar_changed' AND state = 'open'",
  );
  await d.phone.change('POST', `/cards/${String(notice?.['id'])}/answer`, { answer: { action: 'undo' } });
  assert.notEqual(notice?.['action_id'], null);
  assert.deepEqual(
    d.rows('SELECT ref, kind FROM way_presses').map((p) => [p['ref'], p['kind']]),
    [[notice?.['id'], 'undo']],
  );
  // A risk that they know can be taken away, and not be put in other words.
  d.store.tx((tx) => {
    d.host.port('memoryService').writeIn(tx, {
      ...{
        kind: 'preference',
        scope: 'space:personal',
        space: 'personal',
        subject: 'owner',
        origin: 'owner',
      },
      ...{ predicate: 'way/risk:seen.post_a_list', value: 'Others can see it, and I know it: post a list' },
      ...{ validFrom: Date.now(), labels: NONE, sensitive: false, knownTo: null, knownBy: 'rule' },
      ...{ unsure: false, source: 'op:x:1' },
    });
  });
  const risks = async () => (await x.page()).ways.filter((w) => w.key.startsWith('risk:')).map((w) => w.key);
  const [risk] = await risks();
  assert.equal(risk, 'risk:seen.post_a_list');
  await assert.rejects(x.act({ act: 'correct', key: risk, text: 'x' }), { code: 'invalid_argument' });
  await x.act({ act: 'remove', key: risk });
  assert.deepEqual(await risks(), []);
  // The other space knows nothing of all this, and a space that is not there is not there.
  await assert.rejects(d.phone.call('GET', '/ways?space=nowhere'), { code: 'not_found' });
  await assert.rejects(x.act({ act: 'correct', key: 'health', text: 'x' }), { code: 'invalid_argument' });
});

test('daemon.ways_cleared: a question keeps its time and ends with its talk', async (t) => {
  const x = await played(t);
  const { d } = x;
  const threadId = await d.thread();
  await x.act({ act: 'talk', threadId });
  const [asked] = d.rows(`SELECT c.id, c.created_at AS shown, x.created_at AS asked,
      x.position ->> '$.asks' AS digest, x.position ->> '$.step' AS step, x.position ->> '$.space' AS space
      FROM cards c JOIN cursors x ON x.stream = 'card:' || c.id
      WHERE c.state = 'open' AND x.account_id = 'question:way_talk'`);
  assert.ok(asked);
  assert.equal(asked['asked'], asked['shown']);
  assert.deepEqual([asked['step'], asked['space']], [0, 'personal']);
  assert.equal(typeof asked['digest'], 'string');
  await x.act({ act: 'clear' });
  d.store.tx((tx) => endQuestions(tx));
  assert.equal(
    d.rows('SELECT state FROM cards WHERE id = ?', String(asked['id']))[0]?.['state'],
    'superseded',
  );
  await x.act({ act: 'talk', threadId });
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'").length, 1);
});

test('daemon.ways_killed: the first talk goes on after a kill, and no answer is kept twice', async (t) => {
  const x = await played(t);
  const { d } = x;
  const threadId = await d.thread();
  const begun = await x.act({ act: 'talk', threadId });
  assert.deepEqual([begun['talk'], begun['threadId']], ['open', threadId]);
  const open = () => d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  await d.phone.answer(String(open()[0]?.['id']), { option: 'I take no meetings before 09:00' });
  const second = String(open()[0]?.['id']);
  const child = await x.asProcess();
  await d.phone.answer(second, { text: 'Never after five' });
  child.child.kill('SIGKILL');
  await child.ended;
  await assert.rejects(d.phone.answer(second, { text: 'Never after five' }));
  const again = await x.asProcess();
  const { talk, ways } = await x.page();
  assert.equal(talk, 'open');
  assert.deepEqual(ways.map((w) => w.text).toSorted(), [
    'How late a meeting may begin: Never after five',
    'I take no meetings before 09:00',
  ]);
  again.child.kill('SIGKILL');
  await again.ended;
  assert.equal(open().length, 1);
  assert.equal(d.rows("SELECT id FROM facts WHERE predicate LIKE 'way/%' AND valid_to IS NULL").length, 2);
});
