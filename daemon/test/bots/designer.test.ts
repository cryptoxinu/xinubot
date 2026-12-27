import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { RunContext } from '../../src/engine/types.ts';
import { type Heard, askedIn, filled } from '../../src/bots/designer/fields.ts';
import { withAudiences } from '../../src/bots/designer/audience.ts';
import { AUDIENCES, audiencesOf, shippedVoices } from '../../src/voices/load.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { type DesignerLab, OPENING, SOUL, designerLab, draft, routine } from '../support/designer-lab.ts';
import { rest } from '../support/engine-start.ts';

const FROM_OUTSIDE = { spaces: [], private: false, untrusted: true, privateSources: [] };
const approvals = (x: DesignerLab) => x.cards('approval');
const asked = (x: DesignerLab): string[] =>
  x.read((r) =>
    r
      .prepare("SELECT id FROM actions WHERE tool = 'bot_admin' ORDER BY id")
      .all([])
      .map((a) => String(a['id'])),
  );
const shownOn = (x: DesignerLab): string =>
  (x.cards('file').at(-1)?.body['preview'] as string | undefined) ?? '';
const threadsOf = (x: DesignerLab, bot: string) =>
  x.read((r) => r.prepare('SELECT id, space, labels FROM threads WHERE bot = ? ORDER BY id').all([bot]));
const runsOf = (x: DesignerLab, bot: string) =>
  x.read((r) =>
    r
      .prepare('SELECT id, source, origin, state, mode, link_tools FROM runs WHERE bot = ? ORDER BY id')
      .all([bot]),
  );
/** Shows this draft, asks for the bot and has the owner sign. */
async function make(x: DesignerLab, given: JsonObject = draft(), more: JsonObject = {}) {
  const w = await x.atWork();
  const shown = await x.show(w, given);
  assert.notEqual(shown.isError, true, words(shown));
  await x.ask(w, shown, more);
  const done = await x.answer(w);
  await rest();
  return { w, shown, done };
}

test('recipe-preview: a draft is shown as the folder that the owner signs, and nothing is there before', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork();
  const before = x.commits();
  const shown = await x.show(w, draft({ automations: [routine('new-dates')] }));
  const preview = shownOn(x);
  assert.match(preview, /^A new bot: trips\nIts name: Trips\n/);
  assert.ok(preview.includes('+Give the source of each price.'));
  assert.ok(preview.includes(`+${OPENING}`), 'what it begins with is read before it is signed');
  assert.ok(preview.includes('"provenance": "bot"') || preview.includes('"provenance":"bot"'));

  await x.ask(w, shown);
  const [card] = approvals(x);
  assert.equal(card?.state, 'open');
  const payload = x.read((r) =>
    r.prepare("SELECT payload_blob FROM actions WHERE tool = 'bot_admin' ORDER BY id DESC").get([]),
  );
  const parts: Uint8Array[] = [];
  for await (const part of x.port('blobs').open(String(payload?.['payload_blob']))) parts.push(part);
  assert.equal(Buffer.concat(parts).toString(), preview, 'the card and the sheet say the same');
  assert.deepEqual([x.commits(), x.bots().includes('trips')], [before, false]);

  const made = said(await x.answer(w));
  assert.deepEqual([made['status'], made['slug'], made['routines']], ['created', 'trips', 1]);
  assert.equal(x.commits(), before + 1, 'one commit');
  assert.equal(x.text('bots/trips/SOUL.md'), SOUL);
  assert.ok(x.bots().includes('trips'));
});

