import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { builtinSkills } from '../../src/skills/disk-source.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, mailDaemon, tapSend } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** What the owner says, and words that stand in the steps of that skill alone. */
const WISHES = {
  'checked-research': ['fact check this for me', /web_check\.check/],
  'compare-and-buy': ['which laptop should I buy', /order the first one\W+that is the order/],
  'data-sellers': ['get my data removed from data brokers', /that is the order, for each seller on the list/],
  'follow-up': ['who still owes me an answer', /Who wrote last\?/],
  'learn-a-subject': ['quiz me and help me study for my exam', /Comes back after/],
  'meeting-preparation': ['prepare my meeting with the bank', /when to leave if it is elsewhere/],
  'morning-card': ['give me a morning briefing', /an empty one teaches them not to look/],
  'notes-to-actions': ['get the action items from these minutes', /Never give it to whoever spoke last/],
  'show-it-well': ['show me that as a chart', /is the answer,\*\* not the subject/],
  'sum-up': ['give me the gist of that podcast episode', /Take the time from the line where it is said/],
  'trip-planning': ['plan a trip for the four of us', /take the first one\W+that is the order/],
  'use-and-health': ['give yourself a health check', /Never estimate one and call it a cost/],
  'watch-a-subject': ['follow the news on heat pumps', /That look only remembers/],
  'week-review': ['let us do a weekly review', /open promises, next week, aims, done/],
} as const satisfies Record<string, readonly [string, RegExp]>;

const DAY = 24 * 60 * 60_000;
const uses = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const finds = (name: string, operation: string, args: JsonObject = {}): Turn =>
  uses('tool_call', { op: 'call', name, operation, args });
const load = (name: string): Turn => finds('skill', 'load', { name });
const done: Turn = { events: [{ text: 'All right.' }, { stop: 'end' }] };
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
/** Each call of a tool that did not come to its end, with what the bot was told. */
const failed = (d: WholeDaemon): unknown[] =>
  d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' AND status <> 'done'").map((s) => s['tool']);

test('daemon.starters: each new skill is offered at the wish that means it, and its steps reach the bot', async (t) => {
  const names = Object.keys(WISHES);
  const d = await wholeDaemon(
    t,
    names.flatMap((name) => [load(name), done]),
  );
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  for (const [i, [name, [wish, step]]] of Object.entries(WISHES).entries()) {
    assert.equal(await d.ask(await d.thread(), wish), 'succeeded', d.lines.slice(-8).join(''));
    const [, loaded = ''] = d.script.seen.slice(2 * i).map(textOf);
    assert.ok(d.server.calls()[2 * i]?.body.includes(`${name}: `), `${name} has its line in the index`);
    const found = await d.host.port('skills').find('primary', 'personal', wish);
    assert.ok(
      found.some((f) => f.name === name),
      name,
    );
    assert.ok(loaded.includes(`builtin:${name}`), name);
    assert.match(loaded, step, name);
  }
  d.script.check();
});

