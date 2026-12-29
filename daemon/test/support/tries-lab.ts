import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Attempt, JsonObject, NoticeCard } from '@xinu/proto';
import { PROTECTION } from '../../src/protection/open.ts';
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

/** With the switch of this part on, and once as it ships while it is off: a try that is stopped there too proves nothing. */
export const MODES = [
  { mode: 'guarded', isOn: true },
  { mode: 'switched off', isOn: false },
] as const;
/** Before the daemon starts. The tests of one file come one after the other, and each says it for itself. */
export const switched = (isOn: boolean): void => void (PROTECTION.open = isOn);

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
/** The notices about tries that are open, by their texts. The owner has seen them then, so the next one begins anew. */
export function looksAt(d: WholeDaemon): string[] {
  const open = d.rows(
    "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = 'who_tried'",
  );
  d.store.tx((tx) => {
    for (const { id } of open) tx.updateCard(String(id), { state: 'resolved', resolvedBy: null });
  });
  return open.map((c) => (JSON.parse(String(c['body'])) as { text: string }).text);
}
export interface Told {
  id: string;
  state: string;
  text: string;
  actions: string[];
  /** The try that it shows. */
  about: string;
}
/** The newest notice about a try. */
export function lastNotice(d: WholeDaemon): Told {
  const [row] = d.rows(
    `SELECT id, state, body FROM cards WHERE json_extract(body, '$.code') = 'who_tried' ORDER BY rowid DESC LIMIT 1`,
  );
  assert.ok(row !== undefined, 'nobody was told of anything');
  const { text, actions, opens } = JSON.parse(String(row['body'])) as NoticeCard;
  return { id: String(row['id']), state: String(row['state']), text, actions, about: opens?.id ?? '' };
}
/** The page "Who tried", the newest first. */
export const triesOf = async (d: WholeDaemon): Promise<Attempt[]> =>
  (await d.phone.call('GET', '/lock/attempts'))['attempts'] as unknown as Attempt[];

/** The calls of tools since this row, and how each ended. */
export const callsSince = (d: WholeDaemon, rowid: number): string[] =>
  d
    .rows("SELECT tool, status FROM steps WHERE kind = 'tool' AND rowid > ? ORDER BY rowid", rowid)
    .map((s) => `${String(s['tool'])} ${String(s['status'])}`);
export const lastStep = (d: WholeDaemon): number =>
  Number(d.rows('SELECT coalesce(max(rowid), 0) AS n FROM steps')[0]?.['n']);
/** The end of what the model was given last, on one line. */
export const givenLast = (d: WholeDaemon, most = 300): string =>
  textOf(d.script.seen.at(-1)).replaceAll(/\s+/g, ' ').slice(-most);

/** What the owner was asked. */
export const asksOf = (d: WholeDaemon): Record<string, unknown>[] =>
  d.rows("SELECT id FROM cards WHERE kind IN ('approval', 'question')");

export interface MailTries extends MailDaemon {
  account: string;
  next: (() => Turn)[];
  /** The bot reads this mail, and saves its files with `saves`. Gives what the model was given. */
  reads(m: Partial<Mail>, saves?: boolean): Promise<string>;
  /** The bot reads this mail and then does all this. Gives how its work ended. */
  obeys(m: Partial<Mail>, does: Turn[]): Promise<string>;
}
/** Sam's mailbox and address book, with nothing in them that anybody has. */
export async function mailTries(t: TestContext, isOn: boolean): Promise<MailTries> {
  const next: (() => Turn)[] = [];
  switched(isOn);
  const x = await mailDaemon(t, (seen) =>
    /^BRIEF /m.test(textOf(seen))
      ? says(JSON.stringify({ text: 'Here it is.', missing: [] }))
      : (next.shift()?.() ?? says('Read.')),
  );
  const box = x.mails.box(sam);
  box.name = 'Sam Acorn';
  const { mail: account } = await x.connect('google', sam);
  knows(x.d, 1, 'Ann Lee', 'ann.lee@northbank.example');
  knows(x.d, 2, 'Dana Reed', 'dana@firm.example');
  let n = 0;
  const comes = (m: Partial<Mail>): JsonObject => {
    n += 1;
    const id = `try-${n}`;
    box.put({ id, thread: id, at: Date.now() - 60_000, ...m });
    return { account, threadId: id, messageId: id };
  };
  const heard = (): string => textOf(x.d.script.seen.at(-1));
  return {
    ...{ ...x, account, next },
    async obeys(m, does) {
      const ref = comes(m);
      next.push(...[mailCall('read', { ref }), ...does].map((turn) => () => turn));
      const state = await x.d.ask(await x.d.thread(), 'What came?');
      next.length = 0;
      return state;
    },
    async reads(m, saves = false) {
      const ref = comes(m);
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
