import { findRow } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { SETUP_VERSION, TELEGRAM_KEYS, setupIn } from '../../policy/telegram-items.ts';
import { TELEGRAM } from './account.ts';

function check(r: Reader, { key, value }: ChangedItem): void {
  const account = setupIn(key);
  if (account === null) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  if (value !== SETUP_VERSION)
    throw new XinuError('invalid_argument', 'these are not the words of this version');
  if (findRow(r, account)?.kind !== TELEGRAM)
    throw new XinuError('invalid_argument', 'there is no such Telegram account');
}

/** In `wire`. `signed`: called in the transaction in which the owner has allowed it for this account (rule 24). */
export function registerTelegramSigning(signed: (account: string) => void): void {
  onPolicyChange('thing_setting', { check }, TELEGRAM_KEYS);
  onPolicyConfirm('thing_setting', TELEGRAM_KEYS, (_t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    const account = setupIn(key);
    if (account !== null && value === SETUP_VERSION) signed(account);
  });
}
