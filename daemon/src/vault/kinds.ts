/** As the contract of the vault names them. */
type VaultKind =
  | 'login'
  | 'card'
  | 'identity'
  | 'bank'
  | 'wifi'
  | 'code'
  | 'licence'
  | 'key'
  | 'recovery'
  | 'note'
  | 'address'
  | 'membership';

export type Kind = VaultKind;

/** How a value was found: by a form that proves itself, by the word that names it, as a pair, by the net, by the owner. */
export type FoundBy = 'form' | 'word' | 'pair' | 'reader' | 'net' | 'owner';

/** One field of an item, by its place in a text. */
export interface Found {
  start: number;
  end: number;
  kind: Kind;
  field: string;
  by: FoundBy;
}

interface KindRow {
  /** What a thing is called that has no name of its own. */
  title: string;
  /** The fields that hold a secret, the one that makes the item what it is first. */
  secret: readonly string[];
  plain: readonly string[];
  /** The field whose last four characters may be shown (R-310). */
  ending?: string;
}

/** Every kind of item in one place (R-310, R-377): its fields, and how its hint is made. */
export const KINDS: Readonly<Record<Kind, KindRow>> = {
  login: { title: 'Login', secret: ['password', 'seed', 'recovery'], plain: ['user'] },
  card: { title: 'Card', secret: ['number', 'code', 'pin'], plain: ['expiry'], ending: 'number' },
  identity: { title: 'Identity number', secret: ['number'], plain: [], ending: 'number' },
  bank: { title: 'Bank account', secret: ['number', 'pin'], plain: ['routing'], ending: 'number' },
  wifi: { title: 'Wi-Fi', secret: ['password'], plain: ['network'] },
  code: { title: 'Code', secret: ['code'], plain: [] },
  licence: { title: 'Licence key', secret: ['key'], plain: [] },
  key: { title: 'Key', secret: ['key'], plain: [] },
  recovery: { title: 'Recovery codes', secret: ['codes'], plain: [] },
  note: { title: 'Note', secret: ['text'], plain: [] },
  address: { title: 'Address', secret: [], plain: ['text'] },
  membership: { title: 'Member number', secret: ['number'], plain: [], ending: 'number' },
};

export const isSecretField = (kind: Kind, field: string): boolean => KINDS[kind].secret.includes(field);
