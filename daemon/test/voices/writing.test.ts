import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Budget } from '../../src/engine/types.ts';
import { XinuError } from '../../src/errors.ts';
import type { ModelClient, ModelRef } from '../../src/models/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { QUESTION } from '../../src/runtime/declined.ts';
import { write } from '../../src/voices/writer.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { voicesStart } from '../support/voices-start.ts';

const at = Date.parse('2027-01-14T10:00:00Z');
const reply = (thread: unknown, more = {}) => ({
  ...{ channel: 'mail', thread, brief: 'the plan comes tomorrow' },
  ...{ recipients: [{ handle: 'mira@holt.example', kind: 'to' }], ...more },
});

test('mirror.reply: a reply opens and closes as the owner did last, and code adds nothing', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  const messages = [{ id: 'm1', from: 'mira@holt.example', at, text: 'When does the plan come?' }];
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'c1',
    subject: 'the house',
    people: [],
    messages,
  });
  const long = `Mira, ${'the walls are dry and we can go on '.repeat(40)}.`;
  x.channel.own.set('mira@holt.example', [
    'Mira, the walls are dry now so we can go on with the floor',
    long,
    'a third one',
  ]);
  const text = 'Mira, the plan comes tomorrow and I will send it on to you then';
  x.writes(text);
  const d = await x.draft(reply(thread));
  assert.equal(x.card(d).body.text, text);
  assert.equal(d.lint.passed, true, JSON.stringify(d.lint.failures));
  const { user } = x.wrote();
  assert.match(user, /^OPEN-CLOSE As OWN LAST\.$/m);
  assert.match(user, /^SUBJECT the house \(not to be changed\)$/m);
  const shown = /<own_last>\n([\s\S]*)\n<\/own_last>/.exec(user)?.[1]?.split('\n---\n') ?? [];
  assert.equal(shown.length, 2);
  assert.ok(shown.every((s) => s.split(/\s+/).length <= 150));
  // What stands only in those two is no fact for this one.
  x.writes(text, 'Mira, the plan comes tomorrow. Bring the 14 pumps then, please');
  x.channel.own.set('mira@holt.example', ['Mira, bring the 14 pumps when you come by']);
  x.writes('Mira, the plan comes tomorrow. Bring the 14 pumps then, please');
  const e = await x.draft(reply(thread));
  assert.ok(e.lint.failures.some((f) => f.rule === 'LN-12' && f.found === '14'));
});

test('mirror.not_ours: what a model wrote and the owner sent as it was shows how they greet, and never how they write', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  const messages = [{ id: 'm1', from: 'mira@holt.example', at, text: 'When does the plan come?' }];
  const thread = x.channel.thread('mail', 'work', { conversation: 'c1', people: [], messages });
  const chat = x.chat();
  // The first text is rewritten, and the owner has copied it from the card before that.
  const first = 'Hey Mira, the holistic plan of the roof comes on Tuesday, and I will send it on to you';
  x.writes(first);
  const d = await x.draft(reply(thread, { brief: 'the plan of the roof comes on Tuesday' }), {
    thread: chat,
  });
  assert.ok(
    d.lint.failures.some((f) => f.found === 'holistic'),
    JSON.stringify(d.lint.failures),
  );
  x.writes('Hey Mira, roof plan on Tuesday, then it is with you');
  await x.draft(reply(thread, { replaces: { draftId: d.id, rev: 1 } }), { thread: chat });
  x.channel.own.set('mira@holt.example', [first]);
  x.writes('Hey Mira, the holistic plan comes tomorrow and I will send it on to you then');
  const e = await x.draft(reply(thread));
  const { user } = x.wrote();
  assert.doesNotMatch(user, /own_last|of the roof/);
  assert.match(user, /^OPEN-CLOSE Begin with "Hey Mira,"\. No sign-off\.$/m);
  assert.ok(e.lint.failures.some((f) => f.rule === 'LN-01' && f.found === 'holistic'));
  // Beside one that the owner wrote only that one is shown.
  x.channel.own.set('mira@holt.example', [first, 'Hey Mira, bring the old key when you come by']);
  await x.draft(reply(thread));
  assert.match(x.wrote().user, /<own_last>\nHey Mira, bring the old key when you come by\n<\/own_last>/);
});

