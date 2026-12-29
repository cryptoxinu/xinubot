import type { Reader } from '../engine/rows.ts';
import { MAIL_KEYS, type OwnMailbox, mailboxIn, mailboxKey, mailboxOf } from './mail-items.ts';
import { countingItems, signedItem, signingOf } from './signed-items.ts';

/** What the owner has signed of this mailbox. Null: it is their own. */
export const ownMailbox = (r: Reader, account: string): OwnMailbox | null =>
  mailboxOf(signedItem(r, 'thing_setting', mailboxKey(account)));

export interface StartingMailbox {
  account: string;
  bot: string;
  space: string;
  /** Under which signature. */
  signing: string;
}
/** Of each bot in each space the one mailbox that starts its work: the last that the owner gave it with an address of theirs. */
export function startingMailboxes(r: Reader): StartingMailbox[] {
  const all = countingItems(r, 'thing_setting').flatMap(({ key }) => {
    const account = key.startsWith(MAIL_KEYS) ? mailboxIn(key) : null;
    const own = account === null ? null : ownMailbox(r, account);
    if (account === null || own === null || own.from.length === 0) return [];
    const space = r.prepare('SELECT space FROM accounts WHERE id = ?').get([account])?.['space'];
    const given = signingOf(r, 'thing_setting', mailboxKey(account));
    return given === null || typeof space !== 'string'
      ? []
      : [{ account, bot: own.bot, space, signing: given.id, at: given.at }];
  });
  // Of two in one moment the name of the signature says which was the later one.
  const newest = all.toSorted((a, b) => b.at - a.at || (a.signing < b.signing ? 1 : -1));
  return newest.filter((m, i) => newest.findIndex((x) => x.bot === m.bot && x.space === m.space) === i);
}
/** The mailbox whose place this one takes: what the owner mails to the bot has started its work from there up to now. */
export const replacedBy = (r: Reader, account: string, space: string, own: OwnMailbox): string | null =>
  own.from.length === 0
    ? null
    : (startingMailboxes(r).find((m) => m.account !== account && m.bot === own.bot && m.space === space)
        ?.account ?? null);
