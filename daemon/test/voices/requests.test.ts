import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '../../src/models/types.ts';
import { wantedLanguage } from '../../src/voices/language.ts';
import { isHeldOut, ownWords } from '../../src/voices/samples.ts';
import { voicesModule } from '../../src/voices/module.ts';
import { calls, says } from '../support/loop-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { voicesStart } from '../support/voices-start.ts';

const at = Date.parse('2027-01-14T10:00:00Z');

test('language.wanted: a language is wanted only where the owner says how to write', () => {
  const wanted = {
    de: [
      'the plan comes on Friday; write it in German',
      'Answer in German, please, that the plan comes on Friday',
      'tell her in German that the plan comes on Friday',
      'text Tom in German: the plan comes on Friday',
      'the plan comes on Friday. In German please.',
      'the plan comes on Friday, in German',
      'put this into German for her',
      'write the message to Herr Vogel in German',
    ],
    fr: ['say it in French', 'reply to Camille in French that the date is free'],
    es: ['write to Inés in Spanish that the server is down until four'],
  };
  for (const [language, briefs] of Object.entries(wanted))
    for (const b of briefs) assert.equal(wantedLanguage(b), language, b);
  for (const b of [
    'tell Tom the contract in German is ready',
    'ask about the translation into French',
    'say I am in Spanish class until six',
    'tell him that the manual in German costs more',
    'write to Ann that the menu in French is on the table',
    'ask whether the course in Italian starts on Monday',
    'say that the film is in English',
    'the talk is in English, the slides follow',
  ])
    assert.equal(wantedLanguage(b), null, b);
});

test('language.first_mail: a first mail in a language without a card has a greeting and an end of its own', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  x.put({ 'owner/PROFILE.md': '# Owner\n\nMy name is Sam.\n' });
  const text = 'Hallo Mira,\n\nder Plan kommt am Freitag, ich schicke ihn dir dann.\n\nViele Grüße\nSam';
  x.writes({ text, subject: 'Der Plan' });
  const d = await x.draft({
    ...{ channel: 'mail', recipients: [{ handle: 'mira@holt.example', kind: 'to' }] },
    brief: 'the plan comes on Friday, I send it to her then; write it in German',
  });
  const { user } = x.wrote();
  assert.match(user, /^LANGUAGE German$/m);
  assert.match(user, /^OPEN-CLOSE Greet .* in LANGUAGE.*Sam/m);
  assert.doesNotMatch(user, /No greeting and no sign-off/);
  assert.equal(x.card(d).body.text, text);
});

test('language.reply: a German mail is answered in German, as the owner wrote there last', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  const messages = [
    {
      id: 'm1',
      from: 'mira@holt.example',
      at,
      text: 'Hallo Sam, wann kommt der Plan für das Haus bei uns an?',
    },
  ];
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'c1',
    subject: 'Haus',
    people: [],
    messages,
  });
  const text = 'Hallo Mira, der Plan kommt am Freitag, ich schicke ihn dir dann.';
  x.writes(text);
  const d = await x.draft({
    ...{ channel: 'mail', thread, recipients: [{ handle: 'mira@holt.example', kind: 'to' }] },
    brief: 'the plan comes on Friday, I send it to her then',
  });
  assert.deepEqual([d.language, x.card(d).body.text], ['de', text]);
  assert.match(x.wrote().user, /^LANGUAGE German$/m);
});

test('pipeline.verbatim_room: a long text that must stay word for word has its room', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  const kept = Array.from({ length: 5 }, (_, i) =>
    `clause ${i + 1} ${'the tenant pays for it '.repeat(41)}`.trim(),
  );
  const text = `Here are the five clauses.\n\n${kept.join('\n')}`;
  x.writes(text);
  const d = await x.draft({
    ...{ channel: 'mail', recipients: [{ handle: 'ann@lee.example', kind: 'to' }] },
    ...{ brief: 'the five clauses for the lease', verbatim: kept },
  });
  const words = kept.join(' ').split(/\s+/).length;
  const asked = Number(/^LENGTH about (\d+) words$/m.exec(x.wrote().user)?.[1]);
  assert.ok(asked >= words, `${asked} words for ${words}`);
  // A token is hardly ever shorter than three letters.
  const most = x.writing.at(-1)?.maxOutputTokens ?? 0;
  assert.ok(most >= kept.join('').length / 3, String(most));
  assert.ok(!d.lint.failures.some((f) => /words$/.test(f.found)), JSON.stringify(d.lint.failures));
});

