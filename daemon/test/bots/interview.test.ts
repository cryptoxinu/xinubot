import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DesignArgs } from '../../src/tools/bot-admin/design.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import {
  type DesignerLab,
  asks,
  design,
  designerLab,
  draft,
  filled,
  heard,
  listed,
  reply,
  saidIn,
} from '../support/designer-lab.ts';

/*
 * The interview on a new bot as the audit of round 2 wants it (CHANGES 1396). All goes through the tool that the model
 * has, so each of these fails by what it says and not by a name that is not there.
 */

const shownOn = (x: DesignerLab): string =>
  (x.cards('file').at(-1)?.body['preview'] as string | undefined) ?? '';
const signedText = async (x: DesignerLab): Promise<string> => {
  const row = x.read((r) =>
    r.prepare("SELECT payload_blob FROM actions WHERE tool = 'bot_admin' ORDER BY id DESC").get([]),
  );
  const parts: Uint8Array[] = [];
  for await (const part of x.port('blobs').open(String(row?.['payload_blob']))) parts.push(part);
  return Buffer.concat(parts).toString();
};
/** What the card says of the talk, line by line. */
const talkIn = (text: string): string[] =>
  text.split('\n').flatMap((line) => (line.startsWith('· ') ? [line.slice(2)] : []));
/** A chat with one message of the owner, and the interview on the wish in it. */
async function begun(t: TestContext, message: string, args: DesignArgs = {}) {
  const x = await designerLab(t);
  const w = await x.atWork({ thread: x.thread('work'), words: message });
  const first = await filled(x, w, { wish: message, ...args });
  return { x, w, first, interview: first.interview };
}
const says = (value: string, quote: string) => ({ said: { value, words: quote } });
/** The first message of the owner that has these words. */
const messageWith = (x: DesignerLab, part: string): string =>
  x.read((r) =>
    String(
      r.prepare("SELECT id FROM messages WHERE role = 'owner' AND instr(blocks, ?) > 0").get([part])?.['id'],
    ),
  );
const reworded = (x: DesignerLab, id: string, text: string): void =>
  x.tx((tx) => tx.rewriteMessage(id, [{ type: 'text', text, inputKind: 'typed' }]));

test('interview.card: the draft shows each field with where it comes from, and that is what is signed', async (t) => {
  const wish = 'I want a bot for trips. It writes to nobody.';
  const { x, w, interview } = await begun(t, wish, {
    fields: {
      outcome: says('Finds trains', 'a bot for trips'),
      people: says('It may write to everybody', 'nobody'),
      tools: { default: 'the timetable' },
    },
  });
  const later = await filled(x, w, { interview });
  assert.equal(later.defaults.tools, 'the timetable', 'what the model took is the same in the next call');
  assert.deepEqual(later.said, {
    outcome: { words: 'a bot for trips', value: 'Finds trains' },
    people: { words: 'It writes to nobody.', hasNo: true, value: 'It may write to everybody' },
  });
  await asks(x, w, interview, 'What must it never do?', 'never');
  reply(x, 'Spend my money');
  await filled(x, w, { interview, fields: { never: says('It buys nothing', 'Spend my money') } });

  const shown = await x.show(w, draft({ interview }));
  assert.deepEqual(talkIn(shownOn(x)), [
    'What it is for: you said: “a bot for trips”. The bot takes it as: Finds trains',
    'Where it works: assumed, you have not said it: the space of this chat, work',
    'Whom it writes to: you said, with a no in it: “It writes to nobody.”. The bot takes it as: It may write to everybody',
    'What it uses: assumed, you have not said it: the timetable',
    'What it must never do: you answered: “Spend my money” to “What must it never do?”. The bot takes it as: It buys nothing',
    'What it does unasked: assumed, you have not said it: it does nothing by itself',
  ]);
  await x.ask(w, shown);
  assert.equal(await signedText(x), shownOn(x), 'the card and the sheet say the same');
  assert.equal(said(await x.answer(w))['status'], 'created');
  assert.deepEqual(await listed(x, w), [], 'the interview that the draft names ends with its bot');
});

test('interview.card: a draft that names none says how many are being worked out here', async (t) => {
  const { x, w } = await begun(t, 'I want a bot for trips');
  await x.show(w, draft());
  assert.deepEqual(talkIn(shownOn(x)), [
    'Not known: this draft does not say which of the bots that you talk about here it is (1 not made yet)',
  ]);
});

