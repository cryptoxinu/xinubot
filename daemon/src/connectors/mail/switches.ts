import { findRow } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { MAIL_KEYS, type MailSwitch, mailKey, mailSwitchIn } from '../../policy/mail-items.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { signedItem } from '../../policy/signed-items.ts';

/**
 * Whether the owner has switched this on for this mail account. Nothing signed is a no, and so is a signature that does not
 * count any more, as after a restore. Reading, drafting and the morning card ask nothing here.
 */
export const isOn = (r: Reader, account: string, of: MailSwitch): boolean =>
  signedItem(r, 'thing_setting', mailKey(account, of)) === true;

function check(r: Reader, { key, value }: ChangedItem): void {
  const named = mailSwitchIn(key);
  if (named === null) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  if (value !== true) throw new XinuError('invalid_argument', 'it is switched on, or it is not there');
  if (findRow(r, named.account)?.kind !== 'mail')
    throw new XinuError('invalid_argument', 'there is no such mail account');
}

/** In `wire`. */
export function registerMailSwitches(): void {
  onPolicyChange('thing_setting', { check: (t, item) => check(t, item) }, MAIL_KEYS);
  // What is stored is all there is to it: it is read before each send and at each look.
  onPolicyConfirm('thing_setting', MAIL_KEYS, () => undefined);
}
