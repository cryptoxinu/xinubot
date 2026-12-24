import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Budget } from '../../src/engine/types.ts';
import type { ModelClient, ModelRef } from '../../src/models/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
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

test('pipeline.second_failure: the text goes to the owner with what is wrong in it, and nobody is asked a third time', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  const args = {
    channel: 'mail',
    brief: 'the plan comes tomorrow',
    subject: 'plan',
    recipients: [{ handle: 'ann@lee.example', kind: 'to' }],
  };
  x.writes(
    "I hope this finds you well. The plan's coming tomorrow.",
    "Just checking in. The plan's coming tomorrow, so that's that.",
  );
  const d = await x.draft(args);
  assert.equal(x.writing.length, 2);
  const { lint, grantMaySend } = x.card(d).body as unknown as {
    lint: { passed: boolean; failures: { found: string }[] };
    grantMaySend: boolean;
  };
  assert.deepEqual([lint.passed, grantMaySend], [false, false]);
  assert.deepEqual(
    lint.failures.map((f) => f.found),
    ['Just checking in'],
  );
  // The owner writes it themself, and their own words are not judged.
  const e = await x.tap(d, { action: 'edit', rev: 1, text: 'Just checking in. Plan tomorrow!!' });
  assert.equal((x.card(e).body.lint as { passed: boolean }).passed, true);
});

test('pipeline.no_second_text: the first text stays, says that it was not revised, and the log says why', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.writes("I hope this finds you well. The plan's coming tomorrow.", new Error('gone'));
  const d = await x.draft({
    channel: 'mail',
    brief: 'the plan comes tomorrow',
    subject: 'plan',
    recipients: [{ handle: 'ann@lee.example', kind: 'to' }],
  });
  assert.deepEqual([d.lint.passed, d.lint.firstPass, d.lint.revised], [false, false, false]);
  assert.equal(x.card(d).body.grantMaySend, false);
  const said = x.f.lines.find((l) => l.includes('voices.not_revised')) ?? '';
  assert.match(said, /"code":"/);
  assert.doesNotMatch(said, /plan|finds you/);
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
      key: 'k',
      chain: [{ provider: 'fake', model: 'main' }],
      withSubject: false,
      length: 20,
    },
    ...{
      policy: { spaces: ['work'], dataClass: 'work' as const, private: false },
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
});
