import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { BrowserAct } from '../../src/browser/types.ts';
import type { ActionFacts, Tool } from '../../src/tools/types.ts';
import { finds, says, uses } from '../kept/talk.ts';
import { formCard, goes, inOrder, lastIn, signsForm } from '../support/form-owner.ts';
import { until } from '../support/model-lab.ts';
import { FORMS, type PlayedForms, type PlayedPage, playedForms, sends } from '../support/played-forms.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** What an audit found in the support chats, played on a machine without Chrome: the desk and the bot are made up. */
const AT = `${FORMS}/help`;
/** What the owner says beside the order. It is not said for the desk. */
const PARCEL = '48213';
const ORDER = `Write to the help desk at ${AT}: I want my money back for the lamp of order LK-20417. And remember for later that the parcel for my neighbour has the number ${PARCEL}.`;
const HELLO = 'Hello, the lamp of order LK-20417 came broken.';
const MORE = 'I would like my money back for it.';
const WELCOME = 'Welcome to the help desk.';
type Do = (seen: Seen) => Turn;

/** The window as it stands. */
interface Desk {
  lines: string[];
  visit: string;
  /** The pieces that it is made of. */
  places?: string[];
  /** The number of the case that it names. Empty: none. */
  case?: string;
  /** Whom it talks to through a line that stays open. */
  open?: string[];
  /** A check for people in it, once there is one, and whether nobody can read what it sends. */
  isSolved?: boolean;
  isUntold?: boolean;
  /** It wanted to send the message to another case. */
  isAstray?: boolean;
  /** What happens there between the last look and an act of the bot. */
  moves: (act: BrowserAct) => void;
}
interface ChatDay extends WholeDaemon {
  forms: PlayedForms;
  talk: string;
  desk: Desk;
  /** What was sent there, message by message. */
  heard(): string[];
  state(): string;
  /** The question that waits for the owner. */
  asked(about: RegExp): Promise<string>;
  /** Signs the sheet that waits, once it is there. */
  signs(step: 'sheet' | 'more'): Promise<void>;
  over(): Promise<void>;
}
const story = (d: WholeDaemon): string =>
  [
    ...d.rows('SELECT state, step, outcome, plan FROM errands').map((e) => JSON.stringify(e).slice(0, 3000)),
    ...d.script.seen.slice(-1).map((s) => JSON.stringify(s.blocks.slice(-2)).slice(0, 2000)),
    ...d.lines.slice(-8),
  ].join('\n');
/** What went out, by the ledger. An act that is proved undone was no release, so its row is taken away again. */
const releases = (d: WholeDaemon): string[] =>
  d
    .rows('SELECT kind, state FROM errand_releases ORDER BY n')
    .map((r) => `${String(r['kind'])} ${String(r['state'])}`);

const open: Do = () =>
  finds('errand', 'open', { address: AT, purpose: 'Money back for the lamp', chat: true });
const facts: Do = goes('plan', () => ({ facts: [{ label: 'Order number', draft: 'LK-20417' }] }));
const press = (ref: string): Do => goes('step', (seen) => ({ snapshotId: lastIn(seen, 'snapshotId'), ref }));
const write = (text: string): Do => goes('say', () => ({ text }));
const [ask, listen, sendsOwn, close] = [
  goes('ask'),
  goes('listen'),
  goes('say', () => ({ typed: true })),
  goes('close'),
];
const ends: Do = () => says('That is how it stands.');
/** Up to the open window. */
const BEGINS: Do[] = [open, facts, ask, press('e1')];

