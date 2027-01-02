import { findRow, rootOf } from '../connections/rows.ts';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import { dropSettings, settingKeysOf } from '../policy/setting-rows.ts';
import { SHEET_KEYS, readersIn, sheetKey } from '../policy/sheet-items.ts';
import { signedItem } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import { type Link, type OnlineSheet, fileOf, isOnline, linksIn, nameOf } from './link.ts';

type Place = Pick<OnlineSheet, 'account' | 'fileId'>;

/** The people whom the owner has signed for, who may open this sheet too. Null: nobody else may. It is read at each use. */
export const readersOf = (r: Reader, at: Place): string[] | null =>
  readersIn(signedItem(r, 'thing_setting', sheetKey(at)));
/** It is over, whoever ended it. To name them again takes another signature. */
export const endReaders = (t: Tx, at: Place): void => {
  dropSettings(t, settingKeysOf(t, sheetKey(at)));
};

/**
 * What was signed for sheets of accounts that are gone or are being removed, and for sheets that no tracker names any more:
 * a purge takes the link with its file, and a tracker that goes takes its own.
 */
export function orphansIn(r: Reader): string[] {
  const keys = settingKeysOf(r, SHEET_KEYS.slice(0, -1));
  if (keys.length === 0) return [];
  const named = new Set(
    linksIn(r, 'known', 'on', 'held', 'ended').flatMap(({ file }) =>
      isOnline(file) ? [sheetKey(file)] : [],
    ),
  );
  return keys.filter((key) => {
    const a = findRow(r, key.split(':')[1] ?? '');
    return !named.has(key) || a === null || a.state === 'removing' || rootOf(r, a).state === 'removing';
  });
}

export const linksWith = (r: Reader, key: string): Link[] =>
  linksIn(r, 'known', 'on', 'held').filter(({ file }) => isOnline(file) && sheetKey(file) === key);

function check(r: Reader, { key, value }: ChangedItem): void {
  if (value === null) return;
  if (readersIn(value) === null)
    throw new XinuError(
      'invalid_argument',
      'the people are named by their addresses, each once and in order',
    );
  if (linksWith(r, key).length === 0)
    throw new XinuError('invalid_argument', 'no tracker was filled from such a sheet');
}
/** What the owner signs, beside the sentence with the addresses. */
function words(r: Reader, { key, value }: ChangedItem): string[] {
  if (value === null) return [];
  return [
    ...linksWith(r, key).map((l) => `${nameOf(l.collection)} may follow the sheet “${fileOf(l)}”.`),
    'What these people write in it comes into the tracker, marked as from others.',
  ];
}

/** In `wire`. `signed`: the owner has just named the people of the sheet with this key. */
export function registerReaders(signed: (t: Tx, key: string) => void): void {
  onPolicyChange('thing_setting', { check, words }, SHEET_KEYS);
  onPolicyConfirm('thing_setting', SHEET_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    if (value !== null) signed(t, key);
  });
}