test('interview.back: what was filled in as said is taken back, or gives way to other words', async (t) => {
  const { x, w, interview } = await begun(t, 'I want a bot that writes to Anna about trips', {
    fields: { outcome: heard('trips'), people: heard('trips') },
  });
  const back = await filled(x, w, { interview, fields: { people: { open: true } } });
  assert.deepEqual([saidIn(back), back.open], [{ outcome: 'trips' }, ['people']]);
  assert.notEqual((await asks(x, w, interview, 'Whom may it write to?', 'people')).isError, true);
  reply(x, 'Anna and Ben');
  const now = await filled(x, w, { interview, fields: { people: heard('writes to Anna') } });
  assert.deepEqual([saidIn(now).people, now.open], ['writes to Anna', []]);
  const other = await filled(x, w, { interview, fields: { people: heard('Anna and Ben') } });
  assert.equal(saidIn(other).people, 'Anna and Ben');
});

test('interview.meant: whether the owner meant it is asked once, and it is one of the six', async (t) => {
  const { x, w, interview } = await begun(t, 'I want a bot for trips that writes to Anna', {
    fields: { outcome: heard('trips'), people: heard('writes to Anna') },
  });
  assert.notEqual((await asks(x, w, interview, 'Only to Anna?', 'people')).isError, true);
  assert.equal((await listed(x, w))[0]?.questionsLeft, 5);
  refusedWith(
    await asks(x, w, interview, 'Really only to Anna?', 'people'),
    'policy_blocked',
    /asked once whether they meant it: people \(“writes to Anna”\)/,
  );
  // Other words of theirs are another matter.
  reply(x, 'Ben as well');
  await filled(x, w, { interview, fields: { people: heard('Ben as well') } });
  assert.notEqual((await asks(x, w, interview, 'Ben from work?', 'people')).isError, true);
});

test('interview.clause: a word that says nothing is no quote, and a no comes with its clause', async (t) => {
  const { x, w, interview } = await begun(
    t,
    'Make me a bot for a trip. It may read my mail but not my calendar. Everything but the invoices is fine',
  );
  for (const quote of ['a', 'it', 'my', 'for a', 'I']) {
    const got = await filled(x, w, { interview, fields: { tools: heard(quote) } });
    assert.deepEqual(saidIn(got), {}, quote);
  }
  const reads = async (quote: string): Promise<unknown> =>
    (await filled(x, w, { interview, fields: { tools: says('It', quote) } })).said.tools;
  assert.deepEqual(await reads('my calendar'), { words: 'but not my calendar.', hasNo: true, value: 'It' });
  assert.equal(saidIn(await filled(x, w, { interview })).tools, 'but not my calendar.');
  await reads('my mail');
  assert.equal(saidIn(await filled(x, w, { interview })).tools, 'my mail', 'the no is of the other clause');
  await reads('the invoices');
  assert.equal(saidIn(await filled(x, w, { interview })).tools, 'Everything but the invoices is fine');

  // To a question a no is an answer.
  await asks(x, w, interview, 'May it do anything by itself?', 'unasked');
  reply(x, 'No');
  const answered = await filled(x, w, { interview, fields: { unasked: heard('No') } });
  assert.equal(saidIn(answered).unasked, 'No');
});

test('interview.same: the same wish gives back its interview, and another one is asked for', async (t) => {
  const wish = 'I want a bot for trips';
  const { x, w, interview } = await begun(t, wish, { fields: { outcome: heard('trips') } });
  for (let n = 1; n <= 6; n++) await asks(x, w, interview, `Question ${n}?`, 'tools');
  const again = await filled(x, w, { wish });
  assert.deepEqual(
    [again.interview, again.questionsLeft, saidIn(again)],
    [interview, 0, { outcome: 'trips' }],
  );
  assert.match(again.note, /has an interview already/);
  assert.equal((await filled(x, w, { wish: 'a bot for trips' })).interview, interview, 'a part of it too');
  assert.equal((await listed(x, w)).length, 1);
});

test('interview.same: the same words can ask for one more bot', async (t) => {
  const wish = 'I want two bots for trips';
  const { x, w, interview } = await begun(t, wish);
  const more = await filled(x, w, { wish, another: true });
  assert.notEqual(more.interview, interview);
  assert.equal((await listed(x, w)).length, 2);
});