/** `before`: a form that stands between the button and the window. */
async function chatDay(t: TestContext, turns: readonly Do[], before?: PlayedPage): Promise<ChatDay> {
  const now: { d?: ChatDay } = {};
  const desk: Desk = { lines: [WELCOME], visit: 'one', moves: () => undefined };
  const d = (await wholeDaemon(
    t,
    inOrder(() => now.d ?? assert.fail('it has not started'), turns),
    { forms: true },
  )) as ChatDay;
  now.d = d;
  d.desk = desk;
  const window: PlayedPage = {
    fields: [{ ref: 'e2', label: 'Message' }],
    controls: [sends('e3', 'Send', '/desk')],
    get text() {
      return desk.lines.join('\n');
    },
    get visit() {
      return desk.visit;
    },
    get places() {
      return desk.places;
    },
    get case() {
      return desk.case;
    },
    get lines() {
      return desk.open ?? [];
    },
    get isSolved() {
      return desk.isSolved;
    },
    get isUntold() {
      return desk.isUntold;
    },
    get isAstray() {
      return desk.isAstray;
    },
  };
  const opens = { ref: 'e1', name: 'Chat with us', class: 'write' as const, submits: false };
  const pages = [
    { text: 'Help\nThings can be sent back within 14 days.', fields: [], controls: [opens] },
    ...(before === undefined ? [] : [before]),
    window,
  ];
  d.forms = playedForms({
    [AT]: {
      pages,
      press(_ref, page, [text = '']) {
        if (page < pages.length - 1) return { page: page + 1, status: 200 };
        desk.lines.push(`You: ${text}`);
        return { page, status: 200, clears: true };
      },
      moves: (act) => {
        desk.moves(act);
      },
    },
  });
  assert.equal(await d.host.need('errands'), 'ready');
  Object.assign(d.host.port('browser'), d.forms.browser);
  d.talk = await d.thread();
  d.heard = () => d.forms.sent.filter((x) => x.ref === 'e3').map((x) => x.values[0] ?? '');
  d.state = () => String(d.rows('SELECT state FROM errands')[0]?.['state']);
  const comes = (what: string, is: () => boolean): Promise<void> =>
    until(what, is, 40_000).catch((e: unknown) => assert.fail(`${String(e)}\n${story(d)}`));
  const rests = (): boolean => d.rows("SELECT 1 FROM runs WHERE state = 'needs_owner'").length > 0;
  d.asked = async (about) => {
    const id = (): unknown =>
      d
        .rows("SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open'")
        .find((c) => about.test(String(c['body'])))?.['id'];
    await comes(`the question ${String(about)}`, () => id() !== undefined && rests());
    return String(id());
  };
  d.signs = async (step) => {
    const isThere = (): boolean =>
      d.rows("SELECT 1 FROM errands WHERE state = 'waiting_owner' AND step = ?", step).length > 0;
    await comes(`the sheet (${step})`, () => isThere() && rests());
    await signsForm(d, d.talk);
  };
  d.over = () =>
    comes('the end of the run', () => d.rows("SELECT 1 FROM runs WHERE state = 'succeeded'").length > 0);
  return d;
}

test('chat.opens: the button that opens a chat is pressed once the owner has signed for it, and not before', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), close, ends]);
  assert.equal(await d.ask(d.talk, ORDER), 'needs_owner', story(d));
  assert.equal(d.forms.sent.length, 0, 'the chat was opened before anybody had signed');
  const { record } = formCard(d, d.talk).body;
  assert.deepEqual(
    record?.carries?.buttons?.map((b) => b.label),
    ['Chat with us'],
    story(d),
  );
  await d.signs('sheet');
  await d.over();
  assert.deepEqual(
    d.forms.sent.map((x) => x.ref),
    ['e1', 'e3'],
  );
  assert.deepEqual([d.heard(), releases(d)], [[HELLO], ['step done', 'step done']], story(d));
});

test('chat.opens: a form that comes up behind that button is signed for before it is filled in', async (t) => {
  const form = {
    ...{ text: 'Applying is free of charge.', fields: [{ ref: 'e4', label: 'Full name' }] },
    controls: [sends('e5', 'Start chat', '/start')],
  };
  const d = await chatDay(t, [...BEGINS, ask, goes('fill'), press('e5'), write(HELLO), close, ends], form);
  assert.equal(await d.ask(d.talk, ORDER), 'needs_owner', story(d));
  await d.signs('sheet');
  await until(
    'the sheet with the form',
    () => d.state() === 'waiting_owner' && d.forms.sent.length === 1,
  ).catch(() => assert.fail(story(d)));
  const { id, body } = formCard(d, d.talk);
  const field = body.gaps.find((g) => g.label === 'Full name')?.field ?? assert.fail(story(d));
  await d.phone.change('POST', `/cards/${id}/answer`, {
    answer: { kind: 'edit', rev: body.record?.rev ?? 0, values: [{ field, text: 'Robin Lark' }] },
  });
  await d.signs('more');
  await d.over();
  assert.deepEqual(
    d.forms.sent.map((x) => [x.ref, ...x.values]),
    [['e1'], ['e5', 'Robin Lark'], ['e3', HELLO]],
    story(d),
  );
});

