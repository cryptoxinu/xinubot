import { changeRow, findRow } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { timeOfId } from '../../ids.ts';
import { NOTES_KEYS, type NotesScope, notesIn, notesKey, scopeIn } from '../../policy/notes-items.ts';
import { visible } from '../../policy/odd-characters.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../../policy/registries.ts';
import { signedItem } from '../../policy/signed-items.ts';
import type { Clock } from '../../ports.ts';
import { openOf } from '../../store/index.ts';

export const APPLE_NOTES = 'apple_notes';

/** Which notes the owner has signed for this account. Null: none, and nothing is asked of any Mac. */
export const signedScope = (r: Reader, account: string): NotesScope | null =>
  scopeIn(signedItem(r, 'thing_setting', notesKey(account)));

/** Two connections can both be called Notes, even on the same Mac. */
function called(r: Reader, key: string): string | undefined {
  const id = notesIn(key);
  if (id === null) return undefined;
  const row = findRow(r, id);
  if (row === null) return undefined;
  const quote = (s: string): string => `"${visible(s).replaceAll('"', "'")}"`;
  const space = row.space.slice(0, 1).toUpperCase() + row.space.slice(1);
  // Neither the order of the connections nor the names on the other Macs should change a pending sheet.
  const added = new Date(timeOfId(id)).toISOString().slice(0, 19).replace('T', ' ');
  const name = `the Notes connection ${quote(row.label)} in ${space}, added ${added} UTC, ID ending in ${id.slice(-8)}`;
  const scope = signedScope(r, id);
  if (scope === null) return name;
  const accounts = scope.accounts.map((a) => quote(a.name)).join(', ');
  return `${name} (${accounts} on the Mac ${quote(scope.mac.name)})`;
}

/** The Notes accounts on this Mac already used by another connection, including choices on the same sheet. */
export function accountsOfOthers(
  r: Reader,
  account: string,
  mac: string,
  all: readonly ChangedItem[] = [],
): ReadonlySet<string> {
  const rows = r
    .prepare("SELECT id FROM accounts WHERE kind = ? AND id <> ? AND state <> 'removing'")
    .all([APPLE_NOTES, account]);
  const scopes = rows.flatMap((x) => signedScope(r, String(x['id'])) ?? []);
  for (const { key, value } of all) {
    const other = notesIn(key);
    if (other === null || other === account) continue;
    const scope = scopeIn(value);
    if (scope !== null) scopes.push(scope);
  }
  return new Set(scopes.filter((s) => s.mac.id === mac).flatMap((s) => s.accounts.map((x) => x.id)));
}

function check(r: Reader, { key, value }: ChangedItem, all: readonly ChangedItem[]): void {
  const account = notesIn(key);
  if (account === null) throw new XinuError('invalid_argument', 'there is no such setting');
  if (value === null) return;
  const scope = scopeIn(value);
  if (scope === null) throw new XinuError('invalid_argument', 'this does not say which notes, on which Mac');
  if (findRow(r, account)?.kind !== APPLE_NOTES)
    throw new XinuError('invalid_argument', 'there is no such connection to Notes');
  const others = accountsOfOthers(r, account, scope.mac.id, all);
  if (scope.accounts.some((a) => others.has(a.id)))
    throw new XinuError('invalid_argument', 'these notes are already connected on this Mac');
}

/**
 * In `wire`. The row learns the name of the Mac from what was signed, for the line that the page shows. `signed`: runs once
 * the signature is in force, as the owner has nothing more to do.
 */
export function registerNotesSigning(
  clock: Clock,
  beforeStage: (item: ChangedItem) => Promise<void>,
  signed: (account: string) => void,
): void {
  onPolicyChange('thing_setting', { check, beforeStage, called }, NOTES_KEYS);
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
