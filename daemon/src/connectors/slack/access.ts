import type { Json } from '@xinu/proto';
import { changeRow, findRow, signInOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { type Reader, epochOf } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { dropSettings, settingKeysOf } from '../../policy/setting-rows.ts';
import { signedItem, signingOf } from '../../policy/signed-items.ts';
import {
  SLACK_KEYS,
  slackConversationKey,
  slackItemIn,
  slackKey,
  slackStartsKey,
} from '../../policy/slack-items.ts';
import { watchedBy } from '../../scheduler/triggers/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { Access, SlackConfig } from './types.ts';
import { retireMentions } from './watch-state.ts';

// What bots may do in each conversation of a workspace. The row holds the exceptions alone: what is not in it is read, and
// nobody posts there before the owner has signed a first post or has chosen it in the picker.

export const configOf = (a: Pick<Account, 'config'>): SlackConfig => a.config;

/** A yes to posting is one of this installation: after a restore the conversation is read, until the owner says it again. */
export function accessOf(r: Reader, a: Pick<Account, 'config'>, conversation: string): Access {
  const entry = configOf(a).conversations?.find((x) => x.id === conversation);
  if (entry?.access === 'none') return 'none';
  return entry?.access === 'write' && entry.epoch === epochOf(r) ? 'write' : 'read';
}
export function setAccess(t: Tx, clock: Clock, account: string, conversation: string, access: Access): void {
  const a = findRow(t, account);
  if (a?.kind !== 'slack' || a.state === 'removing' || accessOf(t, a, conversation) === access) return;
  const others = (configOf(a).conversations ?? []).filter((x) => x.id !== conversation);
  const mine =
    access === 'read'
      ? []
      : [{ id: conversation, access, ...(access === 'write' ? { epoch: epochOf(t) } : {}) }];
  const opened =
    accessOf(t, a, conversation) === 'none'
      ? { reopened: { ...configOf(a).reopened, [conversation]: clock.now() } }
      : {};
  changeRow(t, clock, account, { config: { conversations: [...others, ...mine], ...opened } });
}
/** The owner is not in these any more: what they had allowed there ends, and a later way back begins with reading. */
export function endLeft(
  t: Tx,
  clock: Clock,
  started: Account,
  isThere: (id: string) => boolean,
  beforeEnd?: (r: Reader) => void,
  departed: readonly string[] = [],
): void {
  // Signing a room while Slack answers changes the account revision but keeps this sign-in.
  const a = findRow(t, started.id);
  if (
    a?.kind !== 'slack' ||
    a.paused ||
    a.state !== 'ok' ||
    a.generation !== started.generation ||
    signInOf(t, a) !== signInOf(t, started)
  )
    return;
  // Read access has no entry in conversations, but can still have an opening time.
  const { conversations = [], reopened = {} } = configOf(a);
  const opened = Object.entries(reopened);
  const kept = opened.filter(([id]) => isThere(id));
  const writes = conversations.filter(({ id, access }) => access === 'write' && !isThere(id));
  const watches = watchedBy(t, 'message:slack').filter((w) => w.accountId === a.id);
  if (watches.length === 0 && writes.length === 0 && kept.length === opened.length) return;
  beforeEnd?.(t);
  if (watches.length > 0) retireMentions(t, a.id, watches, isThere, clock.now(), departed);
  if (kept.length !== opened.length)
    changeRow(t, clock, a.id, { config: { reopened: Object.fromEntries(kept) } });
  for (const { id } of writes) {
    setAccess(t, clock, a.id, id, 'read');
    dropSettings(t, [slackConversationKey(a.id, id)]);
  }
}
/** The account may be somebody else's now, so nothing that was signed for it holds. */
export function endAll(t: Tx, clock: Clock, account: string): void {
  dropSettings(t, settingKeysOf(t, slackKey(account)));
  if (findRow(t, account) !== null)
    changeRow(t, clock, account, { config: { conversations: [], reopened: {} } });
}

/** Whether the owner has signed that a new message there may start work, by the one signature that counts now. */
export function startsWork(r: Reader, account: string): { id: string; at: number } | null {
  const key = slackStartsKey(account);
  return signedItem(r, 'thing_setting', key) === true ? signingOf(r, 'thing_setting', key) : null;
}

function check(r: Reader, { key, value }: ChangedItem): void {
  const item = slackItemIn(key);
  if (item === null) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  const allowed: Json[] = item.of === 'starts_work' ? [true] : ['none', 'write'];
  if (!allowed.includes(value)) throw new XinuError('invalid_argument', 'this setting has no such value');
  if (findRow(r, item.account)?.kind !== 'slack')
    throw new XinuError('invalid_argument', 'there is no such Slack account');
}

/** In `wire`. `waited`: somebody may wait for new messages, so the sooner their place is known, the less is in doubt. */
export function registerSlackSettings(p: { clock: Clock; waited: () => void }): void {
  onPolicyChange('thing_setting', { check }, SLACK_KEYS);
  onPolicyConfirm('thing_setting', SLACK_KEYS, (t, changed) => {
    const { key, value } = changed as unknown as ChangedItem;
    const item = slackItemIn(key);
    if (item?.of === 'conversation')
      setAccess(
        t,
        p.clock,
        item.account,
        item.conversation,
        value === 'none' || value === 'write' ? value : 'read',
      );
    else if (item !== null && value === true) p.waited();
  });
}
