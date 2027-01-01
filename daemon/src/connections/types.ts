import type { ConnectionChoice, Json, JsonObject, SitePage } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { TokenAddress } from './oauth.ts';

/** Why a connection does not do what it should. The apps have one sentence and one button for each. */
export const SIGN_IN_FAILURES = [
  ...(['expired', 'revoked', 'denied_by_owner', 'more_access_needed', 'client_not_accepted'] as const),
  ...(['issuer_changed', 'server_unreachable', 'key_missing', 'key_rejected', 'not_supported'] as const),
] as const;
export type SignInFailure = (typeof SIGN_IN_FAILURES)[number];
export const CONNECTION_REASONS = [
  ...SIGN_IN_FAILURES,
  ...(['admin_must_approve', 'already_connected', 'setup_incomplete', 'restore_not_proven'] as const),
  // `access_unknown`: the service did not say whether a part is allowed, and no cheap read could tell.
  ...(['drill_overdue', 'host_permission', 'access_unknown'] as const),
  // `interrupted`: Xinu Bot ended in the middle of the first try, so it does not begin another one by itself.
  ...(['interrupted'] as const),
  // Of an address or a program that the owner has entered: there is no such server, its address leads to another host
  // (`leadsTo`), nobody can read what it answers, a folder that it needs is not open to it, or its files have changed.
  ...(['no_server', 'moved', 'bad_answer', 'folder_closed', 'files_changed'] as const),
  // It answers that it lets nobody in, or nobody for now.
  ...(['turned_away'] as const),
  // Of a service of our own list that is not as the list says, before anything was made of it (rule 38).
  ...(['not_available'] as const),
] as const;
export type ConnectionReason = (typeof CONNECTION_REASONS)[number];
/** It can be over by itself, so it is tried again before the owner hears of it. */
export const mayPass = (reason: ConnectionReason | null): boolean =>
  reason === 'server_unreachable' || reason === 'turned_away';

export type SignInLasts = { days: number; counted: 'from_sign_in' | 'from_last_renewal' };
export type Use = 'read' | 'read_write';
export type Choice = 'move' | 'keep' | 'cancel';
export type Redirect = { kind: 'app_scheme' } | { kind: 'loopback'; port: number };

/** A row of `accounts`. It holds no secret. */
export interface Account {
  id: string;
  space: string;
  kind: string;
  label: string;
  state: 'ok' | 'needs_sign_in' | 'removing';
  paused: boolean;
  identityKey: string | null;
  binding: number;
  generation: number;
  rev: number;
  config: JsonObject;
  /** Null for a row that no part of Connections made. */
  connection: ConnectionState | null;
}

/** `accounts.config.connection`. State, pause flag, identity key, binding and generation are columns. */
export interface ConnectionState {
  /** The id of its descriptor or suite. */
  service: string;
  /** The number of the slot in force; 0: never connected. A part has the number of its suite. */
  inForce: number;
  reason?: ConnectionReason;
  /** With the reason `moved`: the host to which the address leads. */
  leadsTo?: string;
  shown?: string;
  guide?: string;
  setupStep?: number;
  /** Since when it is in this state; of a try that nobody finished: when somebody last went on with it. */
  since: number;
  deadlines: { kind: 'sign_in' | 'grant'; at: number }[];
  lastSync?: number;
  lastCheck?: number;
  /** On a part's row: the id of its row of kind `suite`. */
  suite?: string;
  /** On a `removing` row: rule 24 without the service, R-141. */
  localOnly?: true;
  /** Set by a rollback without a note: no slot is cleaned, R-141. */
  slotsUnknown?: true;
  /** On a `removing` row: the identity that it held, so that access which another row uses by now is left alone. */
  held?: string;
  /** The owner gave it its name; it does not follow the name at the service. */
  named?: true;
  /** What the owner allowed. */
  use?: Use;
  /** The one card for the present trouble, so that one which the owner has put away does not come back. */
  told?: { card: string | null; at: number; of: ConnectionReason | 'ahead' };
  /** When a sign-in failed whose access could not be ended at the service without ending this connection too. */
  left?: number;
  /** Entries of a key service that are no secret, such as an address and a server. */
  entries?: Record<string, string>;
  /**
   * Somebody has signed in, and the owner has not signed for this service yet: until then the access is in the memory of
   * this process and nowhere else (L36 rule 34). `at`: when it was shown to work. `ended`: it was given back since.
   */
  staged?: { at: number; ended?: true };
  /** So many accesses that waited so and were given up: the service has not ended them yet. */
  ending?: number;
}

