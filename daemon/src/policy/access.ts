import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import {
  ASK_FIRST,
  type AccessValue,
  FULL_ACCESS,
  SEND_KEY,
  accessValue,
  botOfAccess,
  countingAccess,
  isAccessKey,
} from './access-items.ts';
import { isImported } from './correspondents.ts';
import { accessManifest } from './registries.ts';
import { type ItemInForce, findItem, itemsInForce } from './signed-items.ts';
import type { Access, RecipientKind } from './types.ts';

/** The digest that the owner signed for this bot, or null: this bot asks first. Read at every use (R-265). */
export function signedAccess(r: Reader, bot: string): string | null {
  const item =
    findItem(r, 'thing_setting', `${bot}.${FULL_ACCESS}`) ?? findItem(r, 'thing_setting', FULL_ACCESS);
  if (item === null) return null;
  const said = countingAccess(item.key, item.value, item.trust) as AccessValue;
  return said === ASK_FIRST ? null : said.manifest;
}
export function sendChoice(r: Reader, kind: RecipientKind): 'show' | 'send' {
  const item = findItem(r, 'thing_setting', `send.${kind}`);
  return item !== null && countingAccess(item.key, item.value, item.trust) === 'send' ? 'send' : 'show';
}

/** Refuses a choice that nobody could mean: one of an older or a newer list than the owner is shown here. */
export function checkAccess(key: string, value: Json): void {
  if (SEND_KEY.test(key)) {
    if (value !== null && value !== 'show' && value !== 'send')
      throw new XinuError('invalid_argument', 'this is "show" or "send"');
    return;
  }
  if (value === null) return;
  const said = accessValue(value);
  if (said === null) throw new XinuError('invalid_argument', 'full access is on, or "Ask first"');
  if (said === ASK_FIRST) return;
  const manifest = accessManifest();
  if (manifest === undefined) throw new XinuError('unsupported', 'full access is not in this version yet');
  if (said.manifest !== manifest.current().digest)
    throw new XinuError('conflict', 'what full access turns on has changed since this was shown', {
      manifest: manifest.current().digest,
    });
}

/** The choices that were signed for an older list than the present one, with what is new since. */
export function olderChoices(r: Reader): { key: string; from: string }[] {
  const manifest = accessManifest();
  if (manifest === undefined) return [];
  return itemsInForce(r, 'thing_setting').flatMap((i: ItemInForce) => {
    if (!isAccessKey(i.key) || i.trust !== 'in_force') return [];
    const said = accessValue(i.value);
    if (said === null || said === ASK_FIRST || said.manifest === manifest.current().digest) return [];
    // A list that this build does not know is that of a newer one: there is nothing to add to it here.
    const isOlder =
      manifest.byDigest(said.manifest) !== undefined && manifest.added(said.manifest).length > 0;
    return isOlder ? [{ key: i.key, from: said.manifest }] : [];
  });
}

/** Accepted risks 23, 25 and 26 in words (04-security.md, section 6). */
const RISKS = [
  'Accepted risk 23: text from outside can fool a bot into changing your own things, or into a message to people you set to "send". The list "Done for you" shows what was done, and Undo cannot call back a message.',
  'Accepted risk 25: programs that a bot writes run on this Mac in a closed workspace without you reading them.',
  'Accepted risk 26: a message can steer the answer that its own sender gets. For money and promises code looks for a list of words, so "no amount or commitment was detected" does not mean that there is none.',
];
const PEOPLE: Record<RecipientKind, string> = {
  known: 'People you have written to',
  wrote_first: 'People who wrote to you first',
  new: 'New people',
  group: 'Groups and lists',
  public: 'Anything public',
  site: 'Sites and services',
};

/** The words of the sheet for one item, after the line that says exactly what is signed. Fixed in the build. */
export function accessText(r: Reader, key: string, value: Json): string[] {
  const kind = SEND_KEY.exec(key)?.[1] as RecipientKind | undefined;
  if (kind !== undefined)
    return [`${PEOPLE[kind]}: ${value === 'send' ? 'send without showing you first' : 'show me first'}.`];
  const bot = botOfAccess(key);
  const who = bot === null ? 'every bot' : `the bot ${bot}`;
  const said = accessValue(value);
  const manifest = accessManifest();
  if (said === null) return [`${bot === null ? 'No choice' : 'No choice of its own'} for ${who}.`];
  if (said === ASK_FIRST || manifest === undefined) return [`Ask first, for ${who}.`];
  const before = findItem(r, 'thing_setting', key);
  const had = before === null ? null : (countingAccess(key, before.value, before.trust) as AccessValue);
  const from = had === null || had === ASK_FIRST ? undefined : manifest.byDigest(had.manifest);
  if (had !== null && had !== ASK_FIRST && from !== undefined) {
    const rows = manifest.added(had.manifest);
    return [`Full access for ${who}, with what is new in this version:`, ...list(manifest.sheet(rows).on)];
  }
  const { on, off } = manifest.sheet();
  return [
    `Full access for ${who}. It works without asking about your own things, also when you are away.`,
    ...['What this turns on:', ...list(on), 'What stays off, or still asks:', ...list(off)],
    ...RISKS,
    'You can take this back at any time with one tap.',
  ];
}
const list = (lines: readonly string[]): string[] => lines.map((l) => `• ${l}`);

export class StoredAccess implements Access {
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }
  on(bot: string): boolean {
    return this.#store().readTx((r) => signedAccess(r, bot)) !== null;
  }
  choice(kind: RecipientKind): 'show' | 'send' {
    return this.#store().readTx((r) => sendChoice(r, kind));
  }
  joined(account: string): boolean {
    return this.#store().readTx((r) => isImported(r, account));
  }
}