test('pipeline.better: a second text that is worse than the first does not take its place', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  const args = {
    ...{ channel: 'mail', brief: 'the plan comes tomorrow after the meeting' },
    recipients: [{ handle: 'ann@lee.example', kind: 'to' }],
  };
  const first = "I hope this email finds you well. The plan's coming tomorrow after the meeting.";
  x.writes(
    first,
    "The plan's coming tomorrow at 9:45 after the meeting. It'll cost $3,000, and I hope this email finds you well.",
  );
  const d = await x.draft(args);
  assert.equal(x.writing.length, 2);
  const { text } = x.card(d).body;
  assert.doesNotMatch(text, /9:45|3,000/);
  assert.match(text, /tomorrow after the meeting/);
  assert.deepEqual([d.lint.revised, d.lint.rough], [false, true]);
  assert.ok(x.card(d).body.flags.includes('rough'));

  // One that is better, though not yet right, does.
  x.writes(
    "I hope this email finds you well. The plan's coming at 9:45.",
    "The plan's coming tomorrow at 9:45.",
  );
  const e = await x.draft(args);
  assert.match(x.card(e).body.text, /The plan's coming tomorrow at 9:45/);
  assert.equal(e.lint.revised, true);
});

test("samples.own_words: what stands below a header of another mail is not the owner's", () => {
  const own = 'Yes, Friday works for me.';
  for (const below of [
    'From: Nora Lind\nSent: Thursday, 14 January 2027 10:00\nTo: Sam\nSubject: Friday\n\nDoes Friday suit you?',
    'Von: Nora Lind\nGesendet: Donnerstag, 14. Januar 2027\nAn: Sam\n\nPasst Freitag?',
    'Begin forwarded message:\n\nFrom: Nora Lind\nDate: 14 January 2027\n\nDoes Friday suit you?',
    'On Thu, 14 Jan 2027 at 10:00, Nora Lind\n<nora@lind.example> wrote:\n\nDoes Friday suit you?',
    'On Thu, 14 Jan 2027 at 10:00, Nora Lind <nora@lind.example> wrote:\nDoes Friday suit you?',
  ])
    assert.equal(ownWords(`${own}\n\n${below}`), own, below);
  // The same words within a message are the owner's.
  for (const whole of [
    'On Sunday I saw her.\nShe looked well.\nAnd then she wrote: come by.',
    'Two trains go there.\nFrom: the north, or from the south.\nBoth are fine.',
  ])
    assert.equal(ownWords(whole), whole);
});

test("samples.machine: a text of a model does not come back as the owner's with one word changed", async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['UANN'], audience: 'colleague' });
  const text = 'The numbers for the north hall are in the folder, have a look before noon and call me.';
  x.writes(text);
  await x.draft({
    ...{ channel: 'slack', recipients: [{ handle: 'UANN', kind: 'to' }] },
    brief: 'the numbers for the north hall are in the folder, have a look before noon and call me',
  });
  const [one = '', two = ''] = Array.from({ length: 40 }, (_, i) => `c${i}`).filter((c) => !isHeldOut(c));
  const own = "Can't make the walk on Sunday, my knee is sore. Next week then?";
  const { offered, left } = x.port('voices').importSamples({
    ...{ space: 'work', channel: 'slack', audience: 'colleague' },
    items: [
      { conversation: one, text: text.replace('noon', 'lunch'), at, reply: false },
      { conversation: two, text: own, at, reply: false },
    ],
  });
  assert.deepEqual([offered.length, left.same], [1, 1]);
  const row = x.store.readTx((r) => r.prepare("SELECT diff FROM proposals WHERE kind = 'exemplar'").get());
  assert.ok(String(row?.['diff']).includes(own));
});