/** What is being tried, or what is in force. A descriptor never picks a bundle itself. */
export interface Credentials {
  token(): Promise<string>;
  entry(name: string): string | undefined;
  /** What the service said of the person at the sign-in, read from the id token that came with the access. */
  claims(): JsonObject | null;
  /** Ends with a pause or a removal. Every request goes with it: then nothing runs on once the owner reads "Paused". */
  signal?: AbortSignal;
}

/** What a `revoke` gets. */
export interface LastCredentials extends Credentials {
  /** What the access is renewed with. Unlike the access token it does not run out by itself. */
  refresh(): string | undefined;
}

/** How a program is known at a provider. `isOurs`: the address is that of our own document, which is looked at first. */
export type ClientKind =
  { kind: 'metadata_document'; url: string; isOurs?: true } | { kind: 'dynamic' } | { kind: 'own_app' };
export interface OAuthRequest {
  use?: Use;
  scopes?: string[];
  issuer?: string;
  resource?: string;
  /** The server says that it sends `iss` (rule 7). */
  issAdvertised?: boolean;
  /** Another way in which this provider may write itself in the id token. */
  issuerInToken?: string;
  /** Else the registration comes from the guide. */
  client?: ClientKind;
  /** Of a provider whose addresses are published; without them they are read from the metadata of `issuer`. */
  endpoints?: { authorize: string; token: string; register?: string };
  /** More that this provider wants to read in the address of the consent. */
  extra?: Record<string, string>;
  /** Slack: where the scopes of a person stand in the address, and where the answer holds that person's tokens. */
  scopeParam?: string;
  tokensIn?: string;
  /** The name under which this Mac is entered at the provider for a loopback redirect. */
  loopbackHost?: '127.0.0.1' | 'localhost';
  /** The callback of the app. */
  appCallback?: string;
}

export interface Identity {
  service: string;
  tenant?: string;
  /** What stays the same for one person at this service, whatever they rename. */
  principal: string;
  shown: string;
  /** A numeric id needed to recognise the owner in later reads. Kept only on the account that takes this sign-in. */
  ownerId?: number;
  /** Of an organisation, if the service says so. */
  managed?: boolean;
  organisation?: string;
}
/** Plain text for the owner. It is stored nowhere and no model reads it. */
export interface Proof {
  account: string;
  item: string;
}
export interface Proved extends Proof {
  /**
   * Writes what the proof has read into the row, in the transaction that puts this access in force. Until then it may
   * be that of somebody else, and access that comes to nothing leaves nothing behind.
   */
  keep?: (t: Tx) => void;
}
export interface Entry {
  name: string;
  label: string;
  secret: boolean;
  default?: string;
  optional?: boolean;
}
export type Allowed = 'yes' | 'no' | 'unknown';
export type Group = 'mail' | 'calendar' | 'chat' | 'files' | 'apple' | 'models' | 'other';

