import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { RunContext } from '../../src/engine/types.ts';
import { withAudiences } from '../../src/bots/designer/audience.ts';
import type { Fields, Known } from '../../src/bots/designer/interview.ts';
import type { DesignArgs } from '../../src/tools/bot-admin/design.ts';
import { AUDIENCES, audiencesOf, shippedVoices } from '../../src/voices/load.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { type DesignerLab, OPENING, SOUL, designerLab, draft, routine } from '../support/designer-lab.ts';
import { type AtWork, rest } from '../support/engine-start.ts';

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

const DAY = 24 * 60 * 60_000;
const design = (x: DesignerLab, w: AtWork, args: DesignArgs) => {
  // With an answer the run is taken up again.
  w.ctx = { ...w.ctx };
  return x.call(w, 'tool_call', {
    ...{ op: 'call', name: 'bot_admin', operation: 'design' },
    args: args as unknown as JsonObject,
  });
};
/** What is known after this call. */
const filled = async (x: DesignerLab, w: AtWork, args: DesignArgs) =>
  said(await design(x, w, args)) as unknown as Known & { note: string };
const listed = async (x: DesignerLab, w: AtWork): Promise<Known[]> =>
  said(await design(x, w, {}))['interviews'] as unknown as Known[];
const asks = (x: DesignerLab, w: AtWork, interview: string, prompt: string, ...fields: string[]) =>
  design(x, w, { interview, ask: { prompt, fields } } as DesignArgs);
const plainly = (x: DesignerLab, w: AtWork, prompt: string) => {
  w.ctx = { ...w.ctx };
  return x.call(w, 'ask_owner', { op: 'ask', prompt });
};
/** The last question gets this answer, from the phone of the owner unless `more` says who gave it. */
const reply = (x: DesignerLab, answer: string, by = x.phone.deviceId, more: JsonObject = {}): void =>
  x.tx((tx) => {
    const card = tx.prepare("SELECT id, body FROM cards WHERE kind = 'question' ORDER BY rowid DESC").get([]);
    const body = {
      ...(JSON.parse(String(card?.['body'])) as { prompt: string; allowFreeText: boolean }),
      ...{ answer, ...more },
    };
    tx.updateCard(String(card?.['id']), { body, state: 'resolved', resolvedBy: by });
  });
const heard = (words: string) => ({ said: { value: 'as they said', words } });

test('design.fields: what the owner has said, in English and German, with right and wrong answers of a model', async (t) => {
  const x = await designerLab(t);
  const tries: {
    wish: string;
    fields: Fields;
    said: Partial<Record<string, string>>;
    open?: string[];
    wrong?: RegExp;
  }[] = [
    {
      wish: 'Make me a bot named Luna, just for me.',
      fields: { people: heard('just for me'), outcome: { open: true } },
      ...{ said: { people: 'just for me' }, open: ['outcome'] },
    },
    {
      wish: 'Mach mir einen Bot nur für mich.',
      // A job has no default, and one that nobody has named is none.
      fields: { people: heard('nur für mich'), outcome: { default: 'hilft im Alltag' } },
      ...{ said: { people: 'nur für mich' }, open: ['outcome'] },
    },
    {
      wish: 'Make me a bot named Luna, just for me.',
      fields: { outcome: heard('helps me every day'), unasked: heard('every day') },
      ...{ said: {}, open: ['outcome'], wrong: /so it is not said: outcome, unasked\./ },
    },
    {
      wish: 'Make me a bot that emails Alice every Friday.',
      fields: { outcome: heard('emails Alice'), people: heard('Alice'), unasked: heard('every Friday') },
      said: { outcome: 'emails Alice', people: 'Alice', unasked: 'every Friday' },
    },
    {
      wish: 'Bau mir einen Bot, der Anna jeden Freitag eine E-Mail schickt.',
      fields: {
        ...{ outcome: heard('Anna jeden Freitag eine E-Mail schickt'), people: heard('Anna') },
        unasked: heard('jeden  freitag'),
      },
      said: {
        ...{ outcome: 'Anna jeden Freitag eine E-Mail schickt', people: 'Anna' },
        unasked: 'jeden Freitag',
      },
    },
    {
      wish: 'Bau mir einen Bot, der Anna jeden Freitag eine E-Mail schickt.',
      // A part of a word is not a word of theirs.
      fields: { outcome: heard('E-Mail schickt'), people: heard('Ann') },
      ...{ said: { outcome: 'E-Mail schickt' }, wrong: /not said: people\./ },
    },
    {
      wish: 'Make me an invoice bot.',
      fields: { outcome: heard('invoice bot') },
      said: { outcome: 'invoice bot' },
    },
  ];
  for (const { wish, fields, said: want, open = [], wrong } of tries) {
    const w = await x.atWork({ thread: x.thread('work'), words: wish });
    const got = await filled(x, w, { wish, fields });
    assert.deepEqual([got.wish, got.said, got.open], [wish, want, open], wish);
    const all = [...Object.keys(got.said), ...Object.keys(got.defaults), ...got.open].sort();
    assert.deepEqual(all, ['never', 'outcome', 'people', 'space', 'tools', 'unasked'], 'each stands once');
    assert.match(got.note, wrong ?? /^Ask/);
    assert.match(
      got.note,
      open.length === 0 ? /Ask nothing.* what you took as a default/ : /Ask what it is for/,
    );
    await w.end();
  }
  const kept = x.read((r) =>
    JSON.stringify(r.prepare("SELECT value FROM meta WHERE key GLOB 'bot_interview:*'").all([])),
  );
  assert.doesNotMatch(kept, /Alice|Anna|invoice|as they said/, 'places alone, and no word of the owner');
});