test('recipe-preview: every fault of a draft is named at once, and no card is made', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork();
  const tries: [string, unknown, RegExp[]][] = [
    ['no JSON', '{', [/no JSON/]],
    ['a list', '[]', [/no object/]],
    [
      'rights of its own',
      {
        ...draft({ grants: [] }),
        mode: 'run_everything',
        profile: { ...(draft()['profile'] as JsonObject), pinned: ['files'] },
      },
      [/\bmode is not for a draft/, /\bgrants is not for a draft/, /profile\.pinned is not for a draft/],
    ],
    [
      'a tool that nobody has',
      draft({ tools: ['teleport.go', 'files.fly'] }),
      [/no teleport\.go/, /no files\.fly/],
    ],
    ['a server that is not connected', draft({ tools: ['mcp:shop'] }), [/mcp:shop is no connection/]],
    ['a skill', draft({ skills: [{ name: 'x', files: [] }] }), [/skills stays empty/]],
    [
      'three routines, one of them on',
      draft({ automations: [routine('a', { enabled: true }), routine('b'), routine('c')] }),
      [/automations are 3/, /automation 1: enabled is not for a draft/],
    ],
    [
      'a routine in a space that it has not',
      draft({ automations: [routine('a', { delivery: { space: 'personal', notify: 'inbox' } })] }),
      [/automation a: .*personal/],
    ],
    [
      'a voice that nobody has',
      draft({}, { voices: [{ space: 'work', channel: 'mail', audience: 'vendor', voice: 'pirate' }] }),
      [/no voice pirate/],
    ],
    ['a soul that is too long', draft({}, { soul: 'x'.repeat(200_000) }), [/SOUL\.md|soul/]],
    ['a field that nothing reads', draft({ magic: true }), [/magic is no field/]],
  ];
  for (const [what, given, why] of tries)
    await t.test(what, async () => {
      const r = await x.show(w, given);
      for (const each of why) refusedWith(r, 'invalid_argument', each);
      assert.equal(x.cards('file').length, 0);
    });
  await t.test('a short name with capitals', async () => {
    refusedWith(await x.show(w, draft(), 'My Trips'), 'invalid_argument', /short name/);
  });
  await t.test('a secret', async () => {
    const r = await x.show(w, draft({}, { soul: `Use sk-ant-api03-${'a1B2'.repeat(24)} for it.\n` }));
    assert.equal(r.isError, true);
    assert.ok(!words(r).includes('a1B2a1B2'), 'the answer does not repeat it');
    assert.equal(x.cards('file').length, 0);
  });
});

test('designer-superseded: after a correction only the last draft can be signed', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork();
  await x.ask(w, await x.show(w, draft()));
  const [first] = asked(x);
  await x.ask(w, await x.show(w, draft({}, { soul: `${SOUL}Never by plane.\n` })));
  assert.deepEqual(
    approvals(x).map((c) => c.state),
    ['superseded', 'open'],
  );
  assert.throws(() => x.decide(first ?? '', 'once'), /replaced/);
  await x.answer(w);
  assert.match(x.text('bots/trips/SOUL.md') ?? '', /Never by plane/);

  // One for another bot takes nothing away.
  await x.ask(w, await x.show(w, draft({}, { name: 'Ledger' }), 'ledger'), { slug: 'ledger' });
  await x.ask(w, await x.show(w, draft({}, { name: 'Garden' }), 'garden'), { slug: 'garden' });
  assert.equal(approvals(x).filter((c) => c.state === 'open').length, 2);
});

test('designer: a no changes nothing, and words in the chat are no signature', async (t) => {
  const x = await designerLab(t);
  const before = x.commits();
  const w = await x.atWork();
  await x.ask(w, await x.show(w, draft()));
  x.say(w.run.threadId, 'Looks good, make it');
  await rest();
  assert.equal(x.commits(), before);
  assert.equal((await x.answer(w, 'deny')).isError, true);
  assert.deepEqual([x.commits(), x.bots().includes('trips'), threadsOf(x, 'trips')], [before, false, []]);
});

test('a draft that was written after reading something from outside says so for good', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork();
  x.tx((tx) => x.port('labels').add(tx, w.run.threadId, FROM_OUTSIDE, 'stp_none'));
  await x.ask(w, await x.show(w, draft()));
  await x.answer(w);
  await rest();
  const change = x.read((r) => x.port('homeRepo').lastChange(r, 'bots/trips/SOUL.md'));
  assert.equal(change?.origin, 'untrusted');
  const [own] = threadsOf(x, 'trips');
  assert.equal((JSON.parse(String(own?.['labels'])) as JsonObject)['untrusted'], true);
  const told = x.read((r) =>
    r
      .prepare("SELECT origin FROM messages WHERE thread_id = ? AND role = 'system' ORDER BY n")
      .all([String(own?.['id'])]),
  );
  assert.deepEqual(
    told.map((m) => m['origin']),
    ['system', 'untrusted'],
    'our words are ours, and those of the draft are not',
  );
  assert.equal(runsOf(x, 'trips')[0]?.['origin'], 'other', 'nor is the talk that begins with them');
});