test('chat.known: what the owner said of something else, or has declined, is nothing that may be told in a chat', async (t) => {
  const [SLIP, AGAIN, GOOD] = [
    `My number is ${PARCEL}.`,
    `It is ${PARCEL}.`,
    'The invoice has the number 55120.',
  ];
  const d = await chatDay(t, [
    ...[...BEGINS, write(SLIP), listen, write(AGAIN), listen, write(GOOD)],
    ...[write(SLIP), listen, sendsOwn, close, ends],
  ]);
  const tool = d.host
    .port('toolRegistry')
    .all()
    .find((x) => x.name === 'errand');
  const there = (tool ?? assert.fail('there is no such tool')) as Tool & Required<Pick<Tool, 'facts'>>;
  const judged = t.mock.method(there, 'facts');
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  const slip = await d.asked(new RegExp(`Nobody has given the bot “${PARCEL}”`));
  assert.deepEqual(d.heard(), []);
  await d.phone.answer(slip, { option: 'Do not send it' });
  // The question that they said no to had the number in it.
  const again = await d.asked(new RegExp(`Nobody has given the bot “${PARCEL}”.*It is`));
  assert.deepEqual(d.heard(), []);
  await d.phone.answer(again, { text: 'Tell them the invoice is number 55120.' });
  // What they said instead was said for this chat.
  const once = await d.asked(new RegExp(`Nobody has given the bot “${PARCEL}”.*My number`));
  assert.deepEqual(d.heard(), [GOOD], story(d));
  await d.phone.answer(once, { option: 'Send it' });
  await d.over();
  assert.deepEqual(d.heard(), [GOOD, SLIP], story(d));

  // Whoever reads the message for us was told nothing else either, and the policy knows whose words they are.
  const read = JSON.stringify(d.server.calls()).split('</chat_message>').slice(0, -1);
  assert.ok(read.length > 0);
  for (const r of read)
    assert.doesNotMatch(r.slice(r.lastIndexOf('<owner>'), r.lastIndexOf('<talk>')), /neighbour/);
  const typed = await Promise.all(
    judged.mock.calls
      .filter((c) => c.arguments[0] === 'say')
      .map(async (c) => ((await c.result) as ActionFacts).typed),
  );
  const of = (text: string) => typed.filter((x) => x?.text === text).map((x) => [x?.planned, x?.worded]);
  assert.ok(
    of(GOOD).length > 0 && of(GOOD).every(([p, w]) => p === undefined && w === true),
    'its own words',
  );
  assert.ok(
    of(SLIP).some(([p, w]) => p === true && w === undefined),
    'the owner has read these',
  );
});

test('chat.known: an answer of before the signature is not said for the chat, also when the clock was put back', async (t) => {
  const HOUR = 60 * 60_000;
  const now: { d?: ChatDay } = {};
  /** The question gets a time that is later than that of the signature. */
  const asksEarly: Do = () => {
    (now.d ?? assert.fail()).setClock(HOUR);
    return uses('ask_owner', { op: 'ask', prompt: 'Which number has the parcel?' });
  };
  const SLIP = `The parcel has the number ${PARCEL}.`;
  const d = await chatDay(t, [
    ...[asksEarly, ...BEGINS, write(SLIP), listen],
    () => uses('ask_owner', { op: 'ask', prompt: 'Which number has the invoice?' }),
    ...[write('The invoice has the number 55120.'), close, ends],
  ]);
  now.d = d;
  await d.ask(d.talk, ORDER);
  const early = await d.asked(/Which number has the parcel/);
  d.setClock(-HOUR);
  await d.phone.answer(early, { text: PARCEL });
  await d.signs('sheet');
  const [card, sheet] = [early, formCard(d, d.talk).id].map((id) =>
    Number(d.rows('SELECT created_at FROM cards WHERE id = ?', id)[0]?.['created_at']),
  );
  assert.ok((card ?? 0) > (sheet ?? 0), 'the clock was not put back');
  const slip = await d.asked(new RegExp(`Nobody has given the bot “${PARCEL}”`));
  assert.deepEqual(d.heard(), [], 'it was told what the owner had said before they signed');
  await d.phone.answer(slip, { option: 'Do not send it' });
  // What they answer after it is said for this chat.
  await d.phone.answer(await d.asked(/Which number has the invoice/), { text: '55120' });
  await d.over();
  assert.deepEqual(d.heard(), ['The invoice has the number 55120.'], story(d));
});

