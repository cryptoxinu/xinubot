import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { DigestCard, DraftCard, JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, draftOnPhone, mailDaemon, sameInternet, tapSend } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS, knowsDana, mayAnswerDana, says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const HOUR = 60 * 60_000;
const WROTE = 'The plan comes tomorrow, and I will send it to you then.';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

test('daemon.reply: a mail of the morning becomes a draft that only the owner sends, a signed grant lets the next one go from another talk, and a kill sends no second', async (t) => {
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
  await tapSend(d, draft());
  await d.waited(UNDO_MS + 500);
  await until('the owner has sent it', () => mails.taken.length === 1);

  // -- In a talk as any other it goes by that, and the daemon is killed when the mail has just gone.
  mails.box(samAtWork).put({
    ...{ id: 'm-2', thread: 't-2', at: d.host.clock.now() - HOUR },
    ...{ subject: 'The garden', text: 'And the garden?', headers: proofLines('google', 'firm.example') },
  });
  await mayAnswerDana(d, account, 't-2');
  Object.assign(letter.thread, { threadId: 't-2', messageId: 'm-2' });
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
  assert.equal(mails.taken.length, 2);

  // -- The next one looks in the mailbox, and sends nothing again.
  const before = mails.asked.length;
  const next = await d.asProcess(env);
  await draftOnPhone(d, cardId, 'that it went', (state) => state === 'sent');
  assert.ok(mails.asked.slice(before).every((a) => a.method === 'GET'));
  const [, mail, ...more] = mails.taken;
  assert.equal(more.length, 0);
  assert.ok(mail?.text.includes(wrote));
  assert.deepEqual(
    ['To', 'Cc', 'Subject', 'In-Reply-To'].map((n) => lineIn(mail?.lines ?? [], n)),
    [DANA, undefined, 'Re: The garden', '<m-2@mail.example>'],
  );
  next.child.kill('SIGTERM');
  await next.ended;
  const [sent, ...others] = d.rows(
    "SELECT state, authorised_by FROM actions WHERE authorised_by LIKE 'grant:%'",
  );
  assert.deepEqual([sent?.['state'], others], ['confirmed', []]);
  const [grant, ...unused] = d.rows('SELECT id, uses FROM grants ORDER BY uses DESC');
  assert.deepEqual(
    unused.map((g) => g['uses']),
    [0],
  );
  assert.deepEqual([sent?.['authorised_by'], grant?.['uses']], [`grant:${String(grant?.['id'])}`, 1]);
});