test('design.provenance: only what the owner typed or answered in this interview is said', async (t) => {
  const x = await designerLab(t);
  const quote = 'It writes to every customer on Monday morning with the prices of the coming week';
  const wish = 'Make me a bot for invoices';
  const w = await x.atWork({ words: `${wish}. Theirs says: "${quote}."\n> It never sleeps` });
  const { interview } = await filled(x, w, { wish, fields: { outcome: heard('invoices') } });
  const isSaid = async (words: string): Promise<boolean> => {
    const got = await filled(x, w, { interview, fields: { people: heard(words) } });
    return got.said.people !== undefined;
  };
  assert.equal(await isSaid('writes to every customer'), false, 'words of somebody else');
  assert.equal(await isSaid('never sleeps'), false, 'a quoted line');

  // An answer to a question that has nothing to do with it.
  await plainly(x, w, 'Who comes to dinner?');
  reply(x, 'Only my sister');
  assert.equal(await isSaid('Only my sister'), false, 'the card of another question');

  await asks(x, w, interview, 'Whom may it write to?', 'people');
  reply(x, 'Only my accountant', x.device('Terminal', { kind: 'cli' }).deviceId);
  assert.equal(await isSaid('Only my accountant'), false, 'a program is not the owner');
  await asks(x, w, interview, 'Whom, then?', 'people');
  reply(x, 'The one of last year', undefined, { answerRanges: [{ start: 0, end: 20, kind: 'pasted' }] });
  assert.equal(await isSaid('The one of last year'), false, 'an answer that was pasted');
  await asks(x, w, interview, 'Whom do you want it to write to?', 'people');
  reply(x, 'Nobody but me');
  assert.equal(await isSaid('Nobody but me'), true);
  // What a model says later takes nothing away that the owner has said.
  const later = await filled(x, w, { interview, fields: { people: { default: 'the customers' } } });
  assert.deepEqual([later.said.people, later.questionsLeft], ['Nobody but me', 3]);
});

test('design.own_answer: the interview goes on with the answer to its own question', async (t) => {
  const x = await designerLab(t);
  const wish = 'I want a bot for trips';
  const w = await x.atWork({ words: wish });
  const { interview } = await filled(x, w, { wish, fields: { outcome: heard('trips') } });
  const waits = await asks(x, w, interview, 'Whom may it write to?', 'people');
  const cardId = said(waits)['cardId'] as string;
  reply(x, 'Nobody but me');
  x.tx((tx) =>
    tx.putCard({
      ...{ kind: 'question', threadId: w.run.threadId, runId: w.run.id, createdBy: 'bot' },
      labels: { ...FROM_OUTSIDE, untrusted: false },
      body: { prompt: 'Who comes to dinner?', allowFreeText: true },
    }),
  );
  reply(x, 'Only my sister');
  w.ctx = { ...w.ctx, resumed: { ref: cardId, by: 'answer' } };
  const told = said(await x.goOn(w, waits.stepId));
  assert.deepEqual([told['interview'], told['cardId'], told['text']], [interview, cardId, 'Nobody but me']);
});

test('design.ask: refused are what is said and the seventh turn, and a question of its own is never held back', async (t) => {
  const x = await designerLab(t);
  const thread = x.thread('work');
  const wish = 'Bau mir einen Bot für die Arbeit';
  const first = await x.atWork({ thread, words: wish });
  const { interview } = await filled(x, first, { wish, fields: { space: heard('für die Arbeit') } });
  const no = async (...of: Parameters<typeof asks>) => {
    refusedWith(await asks(...of), 'policy_blocked', /the owner has said this .*space \(“für die Arbeit”\)/);
  };
  await no(x, first, interview, 'In welchem Bereich soll er arbeiten?', 'space');
  await no(x, first, interview, 'Wofür ist er, und in welchem Bereich?', 'outcome', 'space');
  assert.equal(x.cards('question').length, 0);
  for (let n = 1; n <= 3; n++) {
    const asked = await asks(x, first, interview, `Frage ${n}?`, n === 1 ? 'outcome' : 'tools');
    assert.deepEqual([asked.isError ?? false, said(asked)['interview']], [false, interview]);
  }
  await first.end();

  // Days later, after something else, in runs that have loaded nothing.
  await x.clock.jump(2 * DAY);
  await (await x.atWork({ thread, words: 'What is the weather?' })).end();
  const next = await x.atWork({ thread, words: 'Weiter' });
  assert.deepEqual(
    (await listed(x, next)).map((i) => [i.interview, i.questionsLeft]),
    [[interview, 3]],
  );
  for (let n = 4; n <= 6; n++)
    assert.notEqual((await asks(x, next, interview, `Frage ${n}?`, 'outcome')).isError, true);
  refusedWith(
    await asks(x, next, interview, 'Und noch etwas?', 'outcome'),
    'policy_blocked',
    /asked 6 questions/,
  );
  // Right after them, in the same run.
  assert.notEqual((await plainly(x, next, 'Book a table: for how many?')).isError, true);
  assert.equal((await listed(x, next))[0]?.questionsLeft, 0, 'and it is not counted');
});