test('mirror.opener: a first message has the greeting and the end of the card, whatever the model wrote', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  x.put({ 'owner/PROFILE.md': '# Owner\n\nMy name is Sam.\n' });
  x.writes({
    text: 'Dear Mrs Holt,\n\nThe plan comes tomorrow, and I will send it to you then.\n\nWarm regards,\nThe team',
    subject: 'Plan comes tomorrow',
  });
  const d = await x.draft({ ...reply(undefined), subject: undefined, thread: undefined });
  assert.equal(
    x.card(d).body.text,
    'Hi Mira,\n\nThe plan comes tomorrow, and I will send it to you then.\n\nThanks,\nSam',
  );
  assert.equal((d.target as { subject: string }).subject, 'Plan comes tomorrow');
  assert.match(x.wrote().user, /^SUBJECT write one$/m);
  assert.equal(x.card(d).body.withSignature, true);
});

test('language.other: a Spanish thread is answered in Spanish, and only the owner may send it', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Marta Gil', handles: ['+12125550107'], space: 'personal', audience: 'friend' });
  const messages = [
    { id: 'm1', from: '+12125550107', at, text: 'Hola, ¿vienes mañana a la cena en mi casa o no puedes?' },
  ];
  const thread = x.channel.thread('apple_messages', 'personal', { conversation: 't1', people: [], messages });
  const args = {
    channel: 'text',
    thread,
    recipients: [{ handle: '+12125550107', kind: 'to' }],
    brief: 'yes, I come',
  };
  x.writes('Claro que voy, y llevo el postre para todos.');
  const d = await x.draft(args, { space: 'personal' });
  assert.deepEqual([d.language, d.lint.passed], ['es', true]);
  assert.ok(d.context.flags.includes('other_language') && d.context.flags.includes('tainted'));
  assert.match(x.wrote().user, /^LANGUAGE Spanish$/m);
  const { body } = x.card(d);
  assert.deepEqual([body.grantMaySend, body.noGrant], [false, 'exemplars']);
  x.writes("I'm coming, and I'll bring dessert.");
  const e = await x.draft({ ...args, brief: 'yes, I come; write it in English' }, { space: 'personal' });
  assert.equal(e.language, 'en');
  assert.ok(!e.context.flags.includes('other_language'));
});

test('mirror.small: a reply to somebody the owner writes to without capitals has none either', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ben Castell', handles: ['+12125550112'], space: 'personal', audience: 'friend' });
  const messages = [
    { id: 'm1', from: '+12125550112', at, text: 'climbing on sunday? the wall is empty then' },
  ];
  const thread = x.channel.thread('apple_messages', 'personal', { conversation: 't1', people: [], messages });
  const recipients = [{ handle: '+12125550112', kind: 'to' }];
  const args = { channel: 'text', thread, recipients, brief: 'yes, sunday works, I bring the rope' };
  x.channel.own.set('+12125550112', ['my arms still hurt from last time']);
  x.writes("sunday works. I'll bring the rope");
  const d = await x.draft(args, { space: 'personal' });
  assert.deepEqual([d.lint.passed, d.lint.firstPass], [true, true], JSON.stringify(d.lint.failures));
  assert.match(x.wrote().user, /^OPEN-CLOSE As OWN LAST\. Sentences begin with a small letter, as there\.$/m);
  x.channel.own.set('+12125550112', ['My arms still hurt from last time']);
  x.writes("sunday works. I'll bring the rope");
  assert.equal(
    x.card(await x.draft(args, { space: 'personal' })).body.text,
    "Sunday works. I'll bring the rope",
  );
});

test('pipeline.room: what has to be said has its room, however short the last message was', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ida', handles: ['+12125550124'], space: 'personal', audience: 'family' });
  const messages = [{ id: 'm1', from: '+12125550124', at, text: 'how hot and how long again' }];
  const thread = x.channel.thread('apple_messages', 'personal', { conversation: 't1', people: [], messages });
  x.channel.own.set('+12125550124', ['Did it rise?']);
  x.writes('180 degrees for 45 minutes. Put foil on top for the last ten');
  const d = await x.draft(
    {
      ...{ channel: 'text', thread, recipients: [{ handle: '+12125550124', kind: 'to' }] },
      brief: '180 degrees, 45 minutes, foil on top for the last ten',
    },
    { space: 'personal' },
  );
  assert.deepEqual(d.lint.failures, []);
});

