import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DraftCard, JsonObject, PrepareAnswer } from '@xinu/proto';
import { samAtWork } from './fake-auth/profiles.ts';
import { type MailProvider, proofLines } from './fake-mail/index.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, mailDaemon, tapSend } from './mail-daemon.ts';
import { mandateApp } from './mandate-app.ts';
import { ownTexts } from './own-texts.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';

const HOUR = 60 * 60_000;
export const UNDO_MS = 10_000;
export const [DANA, KIM] = ['dana@firm.example', 'kim@other.example'];
/** What the bot writes for the owner. */
export const WROTE = "The key's at the front desk, so just ask there.";
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

export type Shown = DraftCard & { cardId: string; cardState: string };
export interface Desk extends MailDaemon {
  /** The mail account, and the sign-in that it is a part of. */
  account: string;
  suite: string;
  /** The bot drafts an answer to Dana's mail once more. */
  draft(): Promise<Shown>;
  now(s: Shown): Shown;
  /** One tap on "Send": the phone prepares, and signs what came back. */
  send(s: Shown, text?: string): Promise<PrepareAnswer>;
  action(id: string): Record<string, unknown>;
}
/** Dana is a customer, the owner has said so, and the voice for customers knows how the owner writes. */
export function knowsDana(d: WholeDaemon): void {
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
/**
 * The owner has written to Dana before, and has signed that this bot may answer them in this conversation of Work without
 * the owner. `coversDisclosure`: also with something private from elsewhere in its hand.
 */
export async function mayAnswerDana(
  d: WholeDaemon,
  account: string,
  conversation: string,
  coversDisclosure = false,
  bot = 'primary',
  subject: JsonObject = { kind: 'conversation', account, conversation, recipients: [DANA] },
): Promise<void> {
  d.store.tx((tx) =>
    d.host.port('contactsSent').record(tx, account, DANA, d.host.clock.now() - HOUR, 'owner'),
  );
  const sheets = mandateApp(d, d.phone);
  const covers = { coversTainted: true, coversDisclosure };
  const offer = await sheets.stage({
    ...{ bot, space: 'work', everyday: true },
    add: [{ tool: 'draft_message', operation: 'send', subject, ...covers }],
  });
  await sheets.confirm(sheets.sign(offer));
}
/** A bot that writes Dana a new mail, whatever it is asked. */
export const writesToDana = (seen: Seen): Turn => {
  if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text: WROTE, missing: [] }));
  if (seen.blocks.at(-1)?.type === 'tool_result') return says('It is on the card.');
  const args = {
    ...{ op: 'draft', channel: 'mail', brief: 'the key is at the front desk', subject: 'The key' },
    recipients: [{ handle: DANA }],
  };
  return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
};
/** The owner has a mail of Dana, with Kim among its readers, and a bot that drafts the answer. */
export async function desk(t: TestContext, p: MailProvider): Promise<Desk> {
  let account = '';
  const answers = (seen: Seen): Turn => {
    if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text: WROTE, missing: [] }));
    if (seen.blocks.at(-1)?.type === 'tool_result') return says('It is on the card.');
    const args = {
      ...{ op: 'draft', channel: 'mail', brief: 'the key is at the front desk' },
      recipients: [{ handle: DANA }],
      thread: { channel: 'mail', account, threadId: 't-1', messageId: 'm-1' },
    };
    return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
  };
  const x = await mailDaemon(t, answers, { spaces: ['personal', 'work'] });
  const { d, mails } = x;
  assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
  const { mail, suite } = await x.connect(p, samAtWork, 'work');
  account = mail;
  mails.box(samAtWork).put({
    ...{ id: 'm-1', thread: 't-1', at: Date.now() - HOUR, subject: 'The key', text: 'Where is the key?' },
    ...{ cc: [`Kim <${KIM}>`], headers: proofLines(p, 'firm.example') },
  });
  const cardOf = (where: string, value: string): Shown => {
    const sql = `SELECT id, state, body FROM cards WHERE kind = 'draft' AND ${where} ORDER BY id DESC LIMIT 1`;
    const [row] = d.rows(sql, value);
    assert.ok(row !== undefined, d.lines.slice(-8).join(''));
    const body = JSON.parse(String(row['body'])) as DraftCard;
    return { ...body, cardId: String(row['id']), cardState: String(row['state']) };
  };
  return {
    ...{ ...x, account, suite },
    async draft() {
      const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
      const { id } = thread as { id: string };
      assert.equal(await d.ask(id, 'Tell Dana where the key is.'), 'succeeded', d.lines.slice(-8).join(''));
      return cardOf('thread_id = ?', id);
    },
    now: (s) => cardOf('id = ?', s.cardId),
    send: (s, text) => tapSend(d, s, text),
    action: (id) =>
      d.rows('SELECT * FROM actions WHERE id = ?', id)[0] ?? assert.fail('there is no such send'),
  };
}