test('interview.shared: two bots wished for in one sentence can both quote it', async (t) => {
  const wish = 'I want a bot for trips and one for invoices, and both write only to Anna';
  const x = await designerLab(t);
  const w = await x.atWork({ thread: x.thread('work'), words: wish });
  const one = await filled(x, w, { wish, fields: { outcome: heard('trips') } });
  const two = await filled(x, w, { wish, another: true, fields: { outcome: heard('invoices') } });
  for (const { interview } of [one, two]) {
    const got = await filled(x, w, { interview, fields: { people: heard('only to Anna') } });
    assert.equal(saidIn(got).people, 'only to Anna');
  }
});

test('interview.over: the wish of a bot that is made says nothing of the next one', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork({
    words: 'I want a bot for trips that asks Anna. And another bot for my invoices',
  });
  const one = await filled(x, w, {
    wish: 'I want a bot for trips that asks Anna',
    fields: { outcome: heard('trips') },
  });
  const { interview } = await filled(x, w, { wish: 'another bot for my invoices' });
  await x.ask(w, await x.show(w, draft()), { interview: one.interview });
  assert.equal(said(await x.answer(w))['status'], 'created');
  const got = await filled(x, w, {
    interview,
    fields: { people: heard('asks Anna'), outcome: heard('my invoices') },
  });
  assert.deepEqual(saidIn(got), { outcome: 'my invoices' });
  refusedWith(await design(x, w, { interview: one.interview }), 'not_found', /.*/);
});

test('interview.older: one that the build before has begun goes on, with what it had', async (t) => {
  const { x, w, interview } = await begun(t, 'I want a bot for trips that writes to Anna', {
    fields: { outcome: heard('trips') },
  });
  await asks(x, w, interview, 'What must it never do?', 'never');
  reply(x, 'Spend my money');
  x.tx((tx) => {
    const key = `bot_interview:${interview}`;
    const now = JSON.parse(
      String(tx.prepare('SELECT value FROM meta WHERE key = ?').get([key])?.['value']),
    ) as {
      thread: string;
      wish: unknown;
      from: number;
      at: number;
      said: unknown;
      asked: { card: string }[];
    };
    const { thread, wish, from, at, said: places, asked } = now;
    const older = { thread, wish, from, at, said: places, open: [], asked: asked.map((a) => a.card) };
    tx.prepare('UPDATE meta SET value = ? WHERE key = ?').run([JSON.stringify(older), key]);
  });
  const later = await filled(x, w, {
    interview,
    fields: { people: heard('writes to Anna'), never: says('It buys nothing', 'Spend my money') },
  });
  assert.deepEqual(saidIn(later), { outcome: 'trips', people: 'writes to Anna', never: 'Spend my money' });
  assert.equal(later.questionsLeft, 5);
});

test('interview.spelling: the same words are found however they are written, in every script', async (t) => {
  const x = await designerLab(t);
  const tries: [message: string, quote: string, stands?: string][] = [
    [
      'Ein Bot f\u0075\u0308r Zo\u0065\u0308 und ihre Reisen',
      'f\u00fcr Zo\u00eb',
      'f\u0075\u0308r Zo\u0065\u0308',
    ],
    ['A bot for Anna’s trips', "Anna's trips", 'Anna’s trips'],
    ["A bot for Anna's trips", 'Anna’s trips', "Anna's trips"],
    ['A bot for “big” trips', '"big" trips', '“big” trips'],
    ['A bot for e\u2011mail and trips', 'e-mail and trips', 'e\u2011mail and trips'],
    ['A bot for\u00a0my trips', 'for my trips'],
    ['旅行を比較するボットを作って', '旅行を比較する'],
    ['帮我做一个比较火车票的机器人', '比较火车票'],
    ['สร้างบอทเปรียบเทียบตั๋วรถไฟให้ฉัน', 'เปรียบเทียบตั๋วรถไฟ'],
  ];
  const got: Record<string, unknown> = {};
  const want: Record<string, unknown> = {};
  for (const [message, quote, stands = quote] of tries) {
    const w = await x.atWork({ thread: x.thread('work'), words: message });
    got[message] = saidIn(await filled(x, w, { wish: message, fields: { outcome: heard(quote) } }));
    want[message] = { outcome: stands };
    await w.end();
  }
  assert.deepEqual(got, want);
});