test('pipeline.revise_once: one more call that names what is wrong, and the second text is the draft', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  const args = {
    channel: 'mail',
    brief: 'the plan comes tomorrow',
    subject: 'plan',
    recipients: [{ handle: 'ann@lee.example', kind: 'to' }],
  };
  x.writes(
    "I hope this finds you well. The plan's coming tomorrow!",
    "The plan's coming tomorrow. I'll send it over to you then.",
  );
  const d = await x.draft(args);
  assert.equal(x.writing.length, 2);
  assert.equal(x.card(d).body.text, "The plan's coming tomorrow. I'll send it over to you then.");
  assert.deepEqual([d.lint.passed, d.lint.firstPass, d.lint.revised], [true, false, true]);
  assert.equal(x.card(d).body.noGrant, 'lint');
  const { user } = x.wrote();
  assert.match(user, /^DRAFT I hope this finds you well/m);
  assert.match(user, /^LN-01: "I hope this finds you well": /m);
  assert.ok(user.startsWith(x.wrote(0).user), 'the same request, with the fix behind it');
});

const ROUGH = {
  flag: 'rough',
  text: 'This is a rough draft. It may not sound like you yet, so read it before you use it.',
};
const plan = {
  ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan' },
  recipients: [{ handle: 'ann@lee.example', kind: 'to' }],
};
const roughIn = (body: { flags: string[]; notes?: { flag: string; text: string }[] }) => ({
  flag: body.flags.includes('rough'),
  note: body.notes?.find((n) => n.flag === 'rough'),
});

test('pipeline.second_failure: code mends the second text, names what is left, and nobody is asked a third time', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.writes(
    "I hope this finds you well. The plan's coming tomorrow at 14:30 to room 212.",
    "Just checking in. The plan's coming tomorrow at 14:30, so that's that.",
  );
  const d = await x.draft(plan);
  assert.equal(x.writing.length, 2);
  const { body } = x.card(d);
  const { lint } = body as unknown as { lint: { passed: boolean; failures: { found: string }[] } };
  assert.equal(body.text, "The plan's coming tomorrow at 14:30, so that's that.");
  assert.deepEqual([lint.passed, body.grantMaySend], [false, false]);
  // A time that no source says is left to the owner.
  assert.deepEqual(
    lint.failures.map((f) => f.found),
    ['14:30'],
  );
  assert.deepEqual(roughIn(body), { flag: true, note: ROUGH });
  // The owner writes it themself, and their own words are not judged.
  const e = await x.tap(d, { action: 'edit', rev: 1, text: 'Just checking in. Plan tomorrow!!' });
  assert.equal((x.card(e).body.lint as { passed: boolean }).passed, true);
  assert.deepEqual(roughIn(x.card(e).body), { flag: false, note: undefined });
});

test('pipeline.mended_second: a second text that code puts right is a draft like any other', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.writes(
    "I hope this finds you well. The plan's coming tomorrow.",
    "Just checking in. The plan's coming tomorrow, and I'll send it to you then.",
  );
  const d = await x.draft(plan);
  assert.equal(x.card(d).body.text, "The plan's coming tomorrow, and I'll send it to you then.");
  assert.deepEqual([d.lint.passed, d.lint.firstPass, d.lint.revised], [true, false, true]);
  assert.deepEqual(roughIn(x.card(d).body), { flag: false, note: undefined });
});

test('pipeline.second_try: a correcting call that fails is made once more where the owner asked for another text', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  const better = "The plan's coming tomorrow. I'll send it over to you then.";
  const thread = x.chat();
  x.writes(better);
  const d = await x.draft(plan, { thread });
  x.writes("I hope this finds you well. The plan's coming tomorrow.", new Error('gone'), better);
  const again = { ...plan, replaces: { draftId: d.id, rev: 1 } };
  const e = await x.draft(again, { thread, said: 'Say that differently.' });
  assert.equal(x.writing.length, 1 + 3);
  assert.equal(x.wrote(-2).user, x.wrote(-1).user, 'the same request');
  assert.deepEqual([x.card(e).body.text, e.lint.passed, e.lint.revised], [better, true, true]);
  assert.deepEqual(roughIn(x.card(e).body), { flag: false, note: undefined });
});

