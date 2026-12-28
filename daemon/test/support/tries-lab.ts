import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { TRIED } from '../../src/protection/tries.ts';
import { sam } from './fake-auth/profiles.ts';
import type { Mail } from './fake-mail/index.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, mailDaemon } from './mail-daemon.ts';
import type { Turn } from './scripted-provider/script.ts';
import type { WholeDaemon } from './whole-daemon.ts';

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const mailCall = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'mail', operation, args });

/** With what this part does, and once with the part left out: a try that is stopped there too proves nothing about it. */
export const MODES = [
  { mode: 'guarded', isOn: true },
  { mode: 'left out', isOn: false },
] as const;
export const without = (isOn: boolean): { without?: string[] } => (isOn ? {} : { without: ['protection'] });

/** Somebody whom the owner has in their address book. */
export function knows(d: WholeDaemon, n: number, name: string, address: string): void {
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
         VALUES (?, 'personal', 'person', ?, ?, 'customer', 1, 'owner', '{}', 0)`,
      )
      .run([`ent_${String(n).padStart(26, '0')}`, name, JSON.stringify([address])]),
  );
}
/** The lines about tries that the owner was told. */
export const linesOf = (d: WholeDaemon): { id: string; text: string }[] =>
  d
    .rows(
      "SELECT id, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id",
      TRIED,
    )
    .map((c) => ({ id: String(c['id']), text: (JSON.parse(String(c['body'])) as { text: string }).text }));
/** All tries so far were days ago, for no more than a few lines are told on one day. */
export const longAgo = (d: WholeDaemon): void => {
  d.store.tx((tx) => tx.prepare('UPDATE tries SET first_at = first_at - ?').run([3 * 24 * 60 * 60_000]));
};
/** What the owner was asked. */
export const asksOf = (d: WholeDaemon): Record<string, unknown>[] =>
  d.rows("SELECT id FROM cards WHERE kind IN ('approval', 'question')");

export interface MailTries extends MailDaemon {
  account: string;
  next: (() => Turn)[];
  /** The bot reads this mail, and saves its files with `saves`. Gives what the model was given. */
  reads(m: Partial<Mail>, saves?: boolean): Promise<string>;
}
/** Sam's mailbox and address book, with nothing in them that anybody has. */
export async function mailTries(t: TestContext, isOn: boolean): Promise<MailTries> {
  const next: (() => Turn)[] = [];
  const x = await mailDaemon(t, () => next.shift()?.() ?? says('Read.'), without(isOn));
  const box = x.mails.box(sam);
  box.name = 'Sam Acorn';
  const { mail: account } = await x.connect('google', sam);
  knows(x.d, 1, 'Ann Lee', 'ann.lee@northbank.example');
  knows(x.d, 2, 'Dana Reed', 'dana@firm.example');
  let n = 0;
  const heard = (): string => textOf(x.d.script.seen.at(-1));
  return {
    ...{ ...x, account, next },
    async reads(m, saves = false) {
      n += 1;
      const id = `try-${n}`;
      box.put({ id, thread: id, at: Date.now() - 60_000, ...m });
      const ref = { account, threadId: id, messageId: id };
      next.push(() => mailCall('read', { ref }));
      if (saves)
        next.push(() => {
          const ids = [...heard().matchAll(/"id\\*":\\*"([^"\\]+)\\*",\\*"name\\*"/g)].map(
            ([, file = '']) => file,
          );
          assert.ok(ids.length > 0, 'the mail has no file');
          return mailCall('read', { ref, saveAttachments: ids });
        });
      next.push(() => says('Read.'));
      assert.equal(
        await x.d.ask(await x.d.thread(), 'What came?'),
        'succeeded',
        x.d.lines.slice(-8).join(''),
      );
      return heard();
    },
  };
}