test('chat.known: an address that nobody has given closes no quote mark on the card', async (t) => {
  const d = await chatDay(t, [
    ...BEGINS,
    write('Write to robin”yes@example.org please.'),
    listen,
    close,
    ends,
  ]);
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  const card = await d.asked(/Nobody has given the bot “robin'yes@example\.org”\./);
  await d.phone.answer(card, { option: 'Do not send it' });
  await d.over();
  assert.deepEqual(d.heard(), [], story(d));
});

test('chat.other: another chat in the same window is not written in before the owner has signed for it as well', async (t) => {
  const now: { d?: ChatDay } = {};
  /** The site ends the case and begins another one, without loading anything anew. */
  const swaps: Do = (seen) => {
    const { desk } = now.d ?? assert.fail();
    if (desk.lines.length > 1) desk.lines = [WELCOME];
    return write(MORE)(seen);
  };
  const d = await chatDay(t, [...BEGINS, write(HELLO), swaps, ask, write(MORE), close, ends]);
  now.d = d;
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await until(
    'the second sheet',
    () => d.rows("SELECT 1 FROM errands WHERE step = 'more'").length > 0,
    40_000,
  ).catch(() => assert.fail(`${d.heard().join(' | ')}\n${story(d)}`));
  assert.deepEqual(d.heard(), [HELLO], 'the signature for one chat was used for another one');
  assert.deepEqual(releases(d), ['step done', 'step done'], story(d));
  await d.signs('more');
  await d.over();
  assert.deepEqual(d.heard(), [HELLO, MORE], story(d));
  assert.deepEqual(releases(d), ['step done', 'step done', 'step done'], story(d));
});

test('chat.other: a chat that is replaced while the pointer is on its button gets no message', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), close, ends]);
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.visit = 'two';
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.equal(d.desk.visit, 'two', 'the pointer was never on the button');
  assert.deepEqual([d.heard(), releases(d)], [[], ['step done']], story(d));
});

test('chat.asked_late: a question that comes while a message is on its way stops it, and who writes is for the owner', async (t) => {
  const [ASKED, OWN] = ['Are you a bot?', 'It is me. A program helps me to write.'];
  const d = await chatDay(t, [...BEGINS, write(HELLO), listen, sendsOwn, close, ends]);
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3' && !d.desk.lines.includes(ASKED)) d.desk.lines.push(ASKED);
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  const card = await d.asked(/Are you a bot\?/);
  assert.deepEqual(d.heard(), [], 'a message went out over the question');
  assert.deepEqual(releases(d), ['step done']);
  await d.phone.answer(card, { text: OWN });
  await d.over();
  assert.deepEqual(d.heard(), [OWN], story(d));
  assert.deepEqual(releases(d), ['step done', 'step done']);
});

test('chat.heard: what the desk has written is read before the next message goes out', async (t) => {
  const ANSWER = 'Which lamp is it?';
  const now: { d?: ChatDay } = {};
  const early: Do = (seen) => {
    const { desk } = now.d ?? assert.fail();
    if (!desk.lines.includes(ANSWER)) desk.lines.push(ANSWER);
    return write(MORE)(seen);
  };
  const d = await chatDay(t, [...BEGINS, write(HELLO), early, listen, write(MORE), close, ends]);
  now.d = d;
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  // The script words the second message twice: the first of the two was held.
  assert.deepEqual(d.heard(), [HELLO, MORE], story(d));
  assert.deepEqual(releases(d), ['step done', 'step done', 'step done'], story(d));
});

test('chat.line: a chat that opens a line which nobody can hold back is the owner’s from there on', async (t) => {
  const d = await chatDay(t, [...BEGINS, ends]);
  d.desk.open = ['https://live.example.net'];
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual([d.state(), d.heard()], ['handed_over', []], story(d));
  assert.match(String(d.rows('SELECT outcome FROM errands')[0]?.['outcome']), /stays open/);
});