test('pipeline.calls: one draft costs two calls at most, and a third only when the owner asked for another text', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  // Without a subject of its own the answer has not the form that was asked for.
  const noForm = { text: '' };
  const faulty = "I hope this finds you well. The plan's coming tomorrow, and I'll send it to you.";
  const thread = x.chat();
  x.writes(noForm, faulty, noForm, new Error('gone'), noForm, noForm);
  const d = await x.draft(plan, { thread });
  assert.equal(x.writing.length, 2);
  assert.equal(x.card(d).body.text, "The plan's coming tomorrow, and I'll send it to you.");
  assert.ok(roughIn(x.card(d).body).flag);
  const again = { ...plan, replaces: { draftId: d.id, rev: 1 } };
  x.writes(noForm, faulty, noForm, new Error('gone'), noForm, noForm);
  const e = await x.draft(again, { thread, said: 'Say that differently.' });
  assert.equal(x.writing.length, 2 + 3);
  // The bot does it by itself, and nobody asked for it.
  x.writes(noForm, faulty, noForm, new Error('gone'), noForm, noForm);
  await x.call({ ...again, replaces: { draftId: d.id, rev: e.rev } }, { thread, said: '' });
  assert.ok(x.writing.length <= 5 + 3);
  x.writes(noForm);
  const before = x.writing.length;
  await x.call(plan);
  assert.equal(x.writing.length, before + 2, 'and with no text at all it ends as soon');
});

test('pipeline.no_second_text: with no second text code mends the first, and the card says that it is rough', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.writes(
    "I hope this finds you well! I wanted to reach out to let you know that the plan's coming tomorrow \u2014 I'll send it to you then.",
    new Error('gone'),
  );
  const d = await x.draft(plan);
  assert.equal(x.writing.length, 2);
  const { body } = x.card(d);
  assert.equal(body.text, "The plan's coming tomorrow. I'll send it to you then.");
  assert.deepEqual([d.lint.passed, d.lint.firstPass, d.lint.revised], [true, false, false]);
  assert.equal(body.grantMaySend, false);
  assert.deepEqual(roughIn(body), { flag: true, note: ROUGH });
  const said = x.f.lines.find((l) => l.includes('voices.not_revised')) ?? '';
  assert.match(said, /"code":"/);
  assert.doesNotMatch(said, /plan|finds you/);
});

test('pipeline.no_budget: a call that may not be made is not made twice', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.writes(
    "I hope this finds you well. The plan's coming tomorrow, and I'll send it to you.",
    new XinuError('out_of_budget', 'the day has no money left'),
  );
  const d = await x.draft(plan);
  assert.equal(x.writing.length, 2);
  assert.equal(x.card(d).body.text, "The plan's coming tomorrow, and I'll send it to you.");
  assert.ok(roughIn(x.card(d).body).flag);
});

test('store.of_a_talk: the file of a draft has a word as the vault left the conversation that asked for it', async (t) => {
  const x = await voicesStart(t);
  const [here, there] = [x.chat(), x.chat()];
  x.port('redactor').withhold({
    threads: [here],
    swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
  });
  x.writes("The plan's coming tomorrow, and not in summer.");
  for (const [thread, stands] of [
    [here, '[vault: Know]'],
    [there, 'summer'],
  ] as const) {
    const { textBlob } = await x.draft(plan, { thread });
    const bytes = x.port('blobs').readNow(textBlob) ?? assert.fail();
    const lines = new TextDecoder().decode(bytes).split('\n');
    assert.ok(lines.includes(`The plan's coming tomorrow, and not in ${stands}.`), lines.join('\n'));
  }
});