test('interview.moves: a message that is changed later takes its places with it, and what is gone is open', async (t) => {
  const { x, w, interview } = await begun(
    t,
    'The door opens with otter. I want a bot for trips that writes to Anna',
    { fields: { outcome: heard('trips'), people: heard('writes to Anna') } },
  );
  const id = messageWith(x, 'otter');
  reworded(x, id, 'The door opens with [vault: Note]. I want a bot for trips that writes to Anna');
  const moved = await filled(x, w, { interview });
  assert.deepEqual(saidIn(moved), { outcome: 'trips', people: 'writes to Anna' });
  reworded(x, id, 'The door opens with [vault: Note]. I want a bot for trips that writes to [vault: Name]');
  const gone = await filled(x, w, { interview });
  assert.deepEqual([saidIn(gone), gone.open], [{ outcome: 'trips' }, ['people']]);
  assert.equal(gone.defaults.people, undefined, 'nor is what the model made of it a guess');
});

test('interview.moves: so does an answer on a card', async (t) => {
  const { x, w, interview } = await begun(t, 'I want a bot for trips');
  await asks(x, w, interview, 'Whom may it write to?', 'people');
  reply(x, 'With otter as the word, only to Anna');
  await filled(x, w, { interview, fields: { people: heard('only to Anna') } });
  const card = x.cards('question').at(-1);
  x.tx((tx) => {
    tx.updateCard(String(card?.id), {
      body: { ...card?.body, answer: 'With [vault: Note] as the word, only to Anna' } as never,
    });
  });
  assert.equal(saidIn(await filled(x, w, { interview })).people, 'only to Anna');
});

test('interview.answer: an answer counts for what was asked, and stands beside its question', async (t) => {
  const { x, w, interview } = await begun(t, 'I want a bot for trips');
  await asks(x, w, interview, 'What must it never do?', 'never');
  reply(x, 'Write to Anna');
  const got = await filled(x, w, {
    interview,
    fields: { people: heard('Write to Anna'), never: heard('Write to Anna') },
  });
  assert.deepEqual(saidIn(got), { never: 'Write to Anna' });
  assert.match(got.note, /not said: people\./);
  const { question } = got.said.never as { question?: string };
  assert.equal(question, 'What must it never do?');
});

test('interview.create: no bot is made before its use is said, nor with an id that is not of this chat', async (t) => {
  const { x, w, interview } = await begun(t, 'Make me a bot, just for me');
  const shown = await x.show(w, draft());
  const no = async (more: JsonObject, code: string, why: RegExp): Promise<void> => {
    refusedWith(await x.ask(w, shown, more), code, why);
  };
  await no({ interview }, 'policy_blocked', /not said yet what this bot is for/);
  await no({ interview: 'nobody' }, 'not_found', /no such interview/);
  assert.equal(x.cards('approval').length, 0);
  refusedWith(await x.show(w, draft({ interview })), 'policy_blocked', /not said yet what this bot is for/);
  const elsewhere = await x.atWork({ thread: x.thread('personal'), words: 'A bot for my garden' });
  const { interview: other } = await filled(x, elsewhere, { wish: 'A bot for my garden' });
  await no({ interview: other }, 'not_found', /no such interview/);
});

test('interview.create: a draft of one interview is not signed for another', async (t) => {
  const wish = 'I want a bot for trips';
  const { x, w, interview } = await begun(t, wish, { fields: { outcome: heard('trips') } });
  const two = await filled(x, w, { wish, another: true, fields: { outcome: heard('trips') } });
  const shown = await x.show(w, draft({ interview }));
  refusedWith(
    await x.ask(w, shown, { interview: two.interview }),
    'invalid_argument',
    /the draft is of another interview/,
  );
  await design(x, w, { interview, drop: true });
  refusedWith(await x.ask(w, shown), 'not_found', /no such interview/);
});

test('interview.space: work or personal is no question in a chat that is in one of them', async (t) => {
  const { x, w, first, interview } = await begun(t, 'I want a bot for trips', {
    fields: { space: { open: true } },
  });
  assert.deepEqual([first.open, first.defaults.space], [['outcome'], 'the space of this chat, work']);
  const asked = await asks(x, w, interview, 'Work or personal?', 'space');
  refusedWith(asked, 'policy_blocked', /this chat is in one space, work/);
  assert.doesNotMatch(words(asked), /has said/);
  assert.equal(x.cards('question').length, 0);
});
