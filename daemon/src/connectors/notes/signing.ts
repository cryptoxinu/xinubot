import { changeRow, findRow } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { NOTES_KEYS, type NotesScope, notesIn, notesKey, scopeIn } from '../../policy/notes-items.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { signedItem } from '../../policy/signed-items.ts';
import type { Clock } from '../../ports.ts';
import { openOf } from '../../store/index.ts';

export const APPLE_NOTES = 'apple_notes';

/** Which notes the owner has signed for this account. Null: none, and nothing is asked of any Mac. */
export const signedScope = (r: Reader, account: string): NotesScope | null =>
  scopeIn(signedItem(r, 'thing_setting', notesKey(account)));

function check(r: Reader, { key, value }: ChangedItem): void {
  const account = notesIn(key);
  if (account === null) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  if (scopeIn(value) === null)
    throw new XinuError('invalid_argument', 'this does not say which notes, on which Mac');
  if (findRow(r, account)?.kind !== APPLE_NOTES)
    throw new XinuError('invalid_argument', 'there is no such connection to Notes');
}

/**
 * In `wire`. The row learns the name of the Mac from what was signed, for the line that the page shows. `signed`: runs once
 * the signature is in force, as the owner has nothing more to do.
 */
export function registerNotesSigning(clock: Clock, signed: (account: string) => void): void {
  onPolicyChange('thing_setting', { check }, NOTES_KEYS);
  onPolicyConfirm('thing_setting', NOTES_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    const [account, scope] = [notesIn(key), scopeIn(value)];
    if (account === null || scope === null || findRow(t, account) === null) return;
    changeRow(t, clock, account, { config: { mac: scope.mac.name } });
    openOf(t).afterCommit.push(() => {
      signed(account);
    });
  });
}