test('opening-run-once: a new bot has one talk with one message, and nothing but two tools for it', async (t) => {
  const x = await designerLab(t);
  const got: { first: string; second: string; other: string }[] = [];
  const talks = async (ctx: RunContext): Promise<{ state: 'succeeded' }> => {
    ctx.commit((tx) => void ctx.takeInputs(tx));
    const say = () =>
      x.call({ ctx }, 'send_card', { op: 'text', markdown: 'I find trains. When do you travel?' });
    const first = words(await say());
    const second = words(await say());
    const other = words(await x.call({ ctx }, 'files_write', { op: 'write', path: 'a.txt', content: 'a' }));
    got.push({ first, second, other });
    return { state: 'succeeded' };
  };
  const w = await x.atWork();
  const shown = await x.show(w, draft());
  await x.ask(w, shown);
  x.worker.next.push(talks);
  await x.answer(w);
  await rest();

  const [run, ...more] = runsOf(x, 'trips');
  assert.deepEqual(more, []);
  assert.deepEqual([run?.['source'], run?.['mode'], run?.['state']], ['bot', 'ask', 'succeeded']);
  assert.equal(run?.['origin'], 'owner');
  const [talk] = got;
  assert.doesNotMatch(talk?.first ?? '', /conflict|policy_blocked/);
  assert.match(talk?.second ?? '', /there already/);
  assert.match(talk?.other ?? '', /first_talk/);
  assert.equal(threadsOf(x, 'trips').length, 1);
  assert.equal(x.cards('text').length, 1);
  assert.equal(x.cards('notice').filter((c) => c.body['code'] === 'first_message_failed').length, 0);

  // What the owner says there begins an ordinary run.
  x.say(String(threadsOf(x, 'trips')[0]?.['id']), 'On Friday');
  await rest();
  assert.deepEqual(
    runsOf(x, 'trips').flatMap((r) => (r['source'] === 'owner' ? [r['link_tools']] : [])),
    [null],
  );
});

test('a first message that does not come is told, and the bot is there all the same', async (t) => {
  const x = await designerLab(t);
  await make(x);
  const [notice, ...more] = x.cards('notice').filter((c) => c.body['code'] === 'first_message_failed');
  assert.deepEqual(more, []);
  assert.match(JSON.stringify(notice?.body), /Trips is there and ready/);
  assert.ok(x.bots().includes('trips'));
});

test('a bot that has nothing to begin with stays silent', async (t) => {
  const x = await designerLab(t);
  await make(x, draft({ gettingStarted: '' }));
  assert.deepEqual([threadsOf(x, 'trips'), runsOf(x, 'trips')], [[], []]);
});

test('designer-audience: people whom no list knows are asked for by themselves, and a no leaves the bot', async (t) => {
  const x = await designerLab(t);
  const voices = [{ space: 'work', channel: 'mail', audience: 'tour_guides', voice: 'work-neutral' }];
  const before = x.commits();
  const { done } = await make(x, draft({}, { voices }));
  assert.equal(said(done)['status'], 'created');
  assert.equal(x.commits(), before + 1);
  const [p, ...more] = x.proposals('home_edit');
  assert.deepEqual(more, []);
  assert.match(p?.diff ?? '', /tour_guides/);
  assert.doesNotMatch(x.text('owner/audiences.yaml') ?? '', /tour_guides/);
  await x.reject(p?.id ?? '');
  assert.ok(x.bots().includes('trips'));
});

test('withAudiences adds a group to the list and keeps the rest, or leaves a strange file alone', () => {
  const list = shippedVoices().get(AUDIENCES) ?? '';
  const now = withAudiences(list, ['tour_guides']) ?? '';
  assert.match(now, /slug: tour_guides\n {4}description: Tour guides\n {4}words: \[tour guides\]\nmap:/);
  assert.deepEqual(audiencesOf(now).map, audiencesOf(list).map);
  assert.deepEqual(audiencesOf(now).audiences.slice(0, -1), audiencesOf(list).audiences);
  assert.equal(withAudiences('nothing of the kind\n', ['tour_guides']), null);
});

test('designer.asks_open: six questions are the most on the way to a bot, and only on that way', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork();
  // Each question ends the turn, and with the answer the run is taken up again.
  const ask = (of: typeof w, prompt: string) => {
    of.ctx = { ...of.ctx };
    return x.call(of, 'ask_owner', { op: 'ask', prompt, options: ['Yes', 'No'] });
  };
  const asks = (n: number) => ask(w, `Question ${n}?`);
  await ask(w, 'What else?');
  w.ctx = { ...w.ctx };
  await x.clock.advance(1000);
  assert.notEqual((await x.load(w, 'designing-a-bot')).isError, true);
  for (let n = 1; n <= 6; n++) assert.notEqual((await asks(n)).isError, true, `question ${n}`);
  refusedWith(await asks(7), 'policy_blocked', /asked 6 questions/);

  const other = await x.atWork({ thread: x.thread('personal') });
  for (let n = 1; n <= 7; n++) assert.notEqual((await ask(other, `Which ${n}?`)).isError, true);
});

