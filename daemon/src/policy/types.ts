import type {
  ApprovalDecision,
  AutomationRef,
  DraftFact,
  EarlierCopy,
  Effect,
  ErrorCode,
  GrantBody,
  GrantSwitch,
  JsonObject,
  Labels,
  MandateOffer,
  Mode,
  OwnerBody,
  OwnerSigned,
  PairingOffer,
  SignedAuthority,
  Subject,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { AuditSink, CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { EffectFacts, StoreAccess } from './facts.ts';

export type { EffectFacts, SignedAuthority, StoreAccess };

/** One of the values of `accounts.kind`. */
export type AccountKind = string;
/** What `Tool.facts` states in code. The first three are hard blocks and the last a tightener; the rest are a floor (L06). */
export type Risk =
  | 'purchase'
  /** On a page: a signature or a consent that binds, and a new account or password. Both are the owner's alone. */
  | 'sign'
  | 'password_change'
  | 'credential_release'
  | 'automation_change'
  | 'new_bot'
  | 'enable_script'
  | 'install_extension'
  /** Something from outside whose bytes this bot has not had before. Whether the owner ordered it, no tool says (R-700). */
  | 'install'
  | 'bulk_trash'
  | 'permanent_delete'
  | 'lint_failed_twice'
  | 'desktop_commit'
  /** What opens a way into the home or lets something heat there (R-476). */
  | 'house_guarded'
  | 'unclassified_control';
export type Setting = 'allow' | 'always_ask' | 'block';

/** The kinds of people and places that an effect reaches, each with a choice of the owner's own (R-163). */
export const RECIPIENT_KINDS = ['known', 'wrote_first', 'new', 'group', 'public', 'site'] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];
/** Who gets it, set by code of the connector. */
export interface Audience {
  recipients: { account: string; handle: string }[];
  /** A group, a list, or a place that others can read. */
  group: boolean;
  public: boolean;
  site?: string;
  /** Of the message answered, from its envelope. */
  author?: { handle: string; verified: boolean };
}

export interface AddressFacts {
  url: string;
  unchanged: boolean;
  /** This very host stood in what the owner, a search or a page gave, so no part of it is made up. */
  siteGiven: boolean;
  /** The characters of sub-domain, path, query and fragment that differ from the nearest given address. */
  composedLength: number;
  /** What the tool found of who named the site. The policy looks for itself and never relies on it. */
  ownerNamed: boolean;
  /**
   * Where the address, or the nearest given one, was learned: the origin of the page, a stable id of the mail, message or
   * file that held it, `search` for a result of our own search, or `owner`. Never what a page or the model says of it.
   * Missing, it is one source with all others that nobody stated.
   */
  learnedFrom?: string;
  masked: boolean;
}
/** The facts without which an operation cannot be judged (rule 32). A missing one counts as the strictest. */
export type NeededFact = 'address' | 'typed' | 'sink';
export type Sink =
  | { kind: 'send' | 'own_account_read' | 'listed_reader' | 'other'; names: string }
  | { kind: 'listed_search'; names: string; query: string };

export interface TypedText {
  origin: string;
  text: string;
  /** Code fixed this very text for this site before a page was read, so it is the owner's order (R-378, point 3). */
  planned?: true;
  /**
   * The owner has signed that a bot words texts for this very site (R-547). How much it writes counts against no limit then.
   * The words are its own all the same, so something private in them asks as ever.
   */
  worded?: true;
  /** It stood in a public result that this task has read, as the tool found in what is stored of it. */
  fromResults?: true;
}

/**
 * What a model has read out of the owner's words in an open app about one act (R-703, R-708). It allows nothing by itself:
 * code holds it against the words and the act each time that it judges (`owner-order.ts`).
 */
export interface OwnOrder {
  /** The id of the message that orders it. */
  message: string;
  /** The owner's words for each who gets it. */
  receivers: string[];
  /** Of a payment: the owner's words with the sum, and whether it is the most that it may be. */
  sum?: string;
  isMost?: boolean;
  /** Of an install: the owner's words for each package. A version or manager that they did not name is empty. */
  packages?: { name: string; version: string; manager: string }[];
  /** Of what goes to a place and to nobody by name: the names of the places that the owner's words can mean. */
  places?: string[];
  /** Their newest words only agree to what the bot had said right before, so the people whom that names count. */
  isAgreed?: true;
  /** The order itself is for several such acts: "write to each of them". */
  isSet?: true;
  /** Earlier X posts the reader counted when it judged this further post. Set only by code. */
  afterPosts?: string[];
  /** Of an act on a server of tools: the names of its arguments that only hold words for people to read there. */
  notes?: string[];
  /** Of a draft with open figures: those that the owner pointed to or plainly accepted. */
  figures?: string[];
  /** Set by the code alone: who it goes to, so that one order sends once. */
  sentTo?: string[];
  /** The installed signature for this message and work is checked again at dispatch and by Host. */
  signedText?: true;
  /** The ordered act actually took something private to its site. */
  tookPrivate?: true;
}

/** The use of a login, a card or a code that is kept, stated by the code that holds the item and never by a model (R-708). */
export interface KeptUse {
  /** The site it is saved for, and the site at which it would be used, both as `https://name`. */
  savedFor: string;
  at: string;
  /** No other kept item fits there, or the owner has chosen this one for that site before. */
  isOnly: boolean;
  /** It is filled in there and nobody is shown or handed the secret. */
  isFilled: boolean;
}

/** Where something goes that has no person, and the other places of its kind, by the names that the owner uses. */
export interface Place {
  name: string;
  others: string[];
}

/** How a site came up: from the owner's words or accounts, by an earlier act there with their yes, or by what was read. */
export type Reached = 'named by the owner' | 'used before' | 'new';

/** What is paid, stated by the code that reads the page or the bill and never by a model (R-708). */
export interface Payment {
  /** For checkout, every item ordered at the saved site. For other payments, either the payee or what is paid for. */
  names: string[];
  /** At checkout, the count beside each item, in the same order. */
  quantities?: number[];
  /** Everything together, in the smallest unit of the currency. */
  minor: number;
  /** ISO 4217. */
  currency: string;
  /** With what it is paid, as the owner knows it: the name of the card and its last digits. */
  by?: string;
}

/** One act that a routine is to do each time without a question, as the owner ordered it with the routine. */
export interface StandingAct {
  tool: string;
  operation: string;
  account: string | null;
  /** Every address, name of a channel or number that gets something by it. Empty: nobody does. */
  people: string[];
  /** Of an act that goes to a site, pays, installs, signs in or tells something private. Without it the routine asks. */
  only?: StandingOnly;
}
/** Exactly what the owner has ordered of it. What is anything else, or more, asks. */
export interface StandingOnly {
  /** One Messages destination. Counts are scheduled occurrences or local days, across the whole plan. */
  text?: { exact?: string; compose?: boolean; chat?: string; times?: number; days?: number };
  /** The path of the file that starts by itself. */
  startsFile?: string;
  /** The name of the site, without `www.`: where it goes, types or signs in. */
  site?: string;
  /** The same names, in this currency, and never more than this. */
  pays?: Payment;
  /** An empty version is any. */
  installs?: Installed[];
  /** What it is about, for the reader of the order. Each time only the bot is compared. */
  tells?: { bot?: string; what: string };
}

/** Kept in `actions.facts` and judged again at dispatch. */
export interface StoredFacts extends EffectFacts {
  subject: Subject | null;
  risks: Risk[];
  address?: AddressFacts;
  /** Of `web_fetch` alone: a call with several addresses, each of which it has judged as an action of its own. */
  eachAddress?: true;
  sink?: Sink;
  /** Of a search: only an exact `false` says that it names no street from around the owner (R-589, point 7). */
  tellsPlace?: boolean;
  /** Text for a field of a page. The target names the same `origin`, so that it is signed. */
  typed?: TypedText;
  recipients?: { account: string; handle: string }[];
  /** The handles that wrote in the thread a send answers. */
  repliedTo?: string[];
  /** A chat in Messages can still be a group after all but one person left it. */
  textGroup?: boolean;
  /** Who is there already, in the conversation that a send answers or in the event that is changed. */
  threadPeople?: string[];
  destination?: string | null;
  /** The entries of `privateSources` that belong to the destination. */
  ownRecords?: string[];
  /** The bundle ids touched: the target, the window under the pointer and the key window. */
  apps?: string[];
  /** The guest identified the act and destination, or the program for ordinary picture clicks. */
  desktopRead?: true;
  /** Only an exact `false` says that nothing in the app shares or sends (R-271). */
  canShare?: boolean;
  /** Set by the policy engine from the registered rule: who it was judged for. At dispatch it is taken again. */
  audience?: Audience;
  /** Earlier actions still name the message on their receipt. This is never authority for a new act. */
  order?: { message: string };
  /** Set by the policy engine alone, where the owner may have ordered it in an open app (R-703). */
  own?: OwnOrder;
  kept?: KeptUse;
  pays?: Payment;
  /** The packages that it is told to install, where code knows all of them. What those bring along belongs to them. */
  installs?: Installed[];
  /** Of an act at a site that code has found: the owner's own name for it, and the others that fit their words as well. */
  sites?: Place;
  /** Of an act that tells something private: the bot, or none where a person gets the message, and only the sentences that tell it. */
  tells?: { bot?: string; what: string };
  /** Of a draft: the amounts, days and numbers in it that nothing of the owner's backs. */
  figures?: string[];
  /** Of an act that makes or changes a routine: what the routine is to do each time (`standing-order.ts`). */
  standing?: StandingAct[];
  /** When what it is about is over: a yes that comes after that is asked for once more. */
  endsAt?: number;
  /** Of an act that is asked about once more: what is different from what the owner had said yes to. Set by the executor. */
  changed?: string[];
  /** Of a drafted message: its check passed the first time, and all else of SEC-177 holds. Missing: it goes out shown. */
  draftHolds?: boolean;
  /** The sign-in under which this send was prepared, including the revision of a suite's root account. */
  sendSignIn?: string;
  /**
   * Of a drafted message: the voice in which it is written, where its text says nothing that a sample of that voice says.
   * How the owner writes is then nothing private to whoever gets it.
   */
  ownVoice?: string;
  /**
   * Of a drafted message: the digest of its text without the block below it, by which another copy of it is found where that
   * block was another one. It only ever names more copies.
   */
  bare?: string;
  /** Of a drafted message: since when it says what it says. An earlier one of the same order in other words is found by it. */
  writtenAt?: number;
  /** Digests of the posts that would leave the browser with this press, in editor order. */
  xPosts?: string[];
  /** Of a drafted message: what code stated of it to whoever says yes. When it goes, the same must still be so. */
  shown?: DraftFact[];
  /** How many things it moves to the Trash, or out of their place in a folder of the owner, all that lies in them counted. */
  trashes?: number;
  /**
   * Whether something that the owner has is gone after it, by what it does and not by what it is called. Missing: nobody
   * can say, and then a rule against deleting asks (R-606, point 9).
   */
  deletes?: boolean;
  /** Of a file tool: every path in its target, as the guard of the file tools has judged it. */
  paths?: JudgedPath[];
  /** Of something guarded: its target in the words of the call, which is all that the order reader is ever told of it. */
  asCalled?: JsonObject;
  /** What it does, for the second judgement at dispatch. An action that keeps none counts as an external effect. */
  effect?: Effect | 'unknown';
}

/** A path as it stands on the disk, and whether the guard of the file tools opens it for one signed act alone. */
export interface JudgedPath {
  path: string;
  isGuarded: boolean;
}

export interface ProposedAction extends StoredFacts {
  /** Static screen content for the order reader alone. It is not stored with the action. */
  windowText?: string;
  /**
   * Of something guarded: what the order reader is given in place of target and payload, which show what stands there and
   * where a link leads. It is out of the call alone. The target of it is kept as `asCalled`, the rest is not stored.
   */
  forReader?: { target: JsonObject; text: string; startsByItself: boolean };
  runId: string;
  stepId: string;
  actionId?: string;
  /** Every send has one. */
  intentId?: string;
  tool: string;
  operation: string;
  effect: Effect | 'unknown';
  target: JsonObject;
  account: string | null;
  machine: string;
  payload: Uint8Array;
  labels?: Labels;
  /** Each such act is another one, as calls are: what was read for one says nothing of the next (`owner-order.ts`). */
  isReadAlone?: true;
  /** Set by the policy engine, never by a caller. */
  run?: { bot: string; space: string; source: string; attended: boolean; mode: Mode };
}

/** A package as its registry calls it, or the full HTTPS address of a git repository. */
export interface Installed {
  /** `npm`, `pip`, `git`. */
  manager: string;
  name: string;
  /** The one that would come. */
  version: string;
}

export interface Decision {
  answer: 'allow' | 'ask' | 'block';
  /** Only a signed approval of this exact action will do. */
  floor: boolean;
  rules: { step: 1 | 2 | 3 | 4 | 5 | 6 | 7; ruleId: string }[];
  covers: GrantSwitch[];
  /** The actions and hand-offs that the duplicate check found. */
  earlier: string[];
  grantId?: string;
  /** The term whose number of the day alone stopped it: "From now on" changes that number. */
  limitedBy?: string;
  choices: ApprovalDecision[];
  /** What was read of the place it writes to. The engine keeps it in the facts of the action, not in the decision. */
  store?: StoreAccess;
  /** Whom it was judged for, kept in the same way. */
  audience?: Audience;
  /** What was read of the owner's order, kept in the same way. */
  own?: OwnOrder;
  /** They ordered it in their open app, and Xinu Host still checks a signature on it: the app in front gives that by itself. */
  isOrdered?: true;
  /** Of a guarded act that asks: their order for it was read, so the bot may hear what stands there before they sign. */
  hasOrder?: true;
  /**
   * Two people whom the owner knows fit what they said, or they said yes where somebody else had asked while their app was
   * closed (`asker`). They are asked which one in the chat, and on no card.
   */
  which?: Which | 'asker';
}

/** The owner's words for somebody, and everybody whom they can mean. `places`: it is about where, and not about whom. */
export interface Which {
  said: string;
  people: { name: string; handles: string[] }[];
  places?: string[];
}
/**
 * Whether the owner has ordered an act in their own proved words (R-708).
 * `ordered`: by this message of theirs. `not`: their words do not order it, or order something else. `nobody could say`: the lock
 * is off, the words are not proved or no model answered in time; a question that needed their order stays on its sheet.
 */
export type OrderAnswer =
  /** `figures`: which open figures of a draft they accepted. An order alone accepts none. */
  | { answer: 'ordered'; message: string; figures?: string[]; textReceivers?: string[][] }
  | { answer: 'not'; which?: Which }
  | { answer: 'nobody could say' };
export interface CameraOrder {
  runId: string;
  stepId: string;
  labels: Labels;
  part: string;
  name: string;
  /** `house`: the name of a house elsewhere. Without it a camera is in the house of the server. */
  cameras: { part: string; name: string; room?: string; house?: string; on: boolean }[];
  question: string;
  keep: boolean;
}

/** The one place that says so, for every part of the daemon. It never throws, and it allows nothing. */
export interface OwnerOrder {
  /**
   * `act`: as for `Policy.evaluate`; a send has its `intentId`. Never inside a transaction, as a model may be asked, once for each
   * message and kind of act.
   */
  of(act: ProposedAction): Promise<OrderAnswer>;
  /** A look needs an order even without the app lock. A routine orders only what is in its approved prompt. */
  look(act: CameraOrder): Promise<OrderAnswer>;
  /** Only for a draft the owner will see. Did they refer to an address in the message itself? */
  pointsToAddress(runId: string, stepId: string): Promise<boolean>;
}

export type ApprovalOutcome =
  { actionId: string; cardId: string; expiresAt: number } | { held: 'flood'; noticeCard: string };

/** What the owner may answer for one action, for the card that shows it. `grant` waits for the signature of the device. */
export interface ApprovalOffer {
  choices: ApprovalDecision[];
  covers: GrantSwitch[];
  /** What `ApprovalBody.despite` must name. */
  earlier: EarlierCopy[];
  /** For "This task". With `deviceId` and `nonce` empty and `issuedAt` 0: the device sets these three when it signs. */
  grant?: GrantBody;
  /**
   * For "From now on": the sheet that this work stands under with this act as one term more, or, with `why` `number`, with
   * a higher number for the day. Without the choice, the sheet that is full.
   */
  selection?: MandateOffer;
}

/** What a judgement at dispatch leaves for the transaction that ends the action, since its own is taken back. */
export interface Trace {
  /** Those of then and those of now, for the action that takes the place of this one. */
  labels: Labels;
  /**
   * Writes down which rules fired, and that a limit was reached. `actionId`: the action that takes its place, or the
   * same one when nothing does; then call it before the action ends, so that whoever hears of the end finds the rule.
   */
  note: (t: Tx, actionId: string) => void;
}

/** Thrown by `verifyAndConsume` when the answer of now is stricter than the stored one (R-103). */
export class StricterAnswer extends Error {
  readonly decision: Decision;
  readonly trace: Trace | null;

  constructor(decision: Decision, trace: Trace | null = null) {
    super('the policy now gives a stricter answer');
    this.name = 'StricterAnswer';
    this.decision = decision;
    this.trace = trace;
  }
}

/** Thrown by `verifyAndConsume` for an earlier copy that may have gone, and for a block under a signed approval. */
export class RefusedNow extends XinuError {
  readonly decision: Decision;
  readonly trace: Trace;

  constructor(code: 'duplicate_unresolved' | 'stale_policy', why: string, decision: Decision, trace: Trace) {
    super(code, why, decision.earlier.length === 0 ? {} : { earlier: decision.earlier });
    this.decision = decision;
    this.trace = trace;
  }
}

/**
 * What `NewAction.facts` takes of a proposed action: everything that the second judgement reads. `store` is left out: it
 * comes with the decision, from the reader, and never from the tool.
 */
export function storedFacts(p: ProposedAction): StoredFacts {
  const asCalled = p.forReader?.target ?? p.asCalled;
  return {
    ...{ subject: p.subject, risks: p.risks, effect: p.effect },
    ...(p.address === undefined ? {} : { address: p.address }),
    ...(p.eachAddress === undefined ? {} : { eachAddress: p.eachAddress }),
    ...(p.sink === undefined ? {} : { sink: p.sink }),
    ...(p.tellsPlace === undefined ? {} : { tellsPlace: p.tellsPlace }),
    ...(p.typed === undefined ? {} : { typed: p.typed }),
    ...(p.recipients === undefined ? {} : { recipients: p.recipients }),
    ...(p.textGroup === undefined ? {} : { textGroup: p.textGroup }),
    ...(p.repliedTo === undefined ? {} : { repliedTo: p.repliedTo }),
    ...(p.threadPeople === undefined ? {} : { threadPeople: p.threadPeople }),
    ...(p.destination === undefined ? {} : { destination: p.destination }),
    ...(p.ownRecords === undefined ? {} : { ownRecords: p.ownRecords }),
    ...(p.apps === undefined ? {} : { apps: p.apps }),
    ...(p.desktopRead === true ? { desktopRead: true as const } : {}),
    ...(p.canShare === undefined ? {} : { canShare: p.canShare }),
    ...(p.reach === undefined ? {} : { reach: p.reach }),
    ...(p.keepsEarlier === undefined ? {} : { keepsEarlier: p.keepsEarlier }),
    ...(p.asksEachTime === undefined ? {} : { asksEachTime: p.asksEachTime }),
    ...(p.plain === undefined ? {} : { plain: p.plain }),
    ...(p.starts === undefined ? {} : { starts: p.starts }),
    ...(p.trashes === undefined ? {} : { trashes: p.trashes }),
    ...(p.deletes === undefined ? {} : { deletes: p.deletes }),
    ...(p.sendSignIn === undefined ? {} : { sendSignIn: p.sendSignIn }),
    ...(p.draftHolds === undefined ? {} : { draftHolds: p.draftHolds }),
    ...(p.ownVoice === undefined ? {} : { ownVoice: p.ownVoice }),
    ...(p.bare === undefined ? {} : { bare: p.bare }),
    ...(p.xPosts === undefined ? {} : { xPosts: p.xPosts }),
    ...(p.writtenAt === undefined ? {} : { writtenAt: p.writtenAt }),
    ...(p.shown === undefined ? {} : { shown: p.shown }),
    ...(p.standing === undefined ? {} : { standing: p.standing }),
    ...(p.kept === undefined ? {} : { kept: p.kept }),
    ...(p.pays === undefined ? {} : { pays: p.pays }),
    ...(p.installs === undefined ? {} : { installs: p.installs }),
    ...(p.sites === undefined ? {} : { sites: p.sites }),
    ...(p.tells === undefined ? {} : { tells: p.tells }),
    ...(p.figures === undefined ? {} : { figures: p.figures }),
    ...(p.endsAt === undefined ? {} : { endsAt: p.endsAt }),
    ...(p.changed === undefined ? {} : { changed: p.changed }),
    ...(p.paths === undefined ? {} : { paths: p.paths }),
    ...(asCalled === undefined ? {} : { asCalled }),
  };
}

/** What the engine needs of the policy engine (L06). */
export interface DispatchGate {
  /**
   * Synchronous, inside the dispatch transaction. Throws unless this action may go now, and uses its authority up. `fresh`:
   * who has access to the place it writes to, read just before; missing, nobody knows.
   */
  verifyAndConsume(t: Tx, actionId: string, fresh?: StoreAccess): void;
  requestApproval(p: ProposedAction): Promise<ApprovalOutcome>;
}

/**
 * Answers allow, ask or block for every action of every bot. No model decides anything here. One may say which words of the
 * owner order an act that would ask, and code checks each of them.
 */
export interface PolicyEngine extends DispatchGate {
  /** Never rejects: whatever goes wrong is a block. */
  evaluate(p: ProposedAction): Promise<Decision>;
}

export interface Policy extends PolicyEngine {
  /** What the caller hands the model for a block. */
  refusalCode(d: Decision): ErrorCode;
  /** The words for the model beside that code, where the code alone does not say which way is left; else null. */
  refusalText(d: Decision, tool?: string): string | null;
  /**
   * For a surface other than the `approval` card, as the draft card: call it in the transaction that shows the action,
   * after it was proposed. A decision is checked against the last offer.
   */
  offer(t: Tx, actionId: string): ApprovalOffer;
  /** What a helper-gated effect passes on; null for an action that the policy itself allowed. */
  authority(actionId: string): SignedAuthority | null;
  /**
   * The rule that asked most often since then, and in plain words what it asked about most, of which bot, for
   * `GET /usage` (R-123). What was asked in a thread that is private to another device is not counted (R-127).
   */
  askedMost(
    since: number,
    deviceId: string,
  ): { ruleId: string; count: number; bot: string; words: string } | null;
}

export interface AuditLog extends AuditSink {
  head(): { n: number; hash: string };
  verify(fromN?: number): { ok: true } | { ok: false; brokenAt: number };
  purge(t: Tx, rows: number[], tombstoneId: string): void;
}

export interface ContactsSent {
  isFirstContact(account: string, handle: string, repliedTo: string[]): boolean;
  /**
   * L13b only: a send that was confirmed or reported. `owner`: the owner approved it. What a bot sent unshown proves
   * nothing, so it is what nothing said means.
   */
  record(t: Tx, account: string, handle: string, at: number, by?: 'owner' | 'bot'): void;
  /** L12. The handle is a first contact again. */
  purge(t: Tx, account: string, handle: string): void;
}

/** Whom the owner has written to, proved for each binding of an account and each handle (R-163). */
export interface Correspondents {
  known(account: string, binding: number, handle: string): boolean;
  /** The Sent folder of the owner, newest first: headers only. `byBot`: a copy of what a bot sent unshown. */
  importSent(t: Tx, account: string, rows: { handle: string; at: number; byBot: boolean }[]): void;
  /** The owner's word. */
  confirm(t: Tx, account: string, handle: string): void;
  /** The owner takes that word back. What they have written there stays a proof. */
  unconfirm(t: Tx, account: string, handle: string): void;
}

/** What the owner's choice comes to for one bot, at this moment. */
export interface Access {
  on(bot: string): boolean;
  choice(kind: RecipientKind): 'show' | 'send';
  /** Whether the first import of the Sent folder has ended for this account. Until then nobody is known. */
  joined(account: string): boolean;
}

export interface Grants {
  revoke(t: Tx, grantId: string, reason: string): void;
  suspend(t: Tx, grantId: string, reason: string): void;
  /** In the transaction that raises `accounts.binding`. */
  suspendAccount(t: Tx, account: string): void;
  /** In a restore: a standing grant waits for a new signature, one for a task ends with its run. */
  suspendAll(t: Tx): void;
  /** In the transaction that removes a bot: its grants end, and so does every change that waits for it. */
  endBot(t: Tx, bot: string): void;
  /** In the transaction in which the tool of a server becomes another one: what was allowed of it, and what waits. */
  endTool(t: Tx, tool: string, reason: string): void;
}

export type OwnerKind = OwnerBody['kind'];
export type OwnerBodyOf<K extends OwnerKind> = Extract<OwnerBody, { kind: K }>;
/** Binds a body that the owner signed to the request it came with. */
export interface OwnerAuthority {
  /** On a route: the gateway has checked the signature, this checks the kind and that the fields are the request's. */
  require<K extends OwnerKind>(c: CallContext, kind: K, binds: Partial<OwnerBodyOf<K>>): OwnerBodyOf<K>;
  /** For a body that came on no route. */
  verify<K extends OwnerKind>(t: Tx, s: OwnerSigned, kind: K): OwnerBodyOf<K>;
}

export interface KeyProof {
  keyId: string;
  deviceId: string;
  owner: OwnerSigned;
  offer: PairingOffer;
}
export type TrustChange =
  | ({ kind: 'device_enrol' } & KeyProof)
  | { kind: 'key_retired'; keyId: string; activates?: string }
  | { kind: 'device_revoked'; deviceId: string; keyIds: string[] }
  /** `at`: when it was settled. A device that gets new keys is asked about anew, and vouched for anew. */
  | { kind: 'device_vouched'; deviceId: string; at: number }
  | { kind: 'grant_revoked'; grantId: string };
/** L19a: rule 34 names the automations that a change of a bot's tools or mode touches. */
export interface AutomationDigests {
  affected(bot: string, next: { tools: string[]; mode: string }): AutomationRef[];
  approve(t: Tx, refs: AutomationRef[]): void;
}

/** What the helper and every node must hear of keys, devices and grants (R-111). */
export interface TrustFeed {
  /** L08, once the helper has stored it. It is passed on when the row of the key is active. */
  enrolled(p: KeyProof): void;
  /** Sends the whole list and resolves when the last item is answered. */
  attach(id: string, send: (c: TrustChange) => Promise<void>): Promise<void>;
  /** After a commit that may have changed the list and that no event tells of. */
  changed(): void;
}

/** The only writer of `threads.labels` and `threads.taint_sources`. Implemented by the agent loop (L05). */
export interface LabelStore {
  /**
   * `by`: what brought it to the run as an input, where no step of a tool stands for it. It is named among the sources also
   * when the thread had these marks before, so that it can be told what this run has read.
   */
  add(t: Tx, threadId: string, l: Labels, stepId: string, by?: string): void;
  read(threadId: string): { labels: Labels; sources: { stepId: string; tool: string; label: string }[] };
  startSession(t: Tx, threadId: string, carried: Labels): void;
}