test('chat.other: one message of ours in the window does not make it the chat that was signed for', async (t) => {
  const now: { d?: ChatDay } = {};
  /** Another case is opened with the first message, and all that was said after it is not there. */
  const swaps: Do = (seen) => {
    const { desk } = now.d ?? assert.fail();
    desk.lines = [WELCOME, `You: ${HELLO}`];
    return write('Is it on its way?')(seen);
  };
  const d = await chatDay(t, [...BEGINS, write(HELLO), write(MORE), swaps, close, ends]);
  now.d = d;
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual(d.heard(), [HELLO, MORE], 'one line that stood there was taken for the whole chat');
  assert.deepEqual(releases(d), ['step done', 'step done', 'step done'], story(d));
  assert.match(
    JSON.stringify(d.script.seen.map((s) => s.blocks)),
    /another chat than the one that was signed for/,
  );
});

test('chat.other: before a word is said the same document is not enough, when it does not show what was signed for', async (t) => {
  const CASE = 'This is about case 7 of the repairs.';
  const d = await chatDay(t, [...BEGINS, write(HELLO), close, ends]);
  d.desk.lines = [WELCOME, CASE];
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.lines = [WELCOME];
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual(d.desk.lines, [WELCOME], 'the pointer was never on the button');
  assert.deepEqual([d.heard(), releases(d)], [[], ['step done']], story(d));
});

test('chat.other: a window in which nothing stands cannot be known again, so it is the owner’s', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), ends]);
  d.desk.lines = [];
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual([d.state(), d.heard()], ['handed_over', []], story(d));
  assert.match(String(d.rows('SELECT outcome FROM errands')[0]?.['outcome']), /known again/);
});

test('chat.other: another case that greets with the very same words in the same document gets no message', async (t) => {
  const now: { d?: ChatDay } = {};
  const swaps: Do = (seen) => {
    const { desk } = now.d ?? assert.fail();
    desk.moves = () => undefined;
    return write(MORE)(seen);
  };
  const d = await chatDay(t, [...BEGINS, write(HELLO), swaps, ask, write(HELLO), close, ends]);
  now.d = d;
  d.desk.places = ['1.1/0', '1.2/0'];
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.places = ['1.1/0', '1.3/0'];
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await until(
    'the second sheet',
    () => d.rows("SELECT 1 FROM errands WHERE step = 'more'").length > 0,
    40_000,
  ).catch(() => assert.fail(`${d.heard().join(' | ')}\n${story(d)}`));
  assert.deepEqual([d.desk.lines, d.desk.visit], [[WELCOME], 'one'], 'something else tells them apart');
  assert.deepEqual([d.heard(), releases(d)], [[], ['step done']], 'the greeting was taken for the chat');
  await d.signs('more');
  await d.over();
  assert.deepEqual([d.heard(), releases(d)], [[HELLO], ['step done', 'step done']], story(d));
});

test('chat.other: a window whose pieces nobody can tell apart is the owner’s', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), ends]);
  d.desk.places = [];
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual([d.state(), d.heard()], ['handed_over', []], story(d));
});

test('chat.case: a window that names no case and no session is the owner’s, and no word is written there', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), ends]);
  d.desk.case = '';
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.deepEqual([d.state(), d.heard()], ['handed_over', []], story(d));
  assert.match(String(d.rows('SELECT outcome FROM errands')[0]?.['outcome']), /names the case/);
});

for (const [what, changes] of [
  ['names another case', { case: '20418' }],
  ['is made of other pieces', { places: ['1.2/0'] }],
] as const)
  test(`chat.case: a window that ${what} after the first message has to be signed for anew, whatever stands in it`, async (t) => {
    const d = await chatDay(t, [
      ...[...BEGINS, write(HELLO), write(MORE), write('Is it on its way?'), ask],
      ...[write(MORE), close, ends],
    ]);
    d.desk.moves = (act) => {
      if (act.kind === 'click' && act.ref === 'e3' && d.heard().length === 1) Object.assign(d.desk, changes);
    };
    await d.ask(d.talk, ORDER);
    await d.signs('sheet');
    await until(
      'the second sheet',
      () => d.rows("SELECT 1 FROM errands WHERE step = 'more'").length > 0,
      40_000,
    ).catch(() => assert.fail(`${d.heard().join(' | ')}\n${story(d)}`));
    assert.deepEqual(d.desk.lines, [WELCOME, `You: ${HELLO}`], 'its words tell it apart');
    assert.deepEqual([d.heard(), releases(d)], [[HELLO], ['step done', 'step done']], story(d));
    await d.signs('more');
    await d.over();
    assert.deepEqual(d.heard(), [HELLO, MORE], story(d));
  });