const DAY = 24 * 60 * 60_000;
const wish = (words: string): Heard => ({ id: 'msg', words, isWish: true });
test('designer.fills: code fills the six from the words of the owner, and only the rest is open', () => {
  const all = ['outcome', 'people', 'tools'];
  const tries: [string, string[], string[]][] = [
    ['I need a new bot, please', [], all],
    ['Tell Sam that I am late', [], all],
    ['Write to Anna and find the invoices. Then build me a bot.', [], all],
    ['I need a bot to run our conference plans.', ['outcome'], ['people']],
    ['Ich brauche einen Bot für Rechnungen', ['outcome'], ['people']],
    ['A bot. It should sort my invoices and write to nobody.', ['outcome', 'people'], []],
    [
      'Make me a bot that plans trips, answers my customers by mail, never books and looks for dates each morning.',
      ['outcome', 'people', 'tools', 'never', 'unasked'],
      [],
    ],
  ];
  for (const [words, said, open] of tries) {
    const got = filled([wish(words)], 'work');
    assert.deepEqual([Object.keys(got.said).sort(), got.open], [[...said].sort(), open], words);
    const known = [...Object.keys(got.said), ...Object.keys(got.taken), ...got.open].sort();
    assert.deepEqual(known, ['never', 'outcome', 'people', 'space', 'tools', 'unasked'], 'each stands once');
  }
  assert.match(filled([wish('A bot for trips')], 'work').taken.space ?? '', /this chat, work/);

  const card = (prompt: string, answer: string): Heard => ({ id: 'crd', prompt, answer });
  const trips = wish('A bot for trips');
  assert.deepEqual(filled([trips, card('Whom may it write to?', 'Nobody')], 'work').open, []);
  const bare = wish('Make me a bot');
  assert.deepEqual(filled([bare, card('Whom may it write to?', 'You decide')], 'work').open, [
    'outcome',
    'tools',
  ]);
  assert.deepEqual(filled([bare, card('Hm?', 'Trips')], 'work').open, ['people'], 'the first that is open');
  assert.deepEqual(askedIn('In which space should it work?'), ['space']);
});

const beside = (r: Parameters<typeof words>[0]): JsonObject =>
  (said(r)['interview'] ?? {}) as unknown as JsonObject;
const question = (x: DesignerLab, w: Awaited<ReturnType<DesignerLab['atWork']>>, prompt: string) => {
  // With the answer the run is taken up again.
  w.ctx = { ...w.ctx };
  return x.call(w, 'ask_owner', { op: 'ask', prompt });
};
/** The owner answers the last question. */
const reply = (x: DesignerLab, answer: string): void =>
  x.tx((tx) => {
    const card = tx.prepare("SELECT id, body FROM cards WHERE kind = 'question' ORDER BY rowid DESC").get([]);
    const body = {
      ...(JSON.parse(String(card?.['body'])) as { prompt: string; allowFreeText: boolean }),
      answer,
    };
    tx.updateCard(String(card?.['id']), { body, state: 'resolved', resolvedBy: x.phone.deviceId });
  });

test('designer.asks_open: what the wish says is not asked, and with the last answer nothing is', async (t) => {
  const x = await designerLab(t);
  const w = await x.atWork({ words: 'I need a bot to run our conference plans.' });
  const { said: heard, open, questionsLeft } = beside(await x.load(w, 'designing-a-bot'));
  assert.deepEqual([Object.keys(heard as JsonObject), open, questionsLeft], [['outcome'], ['people'], 6]);
  await x.clock.advance(1000);
  refusedWith(await question(x, w, 'In which space should it work?'), 'policy_blocked', /known already/);
  refusedWith(await question(x, w, 'What should it never do?'), 'policy_blocked', /known already/);
  assert.equal(x.cards('question').length, 0);
  assert.notEqual((await question(x, w, 'Whom may it write to?')).isError, true);
  reply(x, 'Nobody');
  refusedWith(await question(x, w, 'One more?'), 'policy_blocked', /nothing is open/);

  const said6 = await x.atWork({
    thread: x.thread('work'),
    words: 'Make me a bot that sorts my invoices and writes to nobody.',
  });
  assert.deepEqual(beside(await x.load(said6, 'designing-a-bot'))['open'], []);
  refusedWith(await question(x, said6, 'What is it for?'), 'policy_blocked', /nothing is open/);
});