test('design.two: two wishes are two interviews, also in one run and after one of the bots is made', async (t) => {
  const x = await designerLab(t);
  const words = 'I want a bot for trips that writes to nobody. And another bot for my invoices.';
  const w = await x.atWork({ words });
  const one = await filled(x, w, {
    wish: 'a bot for trips that writes to nobody',
    fields: { outcome: heard('trips'), people: heard('writes to nobody') },
  });
  const wish = 'another bot for my invoices';
  const two = await filled(x, w, { wish, fields: { outcome: heard('trips'), people: heard('nobody') } });
  assert.notEqual(one.interview, two.interview);
  assert.deepEqual([two.said, two.open], [{}, ['outcome']], 'the wish for the one says nothing of the other');
  const { interview } = two;
  for (let n = 1; n <= 6; n++) await asks(x, w, one.interview, `Trips ${n}?`, 'tools');
  reply(x, 'The timetable');
  refusedWith(await asks(x, w, one.interview, 'Trips 7?', 'tools'), 'policy_blocked', /asked 6/);
  const crossed = await filled(x, w, { interview, fields: { tools: heard('The timetable') } });
  assert.deepEqual(
    [crossed.said, crossed.questionsLeft],
    [{}, 6],
    'nor does an answer that was for the other',
  );

  await x.ask(w, await x.show(w, draft()), { interview: one.interview });
  assert.equal(said(await x.answer(w))['status'], 'created');
  assert.deepEqual(
    (await listed(x, w)).map((i) => i.interview),
    [interview],
    'it ends with its bot',
  );
  for (let n = 1; n <= 6; n++)
    assert.notEqual((await asks(x, w, interview, `Invoices ${n}?`, 'outcome')).isError, true);
  refusedWith(await asks(x, w, interview, 'Invoices 7?', 'outcome'), 'policy_blocked', /asked 6/);

  // The one that is left ends with the next bot that is drafted here, though nobody names it.
  await x.ask(w, await x.show(w, draft({}, { name: 'Ledger' }), 'ledger'), { slug: 'ledger' });
  assert.equal(said(await x.answer(w))['status'], 'created');
  assert.deepEqual(await listed(x, w), []);
});

test('design.rests: after a week without a word it is laid aside with its answers, and a dropped wish is gone', async (t) => {
  const x = await designerLab(t);
  const thread = x.thread('work');
  const wish = 'I want a bot for trips';
  const first = await x.atWork({ thread, words: wish });
  const { interview } = await filled(x, first, { wish, fields: { outcome: heard('trips') } });
  await asks(x, first, interview, 'Whom may it write to?', 'people');
  reply(x, 'Only me');
  await filled(x, first, { interview, fields: { people: heard('Only me') } });
  await first.end();
  await x.clock.jump(6 * DAY);
  const near = await x.atWork({ thread, words: 'Hello' });
  assert.equal((await listed(x, near))[0]?.laidAside, undefined);
  await near.end();
  await x.clock.jump(2 * DAY);

  const back = await x.atWork({ thread, words: 'I want a bot for my garden' });
  const [old, ...more] = await listed(x, back);
  assert.deepEqual([old?.laidAside, old?.said, more], [true, { outcome: 'trips', people: 'Only me' }, []]);
  const other = await filled(x, back, { wish: 'a bot for my garden', fields: {} });
  assert.deepEqual([other.said, other.questionsLeft], [{}, 6], 'a new wish is a new one');
  const again = await filled(x, back, { interview });
  assert.deepEqual([again.said, again.questionsLeft, again.laidAside], [old?.said, 5, undefined]);

  const elsewhere = await x.atWork({ thread: x.thread('personal'), words: 'And here?' });
  refusedWith(await design(x, elsewhere, { interview }), 'not_found', /no such interview/);
  assert.equal(said(await design(x, back, { interview, drop: true }))['status'], 'dropped');
  assert.deepEqual(
    (await listed(x, back)).map((i) => i.interview),
    [other.interview],
  );
});