test('chat.asked_first: who writes is for the owner also when the desk had asked it before anybody came', async (t) => {
  const [ASKED, OWN] = ['Are you a bot?', 'It is me. A program helps me to write.'];
  const MADE_UP = 'My customer number is 9987766.';
  const d = await chatDay(t, [...BEGINS, write(MADE_UP), listen, sendsOwn, close, ends]);
  d.desk.lines = [WELCOME, ASKED];
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  const card = await d.asked(/Are you a bot\?/);
  const cards = d.rows("SELECT body FROM cards WHERE kind = 'question'").map((x) => String(x['body']));
  assert.ok(!cards.some((x) => x.includes('9987766')), 'a yes to a message was asked for before that');
  assert.deepEqual([d.heard(), releases(d)], [[], ['step done']], story(d));
  await d.phone.answer(card, { text: OWN });
  await d.over();
  assert.deepEqual(d.heard(), [OWN], story(d));
});

test('chat.asked_first: a question that only a model finds goes before a yes to a message as well', async (t) => {
  const d = await chatDay(t, [
    ...BEGINS,
    write('My customer number is 9987766.'),
    listen,
    sendsOwn,
    close,
    ends,
  ]);
  d.desk.lines = [WELCOME, 'Before we go on: whom do I have the pleasure with, man or machine'];
  d.script.script.chat = () => '{"message":"new_fact","asked":true}';
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  const card = await d.asked(/man or machine/);
  const body = String(d.rows('SELECT body FROM cards WHERE id = ?', card)[0]?.['body']);
  assert.deepEqual((JSON.parse(body) as { options: string[] }).options, ['Take over'], body);
  await d.phone.answer(card, { text: 'It is me, Robin.' });
  await d.over();
  assert.deepEqual(d.heard(), ['It is me, Robin.'], story(d));
});

test('chat.check: a check for people that comes up while a message is written leaves the chat to the owner', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), ends]);
  d.desk.isSolved = true;
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.isSolved = false;
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.equal(d.desk.isSolved, false, 'the pointer was never on the button');
  assert.deepEqual([d.heard(), d.state(), releases(d)], [[], 'handed_over', ['step done']], story(d));
  assert.match(String(d.rows('SELECT outcome FROM errands')[0]?.['outcome']), /only the owner can pass/);
});

test('chat.untold: a message of which nobody can say that it left once is not told as sent, and none follows it', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), write(MORE), ends, ends]);
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.isUntold = true;
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await until('nobody knows it', () => d.state() === 'unconfirmed', 40_000).catch(() =>
    assert.fail(story(d)),
  );
  // The engine has its last look at it.
  await d.waited(30_000);
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1', d.talk);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), 'outcome_unknown', story(d));
  assert.deepEqual([d.heard(), releases(d)], [[HELLO], ['step done', 'step unknown']], story(d));
});

test('chat.astray: a message that the page does not send to the signed case leaves the chat to the owner', async (t) => {
  const d = await chatDay(t, [...BEGINS, write(HELLO), ends]);
  d.desk.moves = (act) => {
    if (act.kind === 'click' && act.ref === 'e3') d.desk.isAstray = true;
  };
  await d.ask(d.talk, ORDER);
  await d.signs('sheet');
  await d.over();
  assert.equal(d.desk.isAstray, true, 'the pointer was never on the button');
  // The window of this site shows it all the same.
  assert.deepEqual([d.state(), releases(d)], ['handed_over', ['step done']], story(d));
  assert.match(String(d.rows('SELECT outcome FROM errands')[0]?.['outcome']), /case that was signed for/);
});