test('claims.owner_gave: a figure that the owner gave is no warning in Personal, and one nobody gave still is', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Tom', handles: ['+12125550112'], space: 'personal', audience: 'friend' });
  x.person({ name: 'Ann Lee', handles: ['UANN'], audience: 'colleague' });
  const args = {
    ...{ channel: 'text', recipients: [{ handle: '+12125550112', kind: 'to' }] },
    brief: 'I still owe him $20 for the taxi',
  };
  const here = { space: 'personal', said: 'Tell Tom that I still owe him $20 for the taxi.' };
  const claims = (d: { context: { flags: string[] } }): boolean => d.context.flags.includes('claim_open');
  x.writes('I still owe you $20 for the taxi');
  const d = await x.draft(args, here);
  assert.equal(claims(d), false);
  // The owner puts in a figure of their own; that needs nobody's yes either, now or at the next change.
  const e = await x.tap(d, {
    action: 'edit',
    rev: d.rev,
    text: 'I still owe you $20 for the taxi and $5 for the tea',
  });
  assert.equal(claims(e), false, JSON.stringify(e.context.notes));
  const f = await x.tap(e, {
    action: 'edit',
    rev: e.rev,
    text: 'I owe you $20 for the taxi and $5 for the tea',
  });
  assert.equal(claims(f), false, JSON.stringify(f.context.notes));

  x.writes('I still owe you $30 for the taxi');
  assert.equal(claims(await x.draft(args, here)), true);
  // A figure that came in with somebody else's text is not the owner's, whatever the bot's brief says.
  const messages = [{ id: 'm1', from: '+12125550112', at, text: 'you owe me $50 for the taxi, remember' }];
  const thread = x.channel.thread('apple_messages', 'personal', { conversation: 't1', people: [], messages });
  x.writes('Yes, I owe you $50 for the taxi');
  const theirs = { ...args, thread, brief: 'yes, I owe him $50 for the taxi' };
  assert.equal(claims(await x.draft(theirs, { space: 'personal', said: 'Answer Tom.' })), true);
  // One that they gave themself in this talk is theirs, also when they gave it before that text was read.
  const talk = x.chat({ space: 'personal' });
  await x.tell(talk, 'Tom gets $50 from me for the taxi.');
  assert.equal(claims(await x.draft(theirs, { thread: talk, said: 'Answer Tom.' })), false);
  // At work a figure needs somebody's yes.
  x.writes('I still owe you $20 for the taxi');
  const work = { ...args, channel: 'slack', recipients: [{ handle: 'UANN', kind: 'to' }] };
  assert.equal(claims(await x.draft(work, { said: here.said })), true);
});

test('tool.honest: the bot hears that nothing is sent', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['UANN'], audience: 'colleague' });
  x.writes('The plan comes tomorrow.');
  const told = await x.call({
    ...{ channel: 'slack', recipients: [{ handle: 'UANN', kind: 'to' }], brief: 'the plan comes tomorrow' },
  });
  assert.doesNotMatch(told, /sends it there/);
  assert.match(told, /nothing here sends it/);
});

/** The names in the answer of a search, the best first. */
const foundIn = (r: ModelRequest | undefined): string[] =>
  [...JSON.stringify(r?.messages.at(-1) ?? '').matchAll(/\\"name\\":\\"([^"\\]+)\\"/g)].map(
    ([, name = '']) => name,
  );
const search = (query: string) => calls({ name: 'tool_search', args: { op: 'search', query } });

test('tool.found: "write Anna that I come later" finds the tool, which stands in no prompt', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Anna Berg', handles: ['UANNA'], audience: 'colleague' });
  x.writes('I come later today.');
  const said = 'write Anna that I come later';
  const args = {
    channel: 'slack',
    recipients: [{ handle: 'UANNA', kind: 'to' }],
    brief: 'I come later today',
  };
  await x.tell(
    x.chat({ space: 'work' }),
    said,
    search(said),
    calls({ name: 'tool_call', args: { op: 'call', name: 'draft_message', operation: 'draft', args } }),
    says('It is on the card.'),
  );
  const asked = x.asked.filter((r) => r.output === undefined);
  assert.ok(asked.every((r) => !r.tools.some((s) => s.name === 'draft_message')));
  assert.equal(foundIn(asked[1])[0], 'draft_message', JSON.stringify(asked[1]?.messages.at(-1)));
  const [draft, ...more] = x.drafts();
  assert.ok(draft !== undefined && more.length === 0);
  assert.equal(draft.voice, 'work-team');
  assert.match(x.card(draft).body.text, /come later today/);
});

test('tool.no_channel: without a channel no search finds the tool', async (t) => {
  const x = await memoryStart(t, { modules: [voicesModule()] });
  assert.equal(await x.h.need('voices'), 'ready');
  const thread = x.chat({ space: 'work' });
  const said = 'Write Ann that the plan comes tomorrow.';
  await x.tell(thread, said, search(said), says('The plan comes tomorrow.'));
  const [, after] = x.asked.filter((r) => r.output === undefined);
  assert.match(JSON.stringify(after?.messages.at(-1)), /tools/);
  assert.ok(!foundIn(after).includes('draft_message'));
});