/** What a service is asked with a key that was fetched for it. */
export type Questions = Pick<ConnectionDescriptor, 'proof' | 'health'>;
/** One service. A connector registers one of these and has no screen of its own (R-098). */
export interface ConnectionDescriptor {
  id: string;
  name: string;
  /** Of one that a bot has written: its name without the host. It leads here only when nothing else is called like it. */
  bareName?: string;
  aliases?: string[];
  suite?: string;
  group: Group;
  accountKind: string;
  route: 'built_in' | 'mcp' | 'plug_in' | 'browser';
  signIn: 'oauth' | 'key' | 'code' | 'mac_permission' | 'live_view' | 'none';
  redirect?: Redirect['kind'];
  /** The id of its guide. */
  registration?: string;
  /**
   * Pieces of one sentence: "Xinu Bot reads `reads`. It asks you before it `asks`." So `reads` are things ("your mail")
   * and `asks` are what it does ("sends mail").
   */
  can: { reads: string[]; asks: string[] };
  signInLasts?: SignInLasts;
  keyPage?: string;
  entries?: Entry[];
  /** Of a service with a page to sign in at: entries that it needs beside the sign-in. They came with the row. */
  keeps?: string[];
  oauth?(a: Account, use: Use): OAuthRequest;
  /** `use`: what was asked for. With `read_write` the answer is `yes` only when the part may write too. */
  granted?(a: Account, c: Credentials, scopes: string[] | null, use: Use): Promise<Allowed>;
  identity?(a: Account, c: Credentials): Promise<Identity | null>;
  /** During sign-in, the identity just read with these credentials. A later check asks for a fresh proof. */
  proof(a: Account, c: Credentials, identity?: Identity | null): Promise<Proved>;
  /** Skip the background check while the service has asked this account to wait. */
  deferQuiet?(account: string): boolean;
  health(a: Account, c: Credentials): Promise<ConnectionReason | null>;
  /**
   * For a service whose questions belong to the moment in which they began, such as one that is reached in one network
   * alone. Whoever fetches a key for `proof` or `health` has these first, by `beginning`.
   */
  begins?(a: Account): Questions;
  /** `signal`: ends with a pause, a removal and a stop of the daemon. */
  catchUp?(a: Account, signal: AbortSignal): Promise<void>;
  /**
   * In the transaction in which this account becomes another person's, or in which nobody can tell whose it is: what the
   * owner has allowed for it alone ends.
   */
  otherPerson?(t: Tx, a: Account): void;
  removing?(t: Tx, a: Account): void;
  /**
   * With neither `missing` nor `found` the step is done. `found`: it is not, and nothing is wrong: this is what is known so
   * far. `at`: the step that has to be done again first.
   */
  ownStep?(a: Account, c: Credentials, step: number): Promise<OwnStep>;
  /** Ends the access at the service. `registration`: of this program, for a service that wants to see it too. */
  revoke?(a: Account, c: LastCredentials, registration?: Record<string, string>): Promise<void>;
  stop?(a: Account, reason: string): Promise<void>;
  forget?(a: Account): Promise<void>;
  /**
   * What it keeps on this Mac is of this row alone, also when another one is the same person by now, and it may be there
   * before the row ever worked. So `forget` is called for each row that goes.
   */
  keepsApart?: true;
  /** Of one where the owner signs in on its own page: opens that, or gives the one that waits (change 1340). */
  page?: { open(a: Account): Promise<PageOpened>; now(a: Account): Promise<PageOpened | null> };
  /** Of a service that is there because the owner has signed it: takes it away again, as long as no account works with it. */
  drop?(t: Tx): void;
  choices?(
    a: Account,
    conversation?: string,
  ): Promise<ConnectionChoice[] | { choices: ConnectionChoice[]; incomplete: boolean }>;
  /** Its choices are conversations, and the owner signs for each what bots may do there. */
  hasConversations?: true;
  removeBy?: string;
  /**
   * A thing at home, which may be without power for days. However long it is silent, no sign-in would help, so it goes on
   * working and is asked again (R-631).
   */
  isOftenOff?: true;
  /** It is found and cannot be connected; `note` says why (rule 36). */
  isClosed?: true;
  /** Whether our own list looked at this service so long ago that the owner should look at each tool (rule 35). */
  isOldNews?(a: Account): boolean;
  /** The line under which the page lists this account, when the module knows more of it than its name. */
  line?(a: Account): string;
  /** The address that the owner has entered, for a row that never worked. */
  address?(a: Account): string | null;
  /** The change that waits for the owner's signature before this account goes on, or before all of it can be used. */
  waits?(r: Reader, a: Account): string | null;
  /** Whether the owner has yet to sign for this service. Nothing of a first sign-in there is stored before that. */
  isUnsigned?(a: Account): boolean;
  /** The key under which the policy keeps what the owner signed of this account, with everything behind it by `:`. */
  settings?(a: Account): string | null;
  /** The key of the list of bots that may use this account, for one that begins with none (R-498). */
  botsKey?(a: Account): string;
  /** Whether this bot of the space may use the account. Without it every bot of the space may. */
  mayUse?(r: Reader, a: Account, bot: string): boolean;
  /**
   * How a row beside this one is made, for somebody else who signed in there and whom the owner adds. For a connector
   * whose config names what was signed of this one row. Without it the second row begins with the config of the first.
   */
  another?(t: Tx): Pick<Begun, 'config' | 'made'>;
  /** It reads, and changes something only once the owner has switched that on for this account (`use`). */
  isWrittenOnlyIfAllowed?: true;
  /** Rows of `accounts.config` beside `connection` that this service begins with. */
  config?(id: string): JsonObject;
  /** Shown on the sheet before anything is asked, for example whether a model provider trains on what it gets. */
  note?: string;
  /** Nobody of ours has signed in there yet. The page says so until the owner has (R-587). */
  isUntried?: true;
  /** Not one service but the way to any: the owner enters its address himself, and no bot offers it (rule 57). */
  byAddress?: true;
  /**
   * A public service that answers everybody (R-590). It has no account and holds nothing of the owner, so there is
   * nothing to lose with it: no guard holds it back, and it does not count as an account of the owner.
   */
  isOpen?: true;
}

export interface Suite {
  id: string;
  name: string;
  aliases?: string[];
  registration?: string;
  redirect: Redirect['kind'];
  signInLasts?: SignInLasts;
  removeBy: string;
  /** Issuer, addresses and the scopes that say who it is. What a part reads, the part adds. */
  oauth(a: Account): OAuthRequest;
  identity(a: Account, c: Credentials): Promise<Identity>;
  revoke?(a: Account, c: LastCredentials): Promise<void>;
  /** Said on the sheet until an account of it works, for what the owner meets at the first sign-in. */
  note?: string;
  /** Said after Work was chosen, until an account of it works there: whom it may need first. */
  workNote?: string;
}

