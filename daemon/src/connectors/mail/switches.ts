import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import {
  MAIL_KEYS,
  type MailSwitch,
  mailKey,
  mailSwitchIn,
  mailboxIn,
  mailboxOf,
} from '../../policy/mail-items.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { dropSettings, settingKeysOf } from '../../policy/setting-rows.ts';
import { signedItem, signingOf } from '../../policy/signed-items.ts';
import type { Tx } from '../../store/index.ts';
import type { Drafts } from '../../voices/drafts.ts';
import { parseHandle } from '../shared/handles.ts';
import { addressesOf, botOf } from './bots-own.ts';
import { notedFrom } from './index.ts';

/**
 * Whether the owner has switched this on for this mail account. Nothing signed is a no, and so is a signature that does not
 * count any more, as after a restore. Reading, drafting and the morning card ask nothing here.
 */
export const isOn = (r: Reader, account: string, of: MailSwitch): boolean =>
  signedItem(r, 'thing_setting', mailKey(account, of)) === true;

/**
 * The one time that the owner has switched it on which counts now: each has a name of its own, and its moment. Null while
 * it is off. What was found under one of them is nothing under the next.
 */
export function activationOf(r: Reader, account: string, of: MailSwitch): { id: string; at: number } | null {
  return isOn(r, account, of) ? signingOf(r, 'thing_setting', mailKey(account, of)) : null;
}

export interface SwitchParts {
  drafts: () => Pick<Drafts, 'mayGoAgain'> | null;
  /** Asks the service for the address of this account once more. */
  read: (a: Account) => void;
  /** Somebody may wait for new mail, so it is looked at once: the sooner its place is known, the less is in doubt. */
  waited: () => void;
  /** Whether this bot is at work in this space. */
  hasBot: (r: Reader, bot: string, space: string) => boolean;
  /** A mailbox has become the own address of a bot, or is the owner's again. */
  given: () => void;
}
function check(r: Reader, { key, value }: ChangedItem, p: SwitchParts): void {
  const mailbox = mailboxIn(key);
  const account = mailbox ?? mailSwitchIn(key)?.account;
  if (account === undefined) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  const a = findRow(r, account);
  if (mailbox !== null) {
    const own = mailboxOf(value);
    if (own === null)
      throw new XinuError('invalid_argument', 'say whose it is, and the addresses from which only you write');
    if (a === null || !p.hasBot(r, own.bot, a.space))
      throw new XinuError('invalid_argument', 'no such bot works in the space of this mail account');
    const itself = addressesOf(a.config);
    if (own.from.some((x) => itself.includes(parseHandle('email', x)?.value ?? x)))
      throw new XinuError('invalid_argument', 'that is the address of the mailbox itself. Name one of yours');
  } else if (value !== true) throw new XinuError('invalid_argument', 'it is switched on, or it is not there');
  if (a?.kind !== 'mail') throw new XinuError('invalid_argument', 'there is no such mail account');
  // It is meant for one address. After another sign-in the one that is noted can be that of the person before.
  if (notedFrom(r, a) !== null) return;
  if (a.state !== 'ok') throw new XinuError('conflict', 'sign in to this mail account first');
  // It is asked for after a sign-in. That can have failed, and an older version kept no word of when it was.
  p.read(a);
  throw new XinuError('conflict', 'the address of this mail account is not read yet. Try again in a moment');
}

const ENDED: Readonly<Record<MailSwitch, string>> = {
  sends: 'no mail goes out from it',
  starts_work: 'new mail in it starts no work',
};
const NOT_OF_BOT = 'it is not the address of a bot';
/**
 * The owner has switched it on for whoever was behind the account then. When that is another person or another address now,
 * both end as at a restore, and a card says so.
 */
export function endSwitches(t: Tx, { id, label, space }: Account, other: 'person' | 'address'): void {
  const were = (['sends', 'starts_work'] as const).filter((of) => isOn(t, id, of));
  const wasOfBot = botOf(t, id) !== null;
  dropSettings(t, settingKeysOf(t, `${MAIL_KEYS}${id}`));
  if (were.length === 0 && !wasOfBot) return;
  const what = [...were.map((of) => ENDED[of]), ...(wasOfBot ? [NOT_OF_BOT] : [])].join(', and ');
  const why = other === 'person' ? 'may belong to somebody else now' : 'has another address now';
  const text = (name: string): string => `${name} ${why}, so ${what} until you switch that on again.`;
  const threadId = noticeThread(t, [space]);
  // In a talk of another space it says no more than that there is one.
  const card = putNotice(
    t,
    threadId === null
      ? { code: 'mail_switched_off', text: text('A mail account of another space') }
      : {
          ...{ code: 'mail_switched_off', text: text(`The mail account “${label}”`), threadId },
          labels: { spaces: [space], private: true, untrusted: false, privateSources: [id] },
        },
  );
  if (card !== null) return;
  // No conversation yet. By delivery the account may have moved spaces or been switched back on.
  const actions = [
    ...were.map((of) => (of === 'sends' ? 'mail sending' : 'automations triggered by new mail')),
    ...(wasOfBot ? ['the address of a bot'] : []),
  ];
  const change = other === 'person' ? 'may have changed hands' : 'changed its address';
  const past = `We switched off ${actions.join(' and ')} because a mail account ${change}.`;
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at)
     SELECT id, ?, json_array(?), created_at FROM accounts WHERE id = ?
     ON CONFLICT (account_id, stream) DO UPDATE SET position = json_insert(position, '$[#]', ?)`,
  ).run([OFF, past, id, past]);
}
const OFF = 'mail.switched_off';

export function resumeSwitches(t: Tx): void {
  const threadId = noticeThread(t);
  if (threadId === null) return;
  const rows = t.prepare('SELECT account_id, position FROM cursors WHERE stream = ?').all([OFF]);
  for (const row of rows) {
    const texts = JSON.parse(String(row['position'])) as string[];
    for (const saved of texts) {
      // Older versions queued the same present-tense wording as an immediate notice.
      const text = saved.startsWith('A mail account ') ? `An earlier notice said “${saved}”` : saved;
      putNotice(t, { code: 'mail_switched_off', text, threadId });
    }
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([
      String(row['account_id']),
      OFF,
    ]);
  }
}

/** In `wire`. */
export function registerMailSwitches(p: SwitchParts): void {
  onPolicyChange('thing_setting', { check: (t, item) => check(t, item, p) }, MAIL_KEYS);
  // What is stored is all there is to it: it is read before each send and at each look. A draft whose last try met the
  // switch says so, and has "Send" again once it is on.
  onPolicyConfirm('thing_setting', MAIL_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    if (mailboxIn(key) !== null) {
      p.given();
      p.waited();
      return;
    }
    const named = mailSwitchIn(key);
    if (value !== true || named === null) return;
    if (named.of === 'sends') p.drafts()?.mayGoAgain(t, named.account);
    else p.waited();
  });
}