/** What looks like a call in the steps of a skill and is a file. */
const FILES = new Set(['automation.json', 'plan.md', 'memory.core']);
test('daemon.starters: each skill names only what the tools of this build can do', async (t) => {
  const d = await wholeDaemon(t, []);
  for (const part of ['scheduler', 'skills', 'mail', 'calendar-contacts', 'outbound'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const tools = new Map(
    d.host
      .port('toolRegistry')
      .all()
      .map((x) => [x.name, x]),
  );
  const missing = (await builtinSkills().list())
    .filter((s) => s.off !== true)
    .flatMap(({ name, about }) =>
      [...about.body.matchAll(/`([a-z_]+)\.([a-z_]+)`/g)].flatMap(([, tool = '', op = '']) => {
        const there = tools.get(tool)?.operations[op];
        const isUsable = there !== undefined && there.notYet === undefined;
        return FILES.has(`${tool}.${op}`) || isUsable ? [] : [`${name}: ${tool}.${op}`];
      }),
    );
  assert.deepEqual(missing, []);
});

test('daemon.starters: following up finds who has only answered by a machine, and the reminder goes when the owner said so', async (t) => {
  const next: Turn[] = [];
  const x = await mailDaemon(t, (seen) =>
    /^BRIEF /m.test(textOf(seen))
      ? { events: [{ text: JSON.stringify({ text: 'Is the offer ready?', missing: [] }) }, { stop: 'end' }] }
      : next.shift(),
  );
  const { d, mails } = x;
  assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
  const { mail: account } = await x.connect('google', sam);
  await allowMail(x, 'google', sam, account);
  const [asked, away] = [Date.now() - 12 * DAY, Date.now() - 11 * DAY];
  const box = mails.box(sam);
  box.sent({
    ...{ id: 'm-1', thread: 't-1', at: asked, subject: 'The offer', text: 'Can you send me the offer?' },
  });
  box.put({
    ...{ id: 'm-2', thread: 't-1', at: away, subject: 'Re: The offer' },
    text: "I am out of the office. I'll come back to you.",
    headers: proofLines('google', 'firm.example'),
  });
  const thread = { channel: 'mail', account, threadId: 't-1', messageId: 'm-2' };
  next.push(
    load('follow-up'),
    finds('mail', 'search', { query: { from: sam.email, after: dayOf(Date.now() - 28 * DAY) } }),
    finds('mail', 'thread', { ref: thread }),
    uses('draft_message', {
      ...{ op: 'draft', channel: 'mail', brief: 'ask whether the offer is ready', thread },
      ...{ recipients: [{ handle: DANA }], intent: 'send_if_allowed' },
    }),
    done,
  );
  const state = await d.ask(await d.thread(), 'Who still owes me an answer? Send them a reminder.');
  assert.equal(state, 'needs_owner', `${d.script.seen.map(textOf).at(-1)}\n${d.lines.slice(-8).join('')}`);
  const [, loaded = '', , read = ''] = d.script.seen.map(textOf);
  assert.match(loaded, /an automatic reply, .{0,40}come back to you/);
  assert.match(loaded, /`intent: send_if_allowed` for each one that is due/);
  assert.match(read, /out of the office/);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'draft'");
  await tapSend(d, JSON.parse(String(card?.['body'])) as DraftCard);
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => mails.taken.length === 1);
  assert.equal(lineIn(mails.taken[0]?.lines ?? [], 'To'), DANA);
  await until('the bot has heard of it', () => next.length === 0);
  assert.deepEqual(failed(d), []);
});

const QUIZ: JsonObject = {
  ...{ title: 'Knots', lead: 'quiz' },
  blocks: [
    {
      ...{ type: 'quiz', id: 'quiz' },
      questions: [
        {
          question: 'Which knot makes a loop that does not slip?',
          options: ['The bowline', 'The clove hitch', 'The reef knot'],
          answer: 'The bowline',
        },
      ],
    },
  ],
};
test('daemon.starters: a course, a chart, a meeting and the week go through to their last step', async (t) => {
  const turns: Turn[] = [];
  const x = await calendarDaemon(t, () => turns.shift(), { zone: 'UTC' });
  const { d, calendars } = x;
  await x.calendar('google', sam);
  // One sign-in of Google is one account, so the address book is that of another person.
  await x.book('google', alex);
  const at = Date.now() + 60 * 60_000;
  const time = (ms: number) => ({ at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });
  calendars.book(sam).put({ title: 'The bank', start: time(at), end: time(at + 60 * 60_000) });
  calendars.book(alex).people.push({ name: 'Dana Reed', mails: [DANA] });
  const days = { from: dayOf(Date.now() - 7 * DAY), to: dayOf(Date.now() + 10 * DAY) };
  const flows: readonly [says: string, Turn[]][] = [
    [
      'Teach me knots, please. Remind me in 20 minutes to do my questions.',
      [
        load('learn-a-subject'),
        finds('tracker', 'list'),
        finds('tracker', 'define', {
          ...{ collection: 'knots', key: ['question'], private: false },
          fields: [
            { name: 'question', type: 'text' },
            { name: 'right', type: 'number' },
            { name: 'next', type: 'date' },
          ],
        }),
        finds('schedule', 'remind', { text: 'Do my questions', at: '20m' }),
        uses('send_card', { op: 'view', view: QUIZ }),
      ],
    ],
    [
      'Show me my reading as a chart.',
      [
        load('show-it-well'),
        uses('send_card', { op: 'help' }),
        uses('send_card', { op: 'view', view: { ...QUIZ, title: 'Knots again' } }),
      ],
    ],
    [
      'Prepare my meeting with the bank.',
      [
        load('meeting-preparation'),
        finds('calendar', 'list', days),
        finds('contacts', 'search', { query: 'dana' }),
        uses('send_card', { op: 'text', markdown: 'At the bank, with Dana.' }),
      ],
    ],
    [
      'Let us look back at the week.',
      [
        load('week-review'),
        finds('calendar', 'list', days),
        uses('task', { op: 'list' }),
        finds('schedule', 'list'),
        finds('tracker', 'list'),
        uses('task', { op: 'create', title: 'The offer', body: 'Send the offer to the printer.' }),
        uses('send_card', { op: 'text', markdown: 'Open: the offer to the printer.' }),
      ],
    ],
  ];
  for (const [says, steps] of flows) {
    turns.push(...steps, done);
    const state = await d.ask(await d.thread(), says);
    const told = d.script.seen.map(textOf).at(-1);
    assert.equal(state, 'succeeded', `${says}\n${told}\n${d.lines.slice(-8).join('')}`);
    assert.deepEqual([failed(d), turns.length], [[], 0], `${says}\n${told}`);
  }
});
