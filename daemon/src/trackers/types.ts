import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';

export const FIELD_TYPES = [
  ...(['text', 'number', 'date', 'datetime', 'select', 'money', 'person', 'url'] as const),
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldDef {
  name: string;
  type: FieldType;
  /** Of a `select`. */
  options?: string[];
  /** Other names of its column in a file. */
  also?: string[];
}
export const OPS = [
  ...(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'in', 'empty', 'not_empty'] as const),
] as const;
/** In a view alone: the moment at which somebody looks at it. */
export const NOW = 'now';
export interface Condition {
  field: string;
  op: (typeof OPS)[number];
  value?: Json;
  /** Set by code for a view that holds a time against now: what nobody has given a time is not over yet. */
  orEmpty?: true;
}
export interface SortBy {
  field: string;
  dir: 'asc' | 'desc';
}
export interface ViewDef {
  name: string;
  columns: string[];
  where: Condition[];
  sort: SortBy[];
}

/** A place of a pattern: the field that the value there fills, and what it counts in. */
export interface Slot {
  field: string;
  type: FieldType;
  /** Of a number: what is measured. Of money: the currency when none is said. */
  unit?: string;
}
/**
 * How the owner says that something happened (R-454). `words` in their order: `ran|jogged` is one of several ways, and
 * `{distance}` the place of a slot.
 */
export interface Pattern {
  words: string[];
  slots: Slot[];
}
/** When a tracker is over: on a day, at a goal, or when nothing has come for long. */
export type Ends =
  { on: string } | { goal: { field: string; op: 'gte' | 'lte'; value: Json } } | { silence: true };

/** What the file of a tracker says, and nothing of its rows. */
export interface Schema {
  fields: FieldDef[];
  /** The fields that tell one row from another. */
  key: string[];
  protected: string[];
  views: ViewDef[];
  /** The bots that may change rows. */
  writers: string[];
  /** Written from a device of the owner, and by code where it knows better. No bot and no file fills one. */
  owner_only: string[];
  /** Only its writers and the first bot know of it. */
  private: boolean;
  /** Of the trips alone. */
  booking_domains: string[];
  /** The sentences that become a row with no model. */
  capture?: Pattern[];
  ends?: Ends;
}
/** A file under `recipes/trackers/`. */
export interface Template extends Schema {
  slug: string;
  /** The words that say what it is for. */
  when: string[];
  /** What a bot has to know before it writes a row. */
  about?: string;
  /** The part of the daemon that checks its rows. */
  keptBy?: string;
}
export interface Collection {
  space: string;
  slug: string;
  schema: Schema;
}

/** Where a value was found. */
export interface Evidence {
  kind:
    | 'mail'
    | 'event'
    | 'slack'
    | 'text'
    | 'web'
    | 'send'
    | 'owner'
    | 'errand'
    | 'file'
    | 'picture'
    | 'connection';
  /** Of the owner: the message. Of a file: its digest and the line, `<digest>:<line>`. */
  ref: string;
  /** The mailbox that returned this message id, when known. */
  account?: string;
  senderDomain?: string;
  /** Of a mail with a receipt: when it was sent. */
  sentAt?: number;
  /** Of a company figure that was read in a file: which one, so that all its figures wait on one card. */
  document?: { key: string; name: string; page?: number };
  /** Of a receipt: it says itself that it takes the place of an earlier one. */
  corrects?: true;
  /** Of what stood there. */
  digest: string;
  observedAt: number;
  /** Of a protected field, and of a day that the source does not give. */
  field?: string;
  /** The bot worked this day out. */
  isGuess?: true;
}

/** The values of a row by their fields. A field that is not here is empty. */
export type Values = JsonObject;

export interface TrackerRecord {
  id: string;
  collection: string;
  data: Values;
  rev: number;
  origin: Origin;
  updatedAt: number;
}
/** A row as code reads it. */
export interface RowOf extends TrackerRecord {
  space: string;
  labels: Labels;
  deletedAt: number | null;
}

export type Change = 'added' | 'changed' | 'unchanged' | 'removed';
export interface Written {
  id: string;
  rev: number;
  change: Change;
}
export interface WriteResult {
  /** `unchanged` too when all that was wanted waits for the owner. */
  record: Written;
  /** The proposals that wait for the owner. */
  proposals: string[];
  /** The fields that nothing in the source speaks for. */
  empty: string[];
  /** What stands is newer, so nothing was written. */
  older?: true;
}

/** One write of one row. `writeRecord` is the only way to a row. */
export interface WriteRequest {
  space: string;
  collection: string;
  /** Finds the row. A field of the key that is not here is empty. */
  key: Values;
  values: Values;
  /** In the place of `key`: this row and no other. */
  recordId?: string;
  /** The row as it was seen. Another one by now is `conflict`. */
  rev?: number;
  origin: Origin;
  labels: Labels;
  evidence: Evidence[];
  runId?: string;
  /** The message of the owner whose words these are. */
  said?: string;
  /** With `said`: code has read it in the picture that came with that message. No bot can say so. */
  photo?: true;
  /** The message in which the owner told the bot to do this. */
  order?: string;
  /** The device on which the owner changed it by hand. Only a route has one. */
  deviceId?: string;
  /** What this is a part of, for one Undo of all of it. */
  changeId?: string;
  /** Why a field changes, in the words of its place. The owner reads it with the proposal. */
  because?: Readonly<Record<string, string>>;
}

/** A change of one field that waits for the owner. */
export interface Ask {
  /** Fields that must still hold together when this proposal is taken. */
  together?: Values;
  recordId: string;
  field: string;
  before: Json;
  after: Json;
  origin: Origin;
  labels: Labels;
  evidence: Evidence[];
  because?: string;
}
export const isEmpty = (v: Json | undefined): v is null | undefined => v === null || v === undefined;
/** A value as text: nothing is an empty one. */
export const textOf = (v: Json | undefined): string =>
  typeof v === 'string' ? v : isEmpty(v) ? '' : JSON.stringify(v);