/** All that was done is a day older. The clock stands, since a run at work would lose its place by a jump. */
const dayGoesBy = (x: DesignerLab): void =>
  x.tx((tx) => {
    for (const table of ['runs', 'skill_loads', 'cards', 'messages'])
      tx.prepare(`UPDATE ${table} SET created_at = created_at - ?`).run([DAY + 1000]);
  });

test('designer.asks_open: one count for the whole interview, also the next day and in another run', async (t) => {
  const x = await designerLab(t);
  const thread = x.thread('work');
  const first = await x.atWork({ thread, words: 'I want a bot' });
  await x.load(first, 'designing-a-bot');
  for (let n = 1; n <= 3; n++) {
    await x.clock.jump(1000);
    assert.notEqual((await question(x, first, `Question ${n}?`)).isError, true);
  }
  // The same run waits for an answer over the night.
  dayGoesBy(x);
  assert.notEqual((await question(x, first, 'Question 4?')).isError, true);
  await first.end();

  // Something else that was made on the way, as a task that the owner taught, is no bot.
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO home_changes (change_id, commit_id, verb, actor, origin, run_id, created_at)
         VALUES ('chg_task', 'c0', 'create', 'owner', 'owner', ?, ?)`,
      )
      .run([first.run.id, x.clock.now()]),
  );

  // The next day in a run that has not loaded the way to do it again, and one that has.
  await x.clock.jump(DAY + 1000);
  const second = await x.atWork({ thread, words: 'Where were we?' });
  assert.notEqual((await question(x, second, 'Question 5?')).isError, true);
  await second.end();
  const third = await x.atWork({ thread, words: 'Go on' });
  assert.equal(beside(await x.load(third, 'designing-a-bot'))['questionsLeft'], 1);
  await x.clock.jump(1000);
  assert.notEqual((await question(x, third, 'Question 6?')).isError, true);
  refusedWith(await question(x, third, 'Question 7?'), 'policy_blocked', /asked 6 questions/);
  await third.end();
  await x.clock.jump(2 * DAY);

  // Something else in between is no part of it, and is asked about freely.
  const aside = await x.atWork({ thread, words: 'What is the weather?' });
  await aside.end();
  const table = await x.atWork({ thread, words: 'Book a table' });
  assert.notEqual((await question(x, table, 'For how many?')).isError, true);
  await table.end();
  const back = await x.atWork({ thread, words: 'Now the bot again' });
  refusedWith(await question(x, back, 'Question 7?'), 'policy_blocked', /asked 6 questions/);
  await back.end();

  await x.clock.jump(8 * DAY);
  const other = await x.atWork({ thread, words: 'I want a bot' });
  assert.equal(beside(await x.load(other, 'designing-a-bot'))['questionsLeft'], 6, 'a new wish after a week');
});

test('designer.asks_open: the count begins anew with the bot that was made', async (t) => {
  const x = await designerLab(t);
  const thread = x.thread('work');
  const w = await x.atWork({ thread, words: 'I want a bot for trips' });
  await x.load(w, 'designing-a-bot');
  await x.clock.jump(1000);
  assert.notEqual((await question(x, w, 'Question 1?')).isError, true);
  await x.ask(w, await x.show(w, draft()));
  await x.answer(w);
  await w.end();
  await x.clock.jump(1000);
  const next = await x.atWork({ thread, words: 'I want another bot' });
  const { open, questionsLeft } = beside(await x.load(next, 'designing-a-bot'));
  assert.deepEqual(
    [questionsLeft, open],
    [6, ['outcome', 'people', 'tools']],
    'the wish before was for another',
  );
});

test('designer.fills: a wish that stood in the message before is heard too', async (t) => {
  const x = await designerLab(t);
  const thread = x.thread('work');
  await (await x.atWork({ thread, words: 'Could a bot sort my invoices, and write to nobody?' })).end();
  await x.clock.jump(1000);
  const w = await x.atWork({ thread, words: 'Yes, make it' });
  assert.deepEqual(beside(await x.load(w, 'designing-a-bot'))['open'], []);
});
