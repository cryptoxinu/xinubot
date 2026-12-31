import type { VaultKind } from '@xinu/proto';

export type Kind = VaultKind;

/** How a value was found: by a form that proves itself, by the word that names it, as a pair, by the net, by the owner, by the model that answers. */
export type FoundBy = 'form' | 'word' | 'pair' | 'reader' | 'net' | 'owner' | 'model';

/** One field of an item, by its place in a text. */
export interface Found {
  start: number;
  end: number;
  kind: Kind;
  field: string;
  by: FoundBy;
  /** Only a piece of a value: its ending, or a sign that was missing. */
  isPart?: true;
  /**
   * Nobody can be sure that all of it is the value: several words without quotes, or a sign at its edge that may be of
   * the sentence. The shorter reading, which is tried before the longer one, goes from `skip` to `first`.
   */
  doubt?: { first?: number; skip?: number };
}

interface KindRow {
  /** What a thing is called that has no name of its own. */
  title: string;
  /** The same in a line of words, where no item stands behind it. */
  short: string;
  /** The fields that hold a secret, the one that makes the item what it is first. */
  secret: readonly string[];
  plain: readonly string[];
  /** The field whose last four characters may be shown (R-310). */
  ending?: string;
}

/** Every kind of item in one place (R-310, R-377): its fields, and how its hint is made. */
export const KINDS: Readonly<Record<Kind, KindRow>> = {
  login: { title: 'Login', short: 'a password', secret: ['password', 'seed', 'recovery'], plain: ['user'] },
  card: {
    title: 'Card',
    short: 'a card',
    secret: ['number', 'code', 'pin'],
    plain: ['expiry'],
    ending: 'number',
  },
  identity: {
    title: 'Identity number',
    short: 'an identity number',
    secret: ['number'],
    plain: ['expiry'],
    ending: 'number',
  },
  bank: {
    title: 'Bank account',
    short: 'a bank account',
    secret: ['number', 'pin'],
    plain: ['routing'],
    ending: 'number',
  },
  wifi: { title: 'Wi-Fi', short: 'a password', secret: ['password'], plain: ['network'] },
  code: { title: 'Code', short: 'a code', secret: ['code'], plain: [] },
  licence: { title: 'Licence key', short: 'a licence key', secret: ['key'], plain: [] },
  key: { title: 'Key', short: 'a key', secret: ['key'], plain: [] },
  recovery: { title: 'Recovery codes', short: 'recovery codes', secret: ['codes'], plain: [] },
  note: { title: 'Note', short: 'a note', secret: ['text'], plain: [] },
  address: { title: 'Address', short: 'an address', secret: [], plain: ['text'] },
  membership: {
    title: 'Member number',
    short: 'a member number',
    secret: ['number'],
    plain: [],
    ending: 'number',
  },
};

/** The key of a sealed file (`sealed-file.ts`). Any kind of item can have one. */
export const FILE_FIELD = 'file';

export const isSecretField = (kind: Kind, field: string): boolean =>
  field === FILE_FIELD || KINDS[kind].secret.includes(field);
