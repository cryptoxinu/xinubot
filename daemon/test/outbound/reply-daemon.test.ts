import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { DigestCard, DraftCard, JsonObject } from '@xinu/proto';
import { withFront } from '../../src/bots/front-matter.ts';
import { cardPath, shippedVoices } from '../../src/voices/load.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, draftOnPhone, mailDaemon, sameInternet } from '../support/mail-daemon.ts';
import { DANA, knowsDana, mayAnswerDana, says } from '../support/mail-desk.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';

const HOUR = 60 * 60_000;
const WROTE = 'The plan comes tomorrow, and I will send it to you then.';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

test('daemon.reply: a mail of the morning becomes a draft that only the owner sends, a signed grant lets one go from another talk, and a kill sends no second', async (t) => {
  const turns: Turn[] = [];
  let wrote = WROTE;
  const x = await mailDaemon(
    t,
    (seen) =>
      /^BRIEF /m.test(textOf(seen))
        ? says(JSON.stringify({ text: wrote, missing: [] }))
        : // A question without tools is one of the daemon's own, and takes no turn of the bot.
          ((seen.tools.length > 0 ? turns.shift() : undefined) ?? says('Done.')),
    { spaces: ['personal', 'work'] },
  );
  const { d, mails } = x;
  for (const part of ['scheduler', 'triggers', 'mail', 'voices', 'outbound'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  await allowMail(x, 'google', samAtWork, account);
  knowsDana(d);

  // -- A mail comes, and the work of the morning finds it.
  mails.box(samAtWork).put({
    ...{ id: 'm-1', thread: 't-1', at: d.host.clock.now() - HOUR },
    ...{
      subject: 'The plan',
      text: 'When does the plan come?',
      headers: proofLines('google', 'firm.example'),
    },
  });
  const app = automationApp(d.phone);
  await app.on(
    automation({
      ...{ slug: 'post', name: 'The post', prompt: 'Gather the mail that needs the owner.', tools: ['mail'] },
      ...{ trigger: every('25 7 * * *'), gate: { builtin: 'mail.waiting', params: {} } },
      delivery: { space: 'work', notify: 'inbox' },
    }),
  );
  const item = {
    ...{
      title: 'Dana asks for the plan',
      summary: 'When it comes.',
      source: { kind: 'mail', ref: 'mail-1' },
    },
    ...{ asksOwner: true, actions: ['open', 'draft_reply', 'dismiss'] },
  };
  turns.push(
    call('send_card', {
      ...{ op: 'digest', title: 'Mail', range: { from: 1, to: 2 }, leftOut: 0, items: [item] },
    }),
    says('Done.'),
  );
  await app.run('post');
  const digests = (): Record<string, unknown>[] =>
    d.rows("SELECT id, thread_id, body FROM cards WHERE kind = 'digest'");
  await until('the card of the morning is there', () => digests().length === 1);
  const [morning] = digests();
  const [asks] = (JSON.parse(String(morning?.['body'])) as DigestCard).items;
  assert.deepEqual(asks?.actions, ['draft_reply', 'open', 'dismiss']);

  // -- One tap: a chat of its own, in which a draft lies on its card.
  const letter = {
    ...{ op: 'draft', channel: 'mail', brief: 'the plan comes tomorrow', recipients: [{ handle: DANA }] },
    thread: { channel: 'mail', account, threadId: 't-1', messageId: 'm-1' },
  };
  turns.push(
    call('draft_message', { op: 'conversation' }),
    call('draft_message', letter),
    says('It is on the card.'),
  );
  const answered = await d.phone.answer(String(morning?.['id']), {
    ...{ item: asks?.id ?? '', action: 'draft_reply' },
  });
  const { threadId: chat } = answered as { threadId: string };
  assert.notEqual(chat, morning?.['thread_id']);
  const [begun] = d.rows('SELECT id FROM runs WHERE thread_id = ?', chat);
  assert.equal(await d.settled(String(begun?.['id'])), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(textOf(d.script.seen.at(-1)), /When does the plan come\?/, 'the bot has read that mail');
  const draft = (): DraftCard & { cardId: string } => {
    const [row, ...more] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND state = 'open'");
    assert.ok(row !== undefined && more.length === 0, d.lines.slice(-8).join(''));
    return { ...(JSON.parse(String(row['body'])) as DraftCard), cardId: String(row['id']) };
  };
  const first = draft();
  assert.ok(first.text.includes(WROTE));
  assert.equal(first.grantMaySend, true, JSON.stringify([first.flags, first.notes]));

  // -- The owner signs that this bot may answer there. What they asked to see waits for them all the same.
  await mayAnswerDana(d, account, 't-1');
  const send = (): Turn => {
    const { draftId, rev } = draft();
    return call('draft_message', { ...letter, intent: 'send_if_allowed', replaces: { draftId, rev } });
  };
  turns.push(send(), says('It is on the card.'));
  assert.equal(await d.ask(chat, 'Send it if you may.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(draft().grantMaySend, true);
  assert.deepEqual([draft().state, mails.taken, d.rows('SELECT id FROM actions')], ['open', [], []]);
  await d.phone.answer(draft().cardId, { action: 'discard', rev: draft().rev });

  // -- In a talk as any other it goes by that, and the daemon is killed when the mail has just gone.
  wrote = 'The plan is with you tomorrow, as I said.';
  const { thread: opened } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const { id: talk } = opened as { id: string };
  turns.push(call('draft_message', letter), says('It is on the card.'));
  assert.equal(await d.ask(talk, 'Answer Dana that the plan comes tomorrow.'), 'succeeded');
  const { cardId } = draft();
  assert.equal(turns.length, 0);
  turns.push(send());
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(x.web, folder);
  await d.phone.snapshot();
  const running = await d.asProcess({ ...env, XINU_FAULT: 'after_effect_call:1' });
  const { runId } = await d.phone.send(talk, 'Now you may. Send it.');
  // A run that comes to rest has sent nothing, and then no kill comes either.
  const rests = d.settled(runId as string).catch(() => running.ended);
  const end = await Promise.race([running.ended, rests]);
  const heard = d.script.seen.slice(-3).map((s) => textOf(s).slice(-1200));
  assert.deepEqual(end, { code: null, signal: 'SIGKILL' }, heard.join('\n--\n'));
  assert.equal(mails.taken.length, 1);

  // -- The next one looks in the mailbox, and sends nothing again.
  const before = mails.asked.length;
  const next = await d.asProcess(env);
  await draftOnPhone(d, cardId, 'that it went', (state) => state === 'sent');
  assert.ok(mails.asked.slice(before).every((a) => a.method === 'GET'));
  const [mail, ...more] = mails.taken;
  assert.equal(more.length, 0);
  assert.ok(mail?.text.includes(wrote));
  assert.deepEqual(
    ['To', 'Cc', 'Subject', 'In-Reply-To'].map((n) => lineIn(mail?.lines ?? [], n)),
    [DANA, undefined, 'Re: The plan', '<m-1@mail.example>'],
  );
  next.child.kill('SIGTERM');
  await next.ended;
  const [sent, ...others] = d.rows('SELECT state, authorised_by FROM actions');
  assert.deepEqual([sent?.['state'], others], ['confirmed', []]);
  const [grant] = d.rows('SELECT id, uses FROM grants');
  assert.deepEqual([sent?.['authorised_by'], grant?.['uses']], [`grant:${String(grant?.['id'])}`, 1]);
});

async function orderedMail(t: TestContext, discardOpen = false) {
  const turns: Turn[] = [];
  const subject = 'Travel';
  let text = '';
  let ownerText = '';
  const questions: string[] = [];
  const x = await mailDaemon(
    t,
    (seen) => {
      const body = textOf(seen);
      if (/^BRIEF /m.test(body)) return says(JSON.stringify({ text, missing: [] }));
      if (!body.includes('</act>')) {
        // "Remember that" can prompt a memory reading before the bot gets its turn.
        if (seen.tools.length === 0) return nothingToKeep(seen) ?? says('Done.');
        return turns.shift() ?? says('Done.');
      }
      questions.push(body);
      const message = [...body.matchAll(/^id: (\S+)$/gm)].at(-1)?.[1];
      const quoted = { act: 'Send', receivers: [DANA], content: [subject, ownerText] };
      return says(
        JSON.stringify({ ordered: true, message, ...quoted, time: 'now', begins: [], invites: '' }),
      );
    },
    { spaces: ['personal', 'work'] },
  );
  const { d, mails } = x;
  assert.equal(await d.host.need('outbound'), 'ready');
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  await allowMail(x, 'google', samAtWork, account);
  knowsDana(d);
  // No greeting or sign-off in this voice. Every word sent must be in the order itself.
  const path = cardPath('work-partner');
  const card = shippedVoices().get(path) ?? assert.fail('missing voice');
  const body = withFront(withFront(card, ['features', 'greeting'], []), ['features', 'sign_off'], []);
  d.store.tx((tx) => {
    const actor = { kind: 'system', job: 'test' } as const;
    const files = [{ path, text: body }];
    d.host.port('homeRepo').commitIn(tx, { verb: 'edit', files, origin: 'owner', actor });
    d.host.port('correspondents').confirm(tx, account, DANA);
  });
  const sheets = mandateApp(d, d.phone);
  const contact = { kind: 'contact', account, handle: DANA };
  const grant = { tool: 'draft_message', operation: 'send', subject: contact };
  const offer = await sheets.stage({ space: 'work', everyday: true, add: [grant] });
  await sheets.confirm(sheets.sign(offer));

  const send = async (words: string, output = words, message = words, subjectLink?: string, held = false) => {
    ownerText = words;
    text = output;
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const { id } = thread as { id: string };
    const labels = { spaces: ['work'], private: true, untrusted: false, privateSources: ['mail:box'] };
    d.store.tx((tx) => d.host.port('labels').add(tx, id, labels, ''));
    turns.push(
      call('draft_message', {
        ...{ op: 'draft', channel: 'mail', brief: text, subject, recipients: [{ handle: DANA }] },
        intent: 'send_if_allowed',
      }),
    );
    const before = questions.length;
    const order =
      subjectLink === undefined
        ? `Send ${DANA} subject: ${subject}: ${message}`
        : `Send ${DANA}: ${message}${subjectLink}subject: ${subject}`;
    const state = await d.ask(id, order);
    const [draft] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND thread_id = ?", id);
    assert.ok(draft, `missing draft for ${order} (${state})`);
    const shown = JSON.parse(String(draft['body'])) as DraftCard;
    assert.equal(shown.text, text);
    // An explicit owner condition stops dispatch before the order reader. Policy tests
    // independently check the reader on these same words with and without quotation marks.
    if (held) {
      assert.equal(questions.length, before);
      assert.match(shown.notSent ?? '', /wanted to see it first/);
      assert.ok(shown.grantMaySend);
    } else {
      assert.equal(questions.length, before + 1, JSON.stringify([shown.notSent, shown.noGrant, shown.flags]));
      assert.ok(questions.at(-1)?.includes(text));
      assert.ok(questions.at(-1)?.includes(order));
    }
    if (state === 'needs_owner') {
      assert.equal(shown.state, 'open');
      // Another open draft for this recipient would itself require review on the next turn.
      if (discardOpen) await d.phone.answer(String(draft['id']), { action: 'discard', rev: shown.rev });
    }
    return state;
  };
  return { d, mails, questions, send };
}

test('daemon.ordered_mail: exact text goes to the mailbox, a condition leaves a draft', async (t) => {
  const { d, mails, questions, send } = await orderedMail(t, true);
  const held = (words: string) => send(words, words, words, undefined, true);
  const plain = 'Yes, I had a lovely trip';
  assert.equal(await send(plain), 'succeeded');
  assert.equal(await held('Red but only if Max agrees'), 'needs_owner');
  const friendly = 'Yes, everyone was friendly';
  const states = [
    await send(friendly),
    await held('Red only after Max agrees'),
    await send('Red at noon'),
    await send('Call US!', 'Call us', '“Call US!”'),
    await send('Call US!', 'Call US!', '“Call US!”'),
  ];
  assert.deepEqual(states, ['succeeded', 'needs_owner', 'needs_owner', 'needs_owner', 'succeeded']);
  const prose = 'We were all friends at one point';
  const more = [
    await send('Red at twenty past seven'),
    await send('Red please send it quietly'),
    await send('“Call US!”', '“Call us!”'),
    await send(prose),
    // Repeated "as" can change the language of a subsequent draft if this one gets through.
    await held('Red as soon as Max agrees'),
  ];
  assert.deepEqual(more, ['needs_owner', 'needs_owner', 'needs_owner', 'succeeded', 'needs_owner']);
  // A condition of the owner holds the draft before anybody reads the order.
  assert.equal(questions.length, 9);
  assert.deepEqual(
    mails.taken.map((m) => m.text),
    [plain, friendly, 'Call US!', prose],
  );
  assert.equal(d.rows("SELECT id FROM drafts WHERE state = 'discarded'").length, 8);
});

const ON_APPROVAL = 'Red, be sure to send it upon approval';
const EMAIL_DANA = 'Red, be sure to email Dana upon approval';
const DIRECT_EMAIL = 'Red, email Dana upon approval';
const DO_EMAIL = 'Red, do email Dana upon approval';
const AND_EMAIL = 'Red & email Dana upon approval';
const HABIT = 'I remember that you email Dana every week';
const ambiguous = [
  [`${HABIT} upon approval`, true],
  ['Red, email Will work & travel receipts upon approval', true],
  ['Red, email Will work & travel receipts'],
  ['Red, pending my verbal approval', true],
  ['Red, email Will work, school and travel receipts'],
  ['Red, pending legal, finance and board approval', true],
  ['Red, pending legal, I should add, and board approval', true],
  ['Red, email Will work, I should add, and travel receipts'],
  ['Red, email Will work (and travel) receipts'],
] as const;
// Without quotes a word of approval may be the owner's own condition, so the draft waits for a tap.
const ofApproval = [
  'We agreed on approval criteria',
  'We agreed on the budget and received approval',
  'We agreed on the budget and have received approval',
  'We agreed on the budget and have already received approval',
  'We agreed on the budget, and received approval',
  'We agreed on the budget, then got approval',
];
const statements = ['Thanks, email will work', 'Thanks, email will work, I can join'];
const HYPHENATED_EMAIL = 'Red, be sure to e-mail Dana upon approval';
const REMEMBER_EMAIL = 'Red, remember that you email Dana';
const MAKE_SURE = 'Red, make sure you send it upon approval';
const REMEMBER_ACCOUNT = 'Red, remember to use my work account to send it';
for (const [dictated, goes, read = dictated, subjectLink, held = false] of [
  ['Call US!', false, 'Call US'],
  ['Call US!', true],
  ['I need help with my account, I want you to send it upon approval', false, undefined, undefined, true],
  ['I need help with my account, I want you to send it around 7pm', false, undefined, undefined, true],
  ['I need help with my account, use my work account to send it', false, undefined, undefined, true],
  ['Thanks for your help with my work email this morning', true],
  [ON_APPROVAL, false, ON_APPROVAL, undefined, true],
  [`“${ON_APPROVAL}”`, true, ON_APPROVAL],
  [EMAIL_DANA, false, EMAIL_DANA, undefined, true],
  [`“${EMAIL_DANA}”`, true, EMAIL_DANA],
  [DIRECT_EMAIL, false, DIRECT_EMAIL, undefined, true],
  [`“${DIRECT_EMAIL}”`, true, DIRECT_EMAIL],
  [DO_EMAIL, false, DO_EMAIL, undefined, true],
  [`“${DO_EMAIL}”`, true, DO_EMAIL],
  [AND_EMAIL, false, AND_EMAIL, undefined, true],
  [`“${AND_EMAIL}”`, true, AND_EMAIL],
  [HYPHENATED_EMAIL, false, HYPHENATED_EMAIL, undefined, true],
  [`“${HYPHENATED_EMAIL}”`, true, HYPHENATED_EMAIL],
  [REMEMBER_EMAIL, false],
  [`“${REMEMBER_EMAIL}”`, true, REMEMBER_EMAIL],
  [HABIT, true],
  [HABIT, true, HABIT, ' with '],
  [`${HABIT}, tomorrow`, false, `${HABIT}, tomorrow`, ' with '],
  ...ambiguous.flatMap(([body, ownerHold = false]) => [
    [body, false, body, undefined, ownerHold] as const,
    [body, false, body, ' with ', ownerHold] as const,
    [`“${body}”`, true, body] as const,
    [`“${body}”`, true, body, ' with '] as const,
  ]),
  ...ofApproval.flatMap((body) => [
    [body, false, body, undefined, true] as const,
    [body, false, body, ' with ', true] as const,
    [`“${body}”`, true, body] as const,
  ]),
  ...statements.flatMap((body) => [[body, true] as const, [body, true, body, ' with '] as const]),
  ['Thanks, email is working', true],
  ['Thanks, email notifications are working', true],
  ['Thanks, email Will upon approval', false, undefined, undefined, true],
  ['Thanks, email Will work notes upon approval', false, undefined, undefined, true],
  ['Thanks, email notifications to Dana', false],
  ['I read your e-mail this morning', false, undefined, undefined, true],
  ['“I read your e-mail this morning”', true, 'I read your e-mail this morning'],
  [MAKE_SURE, false, MAKE_SURE, undefined, true],
  [`“${MAKE_SURE}”`, true, MAKE_SURE],
  [REMEMBER_ACCOUNT, false],
  [`“${REMEMBER_ACCOUNT}”`, true, REMEMBER_ACCOUNT],
  ['I often use my work account to send it', true],
  ['I used to send it myself', false, undefined, undefined, true],
  ['“I used to send it myself”', true, 'I used to send it myself'],
  ['Call US, thanks', false, 'Call US', ', '],
  ['Call US, thanks', true, 'Call US, thanks', ', '],
  ['Call US', true, 'Call US', ', '],
  ['The deal is on', false, 'The deal is', ' with '],
  ['The deal is on', true, 'The deal is on', ' with '],
  ['Count me in', false, 'Count me', ' with the '],
  ['Count me in', true, 'Count me in', ' with the '],
  ['The deal is on', false, 'The deal is', ' '],
  ['The deal is on', true, 'The deal is on', ' '],
  ['Count me in', false, 'Count me', ' '],
  ['Count me in', true, 'Count me in', ' '],
  ['The deal is on', false, 'The deal is', '\n'],
  ['The deal is on', true, 'The deal is on', '\n'],
  ['Count me in', false, 'Count me', '\n'],
  ['Count me in', true, 'Count me in', '\n'],
] as const) {
  const link = subjectLink === undefined ? '' : ` before ${JSON.stringify(subjectLink)}subject`;
  test(`daemon.ordered_mail: grant with ${dictated} read as ${read}${link}`, async (t) => {
    const { d, mails, send } = await orderedMail(t);
    const state = await send(read, read, dictated, subjectLink, held);
    const [grant] = d.rows('SELECT id, uses FROM grants');
    const drafts = d.rows('SELECT state FROM drafts').map((row) => row['state']);
    const actions = d
      .rows('SELECT state, authorised_by FROM actions')
      .map((a) => [a['state'], a['authorised_by']]);
    const sent = mails.taken.map((m) => [lineIn(m.lines, 'To'), lineIn(m.lines, 'Subject'), m.text]);
    assert.deepEqual(
      { state, drafts, sent, uses: grant?.['uses'], actions },
      goes
        ? {
            state: 'succeeded',
            drafts: ['sent'],
            sent: [[DANA, 'Travel', read]],
            uses: 1,
            actions: [['confirmed', `grant:${String(grant?.['id'])}`]],
          }
        : { state: 'needs_owner', drafts: ['open'], sent: [], uses: 0, actions: [] },
    );
  });
}