export type SetupStep = { say: string } &
  /** Without an address the owner goes on at the page of the step before. */
  (
    | { kind: 'open'; url?: string; run?: never }
    /** The descriptor's `ownStep` makes the address. */
    | { kind: 'open'; run: 'own'; url?: never }
    | { kind: 'copy'; value: string }
    | { kind: 'enter'; entry: string; secret: boolean; fromFile?: 'google_client_json' }
    /** `url`: where the owner puts right what is missing. */
    | { kind: 'check'; run: 'registration' | 'reachable' | 'own'; url?: string }
    | { kind: 'sign'; key: string; run?: never }
    /** What is signed names the account, so `waits` of the descriptor says what it is, and `ownStep` whether it is. */
    | { kind: 'sign'; run: 'own'; key?: never }
    | { kind: 'admin'; request: string }
  );
export interface OwnStep {
  url?: string;
  missing?: string;
  found?: string;
  at?: number;
}
export interface SetupGuide {
  id: string;
  name: string;
  ownedBy: 'personal_account' | 'organisation';
  /** Whether the owner's other accounts may use what this guide makes (rule 15). */
  serves: 'several_accounts' | 'one_account';
  minutes: number;
  place: string;
  steps: SetupStep[];
  /** Tries the values that were entered at the service. Null: they are good. Else one sentence that says what is wrong. */
  check?(entered: Readonly<Record<string, string>>, at: TokenAddress): Promise<string | null>;
  /**
   * The service turns a sign-in away on a page of its own, which leads nowhere, so nobody here would hear of it. So the
   * values are tried before each sign-in, too.
   */
  triesFirst?: true;
}

/** The page to sign in at waits for the owner, with its card. */
export interface PageOpened {
  card: string;
  site: SitePage;
  until: number;
}
export interface OAuthStart {
  url: string;
  state: string;
  expiresAt: number;
  show: 'open' | 'code';
}
export type SignInAnswer =
  | { status: 'connected'; proof?: Proof }
  | ({ status: 'on_page' } & PageOpened)
  | {
      status: 'pending_identity';
      choiceId: string;
      why: 'space' | 'other_account';
      shown: string;
      /** The space where this account is connected already. Without it, it only looks like one of the other space. */
      takenIn?: string;
      until: number;
      choices: Choice[];
    };
/** A check while a guide is open: the step where it stands now, counted from 1, and what is missing. */
export type GuideAnswer =
  | {
      status: 'step';
      step: { guide: string; n: number; of: number };
      missing?: string;
      found?: string;
      url?: string;
    }
  | { status: 'ready' };

export type ConnectGuard = (space: string, d: { id: string; group: Group }) => ConnectionReason | null;
export interface ConnectionSource {
  /** What it offers. */
  list(): ConnectionDescriptor[];
  /** Of a row that exists. */
  get(a: Account): Promise<ConnectionDescriptor | null> | ConnectionDescriptor | null;
  /**
   * It looks at the service before there is a row, and writes none. `definition`: what the owner describes by hand; null
   * for a service of its own list.
   */
  begin?(definition: Json | null, q: { service: string; space: string; label?: string }): Promise<Begun>;
}
/** A row that is about to be. */
export interface Begun {
  /** The id of the descriptor under which it is listed from now on. */
  service: string;
  label: string;
  config: JsonObject;
  /** In the transaction of the row, once it is there. */
  made(t: Tx, a: Account): void;
  /** The row did not come: whatever was made for it goes. */
  undo(): Promise<void>;
}

/** The bundle `connector.<account id>`. Only the slot that the row names counts. */
export interface Bundle {
  registration?: Record<string, string>;
  /** Typed, and not tried yet. */
  entered?: Record<string, string>;
  slots: Record<string, Slot>;
}
export interface Slot {
  tokens?: Tokens;
  entries?: Record<string, string>;
}
export interface Tokens {
  access: string;
  refresh?: string;
  /** When it was given, and for how long, by the clock of this Mac. */
  at: number;
  lasts?: number;
  /** How long the refresh token itself lasts, when the service says so, as Google does for a program under test. */
  ends?: number;
  scope?: string;
  id?: string;
}

/** One request to a service. It goes through the guarded way out and follows no redirect. */
export interface ServiceAsk {
  url: string;
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  form?: Record<string, string>;
  json?: Json;
  signal?: AbortSignal;
  /** Less than what is read of an answer anyway. */
  maxBytes?: number;
  /** The answer is a picture, so `bytes` of what is said holds it and `body` is null. */
  isPicture?: true;
}
export interface ServiceSaid {
  status: number;
  body: Json;
  bytes?: Uint8Array;
}
export type AskService = (q: ServiceAsk) => Promise<ServiceSaid>;
