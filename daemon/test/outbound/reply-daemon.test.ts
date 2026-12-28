import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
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
import { DANA, says } from '../support/mail-desk.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import { ownTexts } from '../support/own-texts.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 60 * 60_000;
const WROTE = 'The plan comes tomorrow, and I will send it to you then.';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

/** Dana is a customer, the owner has said so, and the voice for customers knows how the owner writes. */
function knowsDana(d: WholeDaemon): void {
  d.store.tx((tx) => {
    const files = Object.entries(ownTexts()).map(([path, text]) => ({ path, text }));
    const actor = { kind: 'system', job: 'test' } as const;
    d.host.port('homeRepo').commitIn(tx, { verb: 'edit', files, origin: 'owner', actor });
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
       VALUES (?, 'work', 'person', 'Dana Reed', ?, 'customer', 1, 'owner', '{}', 0)`,
    ).run([`ent_${'DANA'.padStart(26, '0')}`, JSON.stringify([DANA])]);
  });
}

test('daemon.reply: a mail of the morning becomes a draft, waits without a grant, goes by a signed one, and a kill sends no second', async (t) => {
  const turns: Turn[] = [];
  const x = await mailDaemon(
    t,
    (seen) =>
      /^BRIEF /m.test(textOf(seen))
        ? says(JSON.stringify({ text: WROTE, missing: [] }))
        : (turns.shift() ?? says('Done.')),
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
  const made = await app.put(
    automation({
      ...{ slug: 'post', name: 'The post', prompt: 'Gather the mail that needs the owner.', tools: ['mail'] },
      ...{ trigger: every('25 7 * * *'), gate: { builtin: 'mail.waiting', params: {} } },
      delivery: { space: 'work', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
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

  // -- The bot is to send it, and nothing allows that: it waits for the owner.
  const send = (): Turn => {
    const { draftId, rev } = draft();
    return call('draft_message', { ...letter, intent: 'send_if_allowed', replaces: { draftId, rev } });
  };
  turns.push(send());
  assert.equal(await d.ask(chat, 'Send it if you may.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual([draft().state, mails.taken, d.rows('SELECT id FROM actions')], ['open', [], []]);

  // -- The owner signs that this bot may answer there, and the daemon is killed when the mail has just gone.
  const sheets = mandateApp(d, d.phone);
  const subject = { kind: 'conversation', account, conversation: 't-1', recipients: [DANA] };
  const offer = await sheets.stage({
    ...{ space: 'work', everyday: true },
    add: [
      {
        ...{ tool: 'draft_message', operation: 'send', subject },
        ...{ coversTainted: true, coversDisclosure: true },
      },
    ],
  });
  await sheets.confirm(sheets.sign(offer));
  const { cardId } = draft();
  turns.push(send());
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(x.web, folder);
  await d.phone.snapshot();
  const running = await d.asProcess({ ...env, XINU_FAULT: 'after_effect_call:1' });
  const { runId } = await d.phone.send(chat, 'Now you may. Send it.');
  // A run that comes to rest has sent nothing, and then no kill comes either.
  const rests = d.settled(runId as string).catch(() => running.ended);
  const end = await Promise.race([running.ended, rests]);
  assert.deepEqual(end, { code: null, signal: 'SIGKILL' });
  assert.equal(mails.taken.length, 1);

  // -- The next one looks in the mailbox, and sends nothing again.
  const before = mails.asked.length;
  const next = await d.asProcess(env);
  await draftOnPhone(d, cardId, 'that it went', (state) => state === 'sent');
  assert.ok(mails.asked.slice(before).every((a) => a.method === 'GET'));
  const [mail, ...more] = mails.taken;
  assert.equal(more.length, 0);
  assert.ok(mail?.text.includes(WROTE));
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

test('daemon.ordered_mail: exact text goes to the mailbox, a condition leaves a draft', async (t) => {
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
      if (!body.includes('</act>')) return turns.shift() ?? says('Done.');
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

  const send = async (words: string, output?: string) => {
    ownerText = words;
    text = output ?? words;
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
    const message = output === undefined || words.startsWith('“') ? words : `“${words}”`;
    const state = await d.ask(id, `Send ${DANA} subject: ${subject}: ${message}`);
    const [draft] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND thread_id = ?", id);
    const shown = JSON.parse(String(draft?.['body'])) as DraftCard;
    assert.equal(shown.text, text);
    assert.ok(questions.at(-1)?.includes(text), JSON.stringify([shown.flags, shown.notes, shown.lint]));
    if (state === 'needs_owner') {
      assert.equal(shown.state, 'open');
      // Another open draft for this recipient would itself require review on the next turn.
      await d.phone.answer(String(draft?.['id']), { action: 'discard', rev: shown.rev });
    }
    return state;
  };
  const plain = 'Yes, I had a lovely trip';
  assert.equal(await send(plain), 'succeeded');
  assert.equal(await send('Red but only if Max agrees'), 'needs_owner');
  const friendly = 'Yes, everyone was friendly';
  const states = [
    await send(friendly),
    await send('Red only after Max agrees'),
    await send('Red at noon'),
    await send('Call US!', 'Call us'),
    await send('Call US!', 'Call US!'),
  ];
  assert.deepEqual(states, ['succeeded', 'needs_owner', 'needs_owner', 'needs_owner', 'succeeded']);
  const prose = 'We were all friends at one point';
  const more = [
    await send('Red at twenty past seven'),
    await send('Red please send it quietly'),
    await send('“Call US!”', '“Call us!”'),
    await send(prose),
    // Repeated "as" can change the language of a subsequent draft if this one gets through.
    await send('Red as soon as Max agrees'),
  ];
  assert.deepEqual(more, ['needs_owner', 'needs_owner', 'needs_owner', 'succeeded', 'needs_owner']);
  assert.equal(questions.length, 12);
  assert.deepEqual(
    mails.taken.map((m) => m.text),
    [plain, friendly, 'Call US!', prose],
  );
  assert.equal(d.rows("SELECT id FROM drafts WHERE state = 'discarded'").length, 8);
});
