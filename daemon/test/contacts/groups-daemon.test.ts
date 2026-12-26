import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { GROUP_CHANGED } from '../../src/policy/mandates/groups.ts';
import { registerSubjectRule } from '../../src/policy/registries.ts';
import { subjectOfSend } from '../fakes/fixture-tools.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import { connectPart, knowsWhose } from '../support/mail-daemon.ts';
import { mandateApp } from '../support/mandate-app.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { asSend, factsOf, fakeTool } from '../support/tool-start.ts';

const DOLLAR = 1_000_000;
const TEAM = 'contactGroups/a1';
const [DANA, IVO, REX] = ['dana@acorn.example', 'ivo@marsh.example', 'rex@holt.example'];
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const writes = (to: string): Turn => ({
  events: [
    { tool_call: { name: 'letters', args: { op: 'send', to, text: 'We start at nine.' } } },
    { stop: 'tool_calls' },
  ],
});

/** The daemon as it ships with the address book of Sam, and with one tool more, which writes letters. */
async function withTeam(t: TestContext) {
  const next: Turn[] = [];
  let account = '';
  const letterOf = (args: unknown): JsonObject => ({
    ...{ channel: 'mail', account, to: [(args as { to: string }).to], cc: [], bcc: [] },
    ...{ subject: 'Monday', attachments: [] },
  });
  const letters = fakeTool(
    'letters',
    {
      send: {
        effect: 'external_effect',
        schema: {
          type: 'object',
          properties: { to: { type: 'string' }, text: { type: 'string' } },
          required: ['to', 'text'],
          additionalProperties: false,
        },
      },
    },
    {
      facts: (_, args) =>
        Promise.resolve(
          factsOf({
            ...{ target: letterOf(args), account, subject: subjectOfSend(letterOf(args))[0] ?? null },
            payload: new TextEncoder().encode(JSON.stringify(args)),
          }),
        ),
    },
  );
  const x = await calendarDaemon(t, () => next.shift(), {
    ...{ zone: 'Europe/Vienna', tools: [letters] },
    rules: () => registerSubjectRule('letters', 'send', null, subjectOfSend),
  });
  asSend('letters', 'send');
  const book = x.calendars.book(sam);
  book.cardGroups.push({ id: TEAM, name: 'Team' });
  book.people.push({ name: 'Dana Reed', mails: [DANA], groups: [TEAM] }, { name: 'Ivo Marsh', mails: [IVO] });
  const parts = ['google_contacts'];
  ({ part: account } = await connectPart(x.d, x.auth.google, 'google_calendar', sam, 'personal', parts));
  await knowsWhose(x.d, account);
  const app = mandateApp(x.d, x.d.phone);
  const work = {
    purpose: 'Tells the team when we begin.',
    balance: { modelDayMicro: DOLLAR, modelMonthMicro: 5 * DOLLAR },
  };
  const stage = (of: JsonObject = work) =>
    app.stage({
      ...of,
      add: [
        {
          ...{ tool: 'letters', operation: 'send', covers: ['first_contact'] },
          subject: { kind: 'contacts_group', account, group: 'Team' },
        },
      ],
    });
  const told = (): string[] =>
    x.d
      .rows("SELECT body FROM cards WHERE kind = 'notice'")
      .map((c) => JSON.parse(String(c['body'])) as { code: string; text: string })
      .flatMap((b) => (b.code === GROUP_CHANGED ? [b.text] : []));
  return { ...x, next, letters, book, app, stage, told };
}

test('daemon.contact_group: a letter to one of the group goes by itself, and one to somebody else asks', async (t) => {
  const { d, next, letters, app, stage } = await withTeam(t);
  // The permission of every day, under which a chat works.
  const offer = await stage({ everyday: true });
  assert.deepEqual(offer.terms[0]?.group, { people: 1 }, 'the sheet says how many are in it');
  const [signed] = await app.confirm(app.sign(offer));
  assert.ok(signed !== undefined);
  const thread = await d.thread();
  const said = (): string => `${textOf(d.script.seen.at(-1))}\n${d.lines.slice(-8).join('')}`;
  next.push(writes(DANA), says('Dana knows.'));
  assert.equal(await d.ask(thread, 'Tell the team when we start.'), 'succeeded', said());
  assert.equal(letters.ran.length, 1, said());

  next.push(writes(IVO));
  assert.equal(await d.ask(thread, 'Tell Ivo as well.'), 'needs_owner', said());
  assert.equal(letters.ran.length, 1);
  next.push(says('Ivo knows too.'));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', said());
  assert.deepEqual(
    letters.ran.map((r) => (r.args as { to: string }).to),
    [DANA, IVO],
  );
});

test('daemon.contact_group_killed: killed while the book is read, the owner hears of somebody new all the same, and once', async (t) => {
  const { d, calendars, book, app, stage, told, asProcess } = await withTeam(t);
  // Somewhere the owner has to be able to read it.
  await d.thread();
  await app.confirm(app.sign(await stage()));
  book.people.push({ name: 'Rex Holt', mails: [REX], groups: [TEAM] });

  const first = await asProcess();
  let isRead = false;
  calendars.after = async (one) => {
    if (isRead || !/contactGroups|connections/.test(one.path)) return;
    isRead = true;
    first.child.kill('SIGKILL');
    await first.ended;
  };
  await assert.rejects(stage());
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  assert.deepEqual([isRead, told()], [true, []]);

  for (let n = 0; n < 2; n += 1) {
    const other = await asProcess();
    const { terms } = await stage();
    assert.deepEqual(terms[0]?.group, { people: 2 }, other.lines().slice(-8).join('\n'));
    other.child.kill('SIGKILL');
    await other.ended;
    assert.equal(told().length, 1);
    assert.match(told()[0] ?? '', /Rex Holt \(rex@holt\.example\)/);
  }
});
