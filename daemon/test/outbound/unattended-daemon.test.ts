import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ActivityAnswer, DraftCard, JsonObject, Today } from '@xinu/proto';
import type { Automation } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { type MailDaemon, allowMail, mailDaemon, switchMail, tapSend } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS, knowsDana, mayAnswerDana, says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { pastUndo } from '../support/past-undo.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WROTE = 'The plan comes tomorrow, and I will send it to you then.';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

interface Desk extends MailDaemon {
  account: string;
  /** The bot reads that mail of the conversation with Dana, and is to answer it if it may. */
  answers(messageId: string): void;
  /** It is to write Dana a new mail if it may, and names no conversation. */
  writesNew(): void;
  make(a: Automation): Promise<void>;
  /** The states of the firings of this one, once so many are over. */
  over(slug: string, n: number): Promise<unknown[]>;
  /** What the app says of the last one: what went out. */
  wentOut(slug: string): Promise<string[] | undefined>;
}
/** A conversation with Dana, whom the bot may answer there without the owner: they have signed that. */
async function desk(t: TestContext): Promise<Desk> {
  const turns: Turn[] = [];
  let wrote = WROTE;
  const x = await mailDaemon(
    t,
    (seen) =>
      /^BRIEF /m.test(textOf(seen))
        ? says(JSON.stringify({ text: wrote, missing: [] }))
        : (turns.shift() ?? says('Done.')),
    { spaces: ['personal', 'work'] },
  );
  const { d, mails } = x;
  for (const part of ['scheduler', 'triggers', 'mail', 'voices', 'outbound'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  await allowMail(x, 'google', samAtWork, account);
  knowsDana(d);
  mails.box(samAtWork).put({
    ...{ id: 'm-1', thread: 't-1', at: d.host.clock.now() - HOUR, subject: 'The plan' },
    ...{ text: 'When does the plan come?', headers: proofLines('google', 'firm.example') },
  });
  // What the owner has told Dana before, in another conversation, goes into the writing of each answer to them.
  mails.box(samAtWork).sent({
    ...{ id: 's-1', thread: 's-1', at: d.host.clock.now() - 24 * HOUR, subject: 'The hall' },
    text: 'The hall is free on Thursday, and I will meet you there at nine.',
  });
  await mayAnswerDana(d, account, 't-1');
  const app = automationApp(d.phone);
  return {
    ...{ ...x, account },
    answers(messageId) {
      if (messageId === 'm-3') wrote = 'The plan is ready too, and you can have it tomorrow.';
      const ref = { channel: 'mail', account, threadId: 't-1', messageId };
      const letter = {
        ...{ op: 'draft', channel: 'mail', brief: 'the plan comes tomorrow', intent: 'send_if_allowed' },
        ...{ recipients: [{ handle: DANA }], thread: ref },
      };
      turns.push(
        call('tool_call', { op: 'call', name: 'mail', operation: 'read', args: { ref } }),
        call('draft_message', letter),
        says('Dana has her answer.'),
      );
    },
    writesNew() {
      const letter = {
        ...{ op: 'draft', channel: 'mail', brief: 'the plan comes tomorrow', subject: 'The plan' },
        ...{ recipients: [{ handle: DANA }], intent: 'send_if_allowed' },
      };
      turns.push(call('draft_message', letter), says('Dana knows it.'));
    },
    async make(a) {
      const made = await app.put(a);
      if (!made.free) await app.enable(made.ref);
    },
    wentOut: async (slug) => (await app.one(slug)).last?.did,
    async over(slug, n) {
      const states = (): unknown[] =>
        d.rows('SELECT state FROM occurrences WHERE automation = ? ORDER BY id', slug).map((o) => o['state']);
      const isOver = until(`${slug} is over ${n} times`, () => {
        const now = states();
        return now.length >= n && !now.some((s) => s === 'due' || s === 'running');
      });
      await pastUndo(d, isOver);
      return states();
    },
  };
}
const answering = (slug: string, trigger: Automation['trigger']): Automation =>
  automation({
    ...{ slug, name: 'Answers to Dana', prompt: 'Answer Dana if you may.', why: WHY, trigger },
    ...{ tools: ['mail', 'draft_message'], delivery: { space: 'work', notify: 'inbox' } },
  });
const SENT = [`Sent a mail to ${DANA}.`];
/** One mail to Dana in that conversation, by the grant, and nothing that waits for the owner. */
function wentAlone({ d, mails }: Desk, slug: string): void {
  const log = d.lines.slice(-8).join('');
  assert.deepEqual(
    d.rows('SELECT DISTINCT attended, automation, state FROM runs').map((r) => ({ ...r })),
    [{ attended: 0, automation: slug, state: 'succeeded' }],
    log,
  );
  const [mail, ...more] = mails.taken;
  assert.ok(mail !== undefined && more.length === 0, log);
  assert.ok(mail.text.includes(WROTE));
  assert.deepEqual(
    ['To', 'Cc', 'Subject'].map((n) => lineIn(mail.lines, n)),
    [DANA, undefined, 'Re: The plan'],
  );
  const [grant] = d.rows('SELECT id, uses FROM grants');
  assert.deepEqual(
    d.rows('SELECT state, authorised_by FROM actions').map((a) => ({ ...a })),
    [{ state: 'confirmed', authorised_by: `grant:${String(grant?.['id'])}` }],
  );
  assert.equal(grant?.['uses'], 1);
  assert.deepEqual(
    d.rows('SELECT state FROM drafts').map((x) => x['state']),
    ['sent'],
  );
  assert.deepEqual(
    d.rows("SELECT kind FROM cards WHERE state = 'open' AND kind IN ('draft', 'approval')"),
    [],
  );
}

test('daemon.routine_sends: work at its time reads a mail, answers it by the grant of the owner, and nobody is asked', async (t) => {
  const x = await desk(t);
  x.answers('m-1');
  await x.make(answering('routine', { kind: 'once', at: x.d.host.clock.now() + 5000 }));
  assert.deepEqual(await x.over('routine', 1), ['done'], x.d.lines.slice(-8).join(''));
  wentAlone(x, 'routine');
  assert.deepEqual(await x.wentOut('routine'), SENT);
  // The phone reads it in "Done for you", and Today counts it.
  const { rows } = (await x.d.phone.call('GET', '/activity')) as unknown as ActivityAnswer;
  assert.deepEqual(
    rows.map((r) => [r.state, r.undoUntil, r.text?.includes(WROTE)]),
    [['confirmed', undefined, true]],
  );
  const { parts } = (await x.d.phone.call('GET', '/today')) as unknown as Today;
  const done = parts.find((p) => p.name === 'done')?.rows.find((r) => r.on?.screen === 'activity');
  assert.equal(done?.title, 'One thing was done for you without asking today');
});

test('daemon.long_mailbox: three thousand old mails and four hundred recent threads still let the reply go', async (t) => {
  const x = await desk(t);
  const box = x.mails.box(samAtWork);
  const now = x.d.host.clock.now();
  for (let n = 0; n < 3000; n += 1)
    box.put({ at: now - 120 * 24 * HOUR - n * MINUTE, text: 'Are you a bot?' });
  for (let n = 0; n < 400; n += 1) box.put({ at: now - 2 * HOUR - n * MINUTE, text: 'Thanks.' });
  const before = x.mails.asked.length;
  x.answers('m-1');
  await x.make(answering('large', { kind: 'once', at: now + 5000 }));
  assert.deepEqual(await x.over('large', 1), ['done'], x.d.lines.slice(-8).join(''));
  wentAlone(x, 'large');
  assert.deepEqual(await x.wentOut('large'), SENT);
  const asked = x.mails.asked.length - before;
  assert.ok(asked < 160, String(asked));
});

test('daemon.who_writes: allowed to write to Dana, it sends no new mail while Dana asks whether a bot writes', async (t) => {
  const x = await desk(t);
  const { d, mails, account } = x;
  // Also with something private in its hand: how the owner has written to Dana before is that.
  await mayAnswerDana(d, account, 't-1', true, 'primary', { kind: 'contact', account, handle: DANA });
  mails.box(samAtWork).put({
    ...{ id: 'm-2', thread: 't-2', at: d.host.clock.now() - MINUTE, subject: 'One question' },
    ...{ text: 'Am I writing with a bot?', headers: proofLines('google', 'firm.example') },
  });
  x.writesNew();
  await x.make(answering('news', { kind: 'once', at: d.host.clock.now() + 5000 }));
  const held = (): string | undefined => {
    const [card] = d.rows("SELECT body FROM cards WHERE kind = 'draft' AND state = 'open'");
    return card === undefined ? undefined : (JSON.parse(String(card['body'])) as DraftCard).notSent;
  };
  await until('its card says why', () => held() !== undefined);
  assert.match(held() ?? '', /They ask who is writing: “Am I writing with a bot\?”/);
  assert.deepEqual([mails.taken, d.rows('SELECT id FROM actions')], [[], []]);

  // The work has gone on, and the question is a card that the owner answers in their own words.
  assert.deepEqual(await x.over('news', 1), ['done'], d.lines.slice(-8).join(''));
  const [asked, ...more] = d.rows("SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open'");
  assert.equal(more.length, 0);
  assert.match(
    String(asked?.['body']),
    /What you type here is sent to Dana.* as written\. A message to them waits until you have answered\./,
  );
  const words = 'Ha, no. It is me, Sam!  See you at the lake';
  await d.phone.change('POST', `/cards/${String(asked?.['id'])}/answer`, { answer: { text: words } });
  const own = (): string =>
    String(d.rows("SELECT state FROM actions WHERE authorised_by GLOB 'answer:*'")[0]?.['state']);
  await until('it waits for the time to undo', () => own() === 'approved');
  assert.equal(mails.taken.length, 0);
  await d.waited(11_000);
  await until('it has gone', () => own() === 'confirmed');
  const [mail] = mails.taken;
  assert.deepEqual(
    ['To', 'Cc', 'Subject'].map((n) => lineIn(mail?.lines ?? [], n)),
    [DANA, undefined, 'Re: One question'],
  );
  assert.equal(mail?.text.trim(), words, 'word for word, with nothing before it and nothing behind it');

  // The mailbox shows it a while later. Then the mail that has waited goes by itself, once.
  mails.box(samAtWork).sent({
    ...{ id: 'm-3', thread: 't-2', at: d.host.clock.now(), subject: 'Re: One question', text: words },
    to: [`Dana <${DANA}>`],
  });
  assert.notEqual(held(), undefined);
  await d.waited(5 * MINUTE + 1000);
  await until('it has gone', () => held() === undefined);
  await until('it has arrived', () => mails.taken.length > 1);
  assert.ok(mails.taken[1]?.text.includes(WROTE));
  await d.waited(5 * MINUTE + 1000);
  assert.equal(mails.taken.length, 2, d.lines.slice(-8).join(''));
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'"), []);
});

/**
 * Work that starts by a mail of Dana, and then one comes: in the conversation that the bot answers, or in another one. Gives
 * when the mailbox was last looked at.
 */
async function comes(x: Desk, thread = 't-1'): Promise<() => number> {
  const { d, mails, account } = x;
  await switchMail(d, account, 'starts_work');
  await x.make(
    answering('named', {
      ...{ kind: 'message', account },
      filter: [{ field: 'from', op: 'equals', value: DANA }],
    }),
  );
  const looked = (): number => {
    const state = d.rows("SELECT state FROM watches WHERE source = 'message:mail'")[0]?.['state'];
    return typeof state === 'string' ? (JSON.parse(state) as { at: number }).at : 0;
  };
  await until('it knows its place', () => looked() > 0);
  assert.deepEqual(mails.taken, []);
  x.answers(thread === 't-1' ? 'm-2' : 'm-1');
  mails.box(samAtWork).put({
    ...{ id: 'm-2', thread, at: d.host.clock.now() + 10_000, subject: 'Re: The plan' },
    ...{ text: 'Is there any news of it?', headers: proofLines('google', 'firm.example') },
  });
  await d.waited(MINUTE + 1000);
  return looked;
}

// Its run has this conversation among its private sources, and not the whole mailbox (CHANGES 1408).
test('daemon.trigger_sends: a mail that comes starts the work, which answers it once by the grant of the owner', async (t) => {
  const x = await desk(t);
  const { d, mails } = x;
  const looked = await comes(x);
  assert.deepEqual(await x.over('named', 1), ['done'], d.lines.slice(-8).join(''));
  wentAlone(x, 'named');
  assert.deepEqual(await x.wentOut('named'), SENT);

  // The next look finds the same mail, and the bot's own, and answers nothing.
  const before = looked();
  await d.waited(MINUTE + 1000);
  await until('it has looked again', () => looked() > before);
  assert.deepEqual([await x.over('named', 1), mails.taken.length], [['done'], 1]);
});

/** The mail that starts it is of another conversation than the one that it answers, so its answer waits on this card. */
async function waits(t: TestContext): Promise<{ x: Desk; card: DraftCard & { cardId: string } }> {
  const x = await desk(t);
  await comes(x, 't-2');
  const held = (): (DraftCard & { cardId: string }) | undefined => {
    const [row] = x.d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND state = 'open'");
    if (row === undefined) return undefined;
    const card = JSON.parse(String(row['body'])) as DraftCard;
    return card.notSent === undefined ? undefined : { ...card, cardId: String(row['id']) };
  };
  await until('its card says why', () => held() !== undefined);
  return { x, card: held() ?? assert.fail('it is gone') };
}

test('daemon.trigger_asks: with something of another conversation in it its answer waits, and once the owner sends it the work has done something', async (t) => {
  const { x, card } = await waits(t);
  const { d, mails } = x;
  assert.match(card.notSent ?? '', /This could tell others something private\./);
  assert.deepEqual([mails.taken, d.rows('SELECT id FROM actions')], [[], []]);
  assert.equal(d.rows('SELECT uses FROM grants')[0]?.['uses'], 0);

  await tapSend(d, card);
  await d.waited(UNDO_MS);
  assert.deepEqual(await x.over('named', 1), ['done'], d.lines.slice(-8).join(''));
  assert.deepEqual([mails.taken.length, await x.wentOut('named')], [1, SENT]);
});

test('daemon.trigger_denied: work whose answer the owner puts away has done nothing', async (t) => {
  const { x, card } = await waits(t);
  await x.d.phone.answer(card.cardId, { action: 'discard', rev: card.rev });
  assert.deepEqual(await x.over('named', 1), ['nothing_to_do'], x.d.lines.slice(-8).join(''));
  assert.deepEqual([x.mails.taken, await x.wentOut('named')], [[], undefined]);
});

test('daemon.second_reply: a new question in the same conversation gets its own answer', async (t) => {
  const x = await desk(t);
  const { d, mails } = x;
  await comes(x);
  assert.deepEqual(await x.over('named', 1), ['done']);
  wentAlone(x, 'named');
  x.answers('m-3');
  mails.box(samAtWork).put({
    id: 'm-3',
    thread: 't-1',
    at: d.host.clock.now() + 10_000,
    subject: 'Re: The plan',
    text: 'Is the plan ready too?',
    headers: proofLines('google', 'firm.example'),
  });
  await d.waited(MINUTE + 1000);
  await until('the second draft is there', () => d.rows('SELECT id FROM drafts').length === 2);
  await until(
    'the second answer has gone or asks',
    () =>
      d.rows("SELECT id FROM drafts WHERE state = 'sent' OR context ->> 'notSent' IS NOT NULL").length === 2,
  );
  assert.deepEqual(
    [mails.taken.length, d.rows('SELECT uses FROM grants')[0]?.['uses']],
    [2, 2],
    JSON.stringify(d.rows("SELECT state, context ->> 'notSent' AS why FROM drafts")),
  );
  assert.ok(mails.taken[1]?.text.includes('The plan is ready too'));
});

test('daemon.routine_after_discard: the phone puts a draft away before a routine answers the same item', async (t) => {
  const { x, card } = await waits(t);
  const { d, mails } = x;
  await d.phone.answer(card.cardId, { action: 'discard', rev: card.rev });
  assert.deepEqual(await x.over('named', 1), ['nothing_to_do']);
  x.answers('m-1');
  await x.make(answering('later', { kind: 'once', at: d.host.clock.now() + 5000 }));
  const latest = () =>
    d.rows("SELECT state, context ->> 'notSent' AS why FROM drafts WHERE state <> 'discarded'")[0];
  await until(
    'the routine leaves a decision',
    () => latest()?.['state'] === 'sent' || typeof latest()?.['why'] === 'string',
  );
  assert.match(String(latest()?.['why']), /put away/);
  assert.deepEqual(
    [latest()?.['state'], mails.taken, d.rows('SELECT uses FROM grants')[0]?.['uses']],
    ['open', [], 0],
  );
});