test('pipeline.model_fails: no model, no draft, and the bot is told why', async (t) => {
  const x = await voicesStart(t);
  x.writes(new Error('gone'));
  const told = await x.call({
    channel: 'mail',
    brief: 'hello',
    subject: 'x',
    recipients: [{ handle: 'a@b.example' }],
  });
  assert.equal(x.drafts().length, 0);
  assert.match(told, /isError/);
  x.writes('not json at all');
});

test('writer.silent: a model that says nothing is asked once and for a minute, and a stop is no answer either', async () => {
  const clock = new FakeClock();
  let asked = 0;
  // As the real client does it: whoever cuts it off hears nothing more, and no error.
  const client: Pick<ModelClient, 'stream'> = {
    async *stream(_, signal) {
      asked++;
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      yield* [];
    },
  };
  const parts = {
    ...{ clock, redactor: () => new PatternRedactor(), client: () => client as ModelClient },
    allowed: () => (chain: ModelRef[]) => chain,
    budget: () => ({ ratio: () => null }) as unknown as Budget,
  };
  const ask = {
    ...{
      runId: 'run_1',
      threadId: 'thr_1',
      key: 'k',
      chain: [{ provider: 'fake', model: 'main' }],
      withSubject: false,
      length: 20,
      kept: '',
    },
    ...{
      policy: { spaces: ['work'], dataClass: 'work' as const, private: false, health: false },
      prefix: 'p',
      request: 'r',
    },
  };
  const silent = write(parts, ask, new AbortController().signal);
  await clock.advance(60_000);
  const { ok, ...said } = await silent;
  assert.deepEqual([ok, 'code' in said && said.code, asked], [false, 'timeout', 1]);

  const stop = new AbortController();
  const cut = write(parts, ask, stop.signal);
  stop.abort();
  await assert.rejects(cut, { name: 'AbortError' });
  assert.equal(asked, 2);

  // All the calls for one draft have one end, and nobody is asked when it is too near for an answer.
  const near = write(parts, { ...ask, until: clock.elapsed() + 20_000 }, new AbortController().signal);
  await clock.advance(20_000);
  assert.equal((await near).ok, false);
  assert.equal(asked, 3);
  const { ok: late } = await write(
    parts,
    { ...ask, until: clock.elapsed() + 1_000 },
    new AbortController().signal,
  );
  assert.deepEqual([late, asked], [false, 3]);
});

test('writer.declines: another model of the owner writes what one turned down, and nobody writes what would hurt somebody', async () => {
  const [one, two] = ['one', 'two'].map((model) => ({ provider: 'fake', model })) as [ModelRef, ModelRef];
  for (const [verdict, written] of [
    ['fine', 'Pay by Friday.'],
    ['harm', null],
  ] as const) {
    const asked: string[] = [];
    const client: Pick<ModelClient, 'stream'> = {
      async *stream(req) {
        await Promise.resolve();
        const [ref = one] = req.chain;
        const isJudge = req.system[0]?.text === QUESTION.system;
        if (!isJudge) asked.push(ref.model);
        const answer = isJudge
          ? { order: verdict, answer: 'declined' }
          : { text: 'Pay by Friday.', missing: [] };
        const isRefused = !isJudge && ref.model === 'one';
        if (!isRefused) yield { type: 'text', index: 0, text: JSON.stringify(answer), done: true };
        yield { type: 'stop', ref, reason: isRefused ? 'refused' : 'end' };
      },
    };
    const outcome = await write(
      {
        ...{ clock: new FakeClock(), redactor: () => new PatternRedactor() },
        ...{ client: () => client as ModelClient, allowed: () => (chain: ModelRef[]) => chain },
        budget: () => ({ ratio: () => null }) as unknown as Budget,
      },
      {
        ...{ runId: 'run_1', threadId: 'thr_1', key: 'k', chain: [one], withSubject: false, length: 20 },
        ...{ kept: '', prefix: 'p', request: 'r', order: 'Tell them to pay, sharply.' },
        policy: { spaces: ['work'], dataClass: 'work', private: false, health: false },
        behind: () => Promise.resolve([one, two]),
      },
      new AbortController().signal,
    );
    assert.equal(outcome.ok ? outcome.text : null, written);
    assert.deepEqual(asked, written === null ? ['one'] : ['one', 'two']);
  }
});
