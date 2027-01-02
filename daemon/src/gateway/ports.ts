import type { Duplex } from 'node:stream';
import type {
  ApprovalBody,
  BotRecord,
  CardKind,
  CardRecord,
  ClientEntry,
  DateRow,
  DeviceKind,
  DeviceRecord,
  HealthComponent,
  HealthResult,
  CallNow,
  HouseFrame,
  HouseNow,
  Json,
  JsonObject,
  LinkChoice,
  LinkPlace,
  LinkView,
  MandateSelection,
  MissedEntry,
  NoticeAction,
  OwnerBody,
  OwnerSigned,
  PairingOffer,
  Proof,
  RecoveryProofAnswer,
  RecoveryProofRequest,
  RouteId,
  SetupRow,
  SignedAuthority,
  SignedPairing,
  VaultWrap,
} from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { LateWords } from './late-words.ts';
import type { NewLogins } from './new-logins.ts';
import type { PauseSwitch } from '../engine/types.ts';
import type { LinkOwn, LinkSeen } from '../link/choice.ts';
import type { Device } from './devices.ts';
import type { Deed } from './under-question.ts';
import type { AuditSink, CallContext, EngineControl } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Visibility } from './private.ts';
import type { CardContent, OpAnswer, SqlDriver, TransientOp, Tx } from '../store/index.ts';
import type { Way } from '../try/way.ts';

/** The daemon's own key, loaded at the start. */
export interface IdentityKey {
  /** The 65-byte point as base64url. */
  publicKey(): string;
  /** ECDSA P-256 with SHA-256: `r` and `s`, 64 bytes. */
  sign(data: Uint8Array): Uint8Array;
  /** 32 secret bytes for one use, that follow from the key. No backup holds the key, so none can work them out. */
  derive(label: string): Uint8Array;
}

/**
 * The one seam for the way to the host (R-343). The gateway serves the connections it is handed here and knows nothing
 * of who carries their bytes. It trusts none of them for it: on each the daemon proves its key and every request needs
 * its own signature, in any installation.
 */
export interface Listener {
  /** What a pairing code gives as the place of this daemon where no link is there, or null when only the link leads here. */
  readonly address: string | null;
  /** The names under which a request may come, for its `Host`. */
  readonly names: readonly string[];
  /** The port on this Mac, for Xinu Host. 0 without one. */
  readonly port: number;
  /** Hands over each connection from now on. Resolves when it takes them, and throws when it cannot. */
  open(take: (c: Duplex, from?: Door) => void, failed: (e: Error) => void): Promise<void>;
  /** Why no device can come in over the link now, in words for the owner, or null. A port stays open beside it. */
  readonly fault?: string | null;
  /** `fn` is called each time `fault` has changed. */
  watch?(fn: () => void): void;
  /**
   * Opens or closes the door for whoever holds nothing but a pairing code. Resolves when that is done. A listener
   * without one has no such door.
   */
  pairing?(open: boolean): Promise<void>;
  /** Takes no more. Those that were handed over stay with the gateway. */
  close(): void;
}

/** What a listener says of a connection that did not come in under its own `names`. */
export interface Door {
  names: readonly string[];
  /** It came with the link key of the open pairing code, or from a new Mac that was dialled. That reaches the routes of pairing and nothing else. */
  pairingOnly: boolean;
}

/** Who may call over the link (R-352). */
export interface LinkAdmission {
  /** The link keys of the enrolled devices, and that of the open pairing code. */
  keys(): string[];
  /** The one of them that belongs to the open code, or null. */
  codeKey(): string | null;
  /** Called after each commit, or step of a pairing, that changed the list. */
  changed(fn: () => void): void;
}
/**
 * L88a: who may call. `own`: the relay of the owner's own, and what it may still pass on. `gone` has the daemon's signed word for each device that was revoked. `off`: why nobody gets in
 * now, whoever is on the list, in words for the owner.
 */
export interface LinkList {
  devices: string[];
  code?: string;
  /** The keys of new Macs whose offers are open: dialled once, for the pairing routes alone, and never let in. */
  offered?: string[];
  gone?: { key: string; word: string; until?: number }[];
  off?: string;
  own?: LinkOwn;
}
/** L88b: how it stands with the relays, and the owner's choice at the menu of Xinu Host. */
export interface LinkSwitch {
  seen(s: LinkSeen): LinkView;
  choose(choice: LinkChoice, rev: number): LinkView;
}
/** L88a: who starts `xinu-link`, and so passes the list on to it. */
export interface LinkHost {
  admit(list: LinkList): Promise<void>;
  /**
   * Dials the new Mac of an offer that the owner signed, before `PairingHost.enrol` takes it: what was stored there and then
   * undone counts as revoked. `link` is missing when nobody answered. Throws when Xinu Host would not take the offer.
   */
  dial(asked: EnrolAsked): Promise<{ link?: LinkPlace }>;
}

/** What Xinu Host is told of a new device: the offer, and the owner's signature over it, which it checks itself. */
export interface EnrolAsked {
  deviceId: string;
  /** Left out for a device that cannot approve. */
  keyId?: string;
  owner: OwnerSigned;
  offer: PairingOffer;
}

/** Built in L08. `confirm` is true once its key is active. */
export interface PairingHost {
  confirm(p: {
    pairingId: string;
    request: SignedPairing;
    deviceId: string;
    daemonPub: string;
    sixDigits: string;
  }): Promise<boolean>;
  /** The attempt is over here, for instance by the no of the new device: its window at the Mac closes. */
  cancel(pairingId: string): Promise<void>;
  enrol(asked: EnrolAsked): Promise<boolean>;
  forget(deviceId: string, keyIds: string[]): Promise<void>;
  /** `activates`: the replacement whose sign-in is complete. */
  retire(keyId: string, activates?: string): Promise<void>;
}

export interface PairingService {
  /**
   * `pairingId` names this one attempt, before and after its claim. `link`: where the new device finds this Mac over
   * the link. Without it the code names the port, where there is one.
   */
  begin(link?: LinkPlace): { pairingId: string; code: string; qr: string; expiresAt: number };
  /** Resolves once a device can come in with the code of this attempt. Otherwise the attempt ends and this says why. */
  reachable(pairingId: string): Promise<void>;
  /** Ends the attempt with this id, begun or claimed or from an offer. Any other id changes nothing. */
  cancel(pairingId: string): void;
  /** A Mac that is known keeps its `deviceId`; each of its offers is an attempt of its own. */
  openOffer(o: PairingOffer): {
    pairingId: string;
    deviceId: string;
    daemonPub: string;
    sixDigits: string;
    expiresAt: number;
  };
  /** 'active' only when the new device's own answer is yes as well; 'declined' on a no or when the time runs out. */
  hostSaidYes(pairingId: string, keyId?: string): Promise<'active' | 'declined'>;
  /**
   * What the owner said in the chat app on this Mac, which reaches no route before it is paired: Xinu Host hands it on.
   * It counts by the signature of the offered key alone. A claim of a code does not come in this way.
   */
  answer(signed: SignedPairing): void;
  /**
   * Of a new device that nobody but the owner could let in (R-252): without a proof it hears the challenge, and with the
   * right one the host is asked. Nothing is asked there before.
   */
  prove(o: RecoveryProofRequest): Promise<RecoveryProofAnswer>;
  /** Null: the owner declined. */
  confirmOffer(pairingId: string, hostTag: string | null): Promise<'active' | 'declined'>;
}

/** L06; runs in the transaction of `Store.runOp`. */
export interface DecisionPort {
  decide(
    t: Tx,
    d: {
      deviceId: string;
      actionId: string;
      decision: ApprovalBody['decision'];
      authority: SignedAuthority;
      grant?: SignedAuthority;
      /** Of `always`: the everyday mandate with the new term (R-162). */
      selection?: MandateSelection;
      /** The key of the item that the action uses, for the offer on its card (R-672). */
      vaultWrap?: VaultWrap;
    },
  ): DecidedAction;
  deny(t: Tx, d: { deviceId: string; actionId: string }): DecidedAction;
}
/** What the gateway reads of the row that a decision returns. */
export interface DecidedAction {
  id: string;
  undoUntil?: number;
}

/** L08: `system.secret_put`. */
export interface SecretCarrier {
  put(name: string, value: string): Promise<void>;
  /**
   * From a device that the owner is still asked about: throws `conflict` where there is one already, and keeps a new one
   * apart until the owner has said that the device is theirs.
   */
  aside(name: string, value: string, deviceId: string): Promise<void>;
}

/** L34. Until then nothing is pending, nothing is recorded and `/sync/ledger` is `unsupported`. */
export interface LedgerPort {
  pending(deviceId: string): boolean;
  /** `notMe`: all the devices that ended by the same "This was not me", so that a line does the whole tap again. */
  deviceRevoked(t: Tx, deviceId: string, keyIds: string[], notMe?: readonly string[]): void;
  revoked(deviceId: string, keyId: string): boolean;
  keyRetired(t: Tx, deviceId: string, keyId: string, why: 'dropped' | 'replaced'): void;
  /** L06, when `mac_approval_on_host` goes out of force. */
  hostApprovalOff(t: Tx, itemId: string): void;
  /** The line of a purge, in its transaction. */
  purged(t: Tx, tombstoneId: string, refs: string[]): { n: number; proof: Proof };
  apply(t: Tx, deviceId: string, entries: ClientEntry[]): { applied: string[]; open: string[] };
  /** The number of the newest line, 0 without one. It loads no line. */
  head(): number;
  /** The lines after one up to another in their order: the first `limit` of them, and no more are loaded. */
  since(after: number, upTo: number, limit: number): MissedEntry[];
  proof(id: string): Proof | null;
  /** Of a client, without a proof that holds: nothing is done, and the owner hears of it. */
  unproven?(t: Tx, deviceId: string, entries: ClientEntry[]): void;
}

/** What the owner has said was never theirs. */
export interface Disowned {
  /** The device, and those that came in through it. All of them have ended. */
  devices: readonly string[];
  /** The runs that took words or an answer from one of them, and every run below these. */
  runs: readonly string[];
  /** The device of the owner that said so. */
  by: string;
  /** What they did while the owner was still asked about them, and no table of its own says whose it was. */
  deeds: readonly Deed[];
}
/**
 * Takes back what these devices began. It answers with what the owner is to know of it, one sentence for each thing; they
 * stand on one card.
 */
export type OnDisowned = (t: Tx, d: Disowned) => readonly string[];
/**
 * It may hear of the same device again, and after a restore before its own module has begun its work. It must not throw:
 * that would keep the device, or stop the start.
 */
export type OnRevoked = (
  t: Tx,
  deviceId: string,
  /** `isDisowned`: the owner says in the same moment that it was never theirs.
   * `onDisowned` follows in this transaction and says what work stopped. */
  o: { approvalOnly: boolean; keyIds: string[]; isDisowned?: boolean },
) => void;
export interface DeviceService {
  /** Revoked ones too, with `state` and `revokedAt`. */
  list(): DeviceRecord[];
  /** Returns once it is committed. For a device that is revoked already only `onRevoked` is told once more. */
  revoke(deviceId: string, by: string): void;
  dropApproval(deviceId: string, keyId: string, by: string, hostInstalled?: true): void;
  /**
   * A line of the ledger that this copy of the database may be too old to know (L34). An unknown id changes nothing. With
   * `notMe` the whole tap is done again, with what it takes back and its card.
   */
  endAgain(
    t: Tx,
    o: {
      deviceId: string;
      at: number;
      notMe?: readonly string[];
      key?: { id: string; why: 'dropped' | 'replaced' };
    },
  ): void;
  /**
   * In `wire`, through `Host.extend`: runs in the transaction that takes the trust away. It may hear of the same device
   * again, as when the owner ends one that a restore brought back, and then does what is left to do.
   */
  onRevoked(fn: OnRevoked): void;
  /**
   * In `wire`, through `Host.extend`: runs in the transaction of "This was not me", after every one of these devices has
   * ended, in the order in which the modules were wired.
   */
  onDisowned(fn: OnDisowned): void;
  /** Writes the cards about devices that ended again, line by line. Gives the ids of those that have changed. */
  retell(t: Tx, line: (was: string) => string): string[];
  /**
   * In `wire`, through `Host.extend`: runs in the transaction in which the owner calls a device theirs that was in
   * question. What it said meanwhile is their word from now on.
   */
  onVouched(fn: (t: Tx, deviceId: string) => void): void;
  /** How many devices of the owner can approve now. */
  approvers(r: Pick<SqlDriver, 'prepare'>): number;
  /**
   * The kinds of the devices that sent what the owner said to this run or to one of its family, as far as the runs have
   * taken it. A run that holds `cli` asks before each effect (SH-5); L06 does that.
   */
  spokeTo(r: Pick<SqlDriver, 'prepare'>, runId: string): DeviceKind[];
}

export interface OwnerSignedCheck {
  /** The one check of an `OwnerSigned` body, also for one that came on no route (L06). */
  check<K extends OwnerBody['kind']>(
    t: Tx,
    s: OwnerSigned,
    kinds: readonly K[],
    callerId?: string,
  ): Extract<OwnerBody, { kind: K }>;
  /** The same without spending the nonce, for an answer that asks for one thing more; `spend` follows once it counts. */
  verify<K extends OwnerBody['kind']>(
    t: Pick<Tx, 'prepare'>,
    s: OwnerSigned,
    kinds: readonly K[],
    callerId?: string,
  ): Extract<OwnerBody, { kind: K }>;
  spend(t: Tx, s: OwnerSigned, body: OwnerBody): void;
}

/** L19a. Null: nothing is certain to come. */
export interface NextDelivery {
  at(): number | null;
}
/** L06. False until then. */
export interface HostApproval {
  allowed(): boolean;
}
export interface Presence {
  active(): { deviceId: string; canApprove: boolean; since: number }[];
  /** Whether a stream of the device is open: what is committed reaches it without a push. */
  connected(deviceId: string): boolean;
}
export type SetupName = SetupRow['name'];
/** What a row says at this moment, read from what is stored. */
export type SetupRead = () => Omit<SetupRow, 'name'>;
/** The screen "Set up" (R-118). In `wire`, through `Host.extend`: a lane fills its own rows, each once. */
export interface SetupRows {
  fill(row: SetupName, read: SetupRead): void;
}
/** L09b. */
export interface NotifyPort {
  /** Asks once for this `gen` whether a bot's computer goes back (L54). A change of its control takes the notice away. */
  askBack(o: { computer: string; gen: number; space: string; bot: string | null }): void;
  /**
   * What goes out under one `deliveryId` goes out once. A repeat, at any later time, gets the devices and the times of
   * the first: `at` is when it was sent, not when it was asked for again.
   */
  cardAgain(cardId: string, deliveryId: string): Promise<{ deviceId: string; at: number }[]>;
}
/**
 * The lane that keeps the bots: those of a snapshot, read in its transaction. A snapshot holds `MAX_BOTS_BYTES` of
 * them, so who keeps the bots refuses one that would go beyond.
 */
export interface BotList {
  list(r: Pick<Tx, 'prepare'>): BotRecord[];
}
/** L08: what the daemon knows of the Mac it runs on. */
export interface HostStatus {
  /** The gateway says the port once it is bound, for `daemon.status`; null as soon as a stop begins. */
  serving(port: number | null): void;
  /** The last health of Xinu Host; null while it could not be asked. */
  health(): HealthResult | null;
}
/** L08: what only the helper knows, for `GET /health`, and what the other parts say of themselves. */
export interface HealthParts {
  /**
   * Rows of another part, read at each question. One with the name of a module stands for that module once it is ready.
   * What is reported with `health.changed` has a row by itself. `own`: names of which these rows alone say how it is, as
   * nobody reports the end of it or a report could be lost.
   */
  also(rows: () => HealthComponent[], own?: readonly string[]): void;
  components(): HealthComponent[];
  dates(): DateRow[];
}
export interface Delta {
  threadId: string;
  messageId: string;
  blockIndex: number;
  text: string;
  /** Where in its block the text begins. */
  at?: number;
  /** Whether the store would take all of the block until now as it is. Asked when the text is sent. */
  isClean?: () => boolean;
}
/** One uninterrupted stretch in the foreground, on one socket. */
export interface LookScreen {
  id: string;
  signal: AbortSignal;
  show(frame: HouseFrame): void;
}

/** Text of a block that is being written. The gateway joins and sends it; it is never stored. */
export interface DeltaSink {
  push(d: Delta): void;
  /** What was sent of this message counts no more, and every device takes it away at once. */
  restart(d: { threadId: string; messageId: string }): void;
  /** What a part of the house is now, or with an empty key that the house is another. Made only when an app looks. */
  house(key: string, make: () => HouseNow | null): void;
  /** What has just been said in a call, to every app that may see its thread. It is stored nowhere on this way. */
  call(threadId: string, now: CallNow, o?: 'always'): void;
  lookScreen(deviceId: string): LookScreen | undefined;
}
/**
 * How a call stands that a phone follows by a run of its own (R-697). It stands in for that run on the lock screen and
 * nowhere else. Null: the run is no call.
 */
export type FollowedCall = (
  r: Pick<Tx, 'prepare'>,
  runId: string,
) => { state: string; needs: string | null; endedAt: number | null } | null;

/**
 * Routes marked T (SEC-171). `run` keeps its state with `Store.setOp`; a repeat, `q`, calls `present` alone, which may wait for
 * what the first one is still at.
 */
export interface TransientHandler<Q> {
  run(q: Q, c: CallContext): Promise<OpAnswer>;
  present(op: TransientOp, c: CallContext, q: Q): OpAnswer | Promise<OpAnswer>;
}

/** A socket after its signed challenge. */
export interface NodeSocket {
  readonly params: Readonly<Record<string, string>>;
  send(text: string): void;
  sendBytes(data: Uint8Array): void;
  onMessage(fn: (text: string) => void): void;
  onClose(fn: () => void): void;
  close(code: number): void;
  /** So many bytes wait to be sent. */
  waiting(): number;
}
export interface SocketHandler {
  open(s: NodeSocket, c: CallContext): void;
}
export type SocketRoute = '/node' | '/notices' | '/computer/{id}' | '/calls/{id}/sound';

/** What `client_ops` keeps of an answer that hands content back. */
export type AnswerRef = { ref: string; id: string };
export type CardAnswer = (
  t: Tx,
  card: CardRecord,
  answer: Json,
  c: CallContext,
) =>
  | 'final'
  | { final: CardContent['body'] }
  | 'stays'
  /** `settles`: the item that was answered is done all the same. */
  | { stays: AnswerRef; settles?: true };
export type ExpandRef = (t: Tx, id: string, deviceId: string) => Json;
/** Does what a button of a `notice` asks, in the transaction of the answer. 'stays': the act saw to the card itself. */
export type NoticeAct = (
  t: Tx,
  card: CardRecord,
  action: Exclude<NoticeAction, 'ack' | 'keep' | 'open'>,
  c: CallContext,
) => 'final' | 'stays' | undefined;
/** What follows from the answer to a question that code asked, by its kind. `kept`: what was put beside the card. */
export type QuestionAct = (
  t: Tx,
  card: CardRecord,
  a: { answer: string; kept: JsonObject },
  c: CallContext,
) => void;
/** A question that code has asked, with what was put beside its card. */
export interface CodeQuestion {
  cardId: string;
  threadId: string;
  runId: string | null;
  askedAt: number;
  kept: JsonObject;
  /** What the owner has just answered. Without it, somebody looks whether the question still stands. */
  answer?: string;
}
/** One kind of question that code asks. None is registered without what ends it. */
export interface QuestionKind {
  /** Throws where this answer is not taken at all, before anything is done. The card then stays open as it is. */
  takes?: (t: Tx, q: CodeQuestion, c: CallContext) => void;
  /**
   * Why there is nothing left to ask, in the words that the owner reads, or null while it is open. With an `answer`: why just
   * that cannot be done any more, and null for one that asks for nothing.
   */
  over: (r: Reader, q: CodeQuestion) => string | null;
  /** In the transaction of the answer. Without it, the place that asked hears of the answer after its commit. */
  act?: QuestionAct;
  /** That place itself tells the owner what became of a late answer. */
  tells?: true;
  /** It was asked in the middle of a talk: a stop of its run ends it, and a plain no as the next word of the owner. */
  inTalk?: true;
}
/**
 * What follows when the owner has answered a notice for good, by its code. It runs in the transaction of the answer,
 * after the card is resolved: both hold, or neither.
 */
export type Acknowledged = (t: Tx, card: CardRecord) => void;

/**
 * Looked at before every request, upload and stream, after its device is known and before a body is read; `device` is
 * null on a route that is open to strangers, and `params` are those of its address. It throws what the caller is told
 * (R-245).
 */
export type RequestCheck = (
  id: RouteId,
  device: Device | null,
  params: Readonly<Record<string, string>>,
) => void;

export const transients = new Registry<string, TransientHandler<unknown>>('transient route');
export const sockets = new Registry<SocketRoute, SocketHandler>('socket');
export const cardAnswers = new Registry<CardKind, CardAnswer>('answer to a card');
export const answerRefs = new Registry<string, ExpandRef>('answer reference');
export const noticeActs = new Registry<string, { act: NoticeAct; alsoSettled: boolean }>('notice');
export const questionKinds = new Registry<string, QuestionKind>('question of code');
export const acknowledged = new Registry<string, Acknowledged>('acknowledged notice');
export const requestChecks = new Registry<string, RequestCheck>('check before a request');

/** For who has registered a check of requests and begins to refuse: a stream was asked about only when it opened. */
export interface OpenStreams {
  /** Asks every check about each open stream, and closes those that one refuses. */
  askAgain(): void;
}

/** Those that this device may see. */
export type InboxItems = (r: Reader, seen: Visibility) => JsonObject[];

/** The way into a try-out (L95), for the routes under `/try/on/{id}`. Null while this copy is not there. */
export interface TryPort {
  way(id: string): Pick<Way, 'ask' | 'join'> | null;
}

declare module '../host.ts' {
  interface PortMap {
    // Required.
    identity: IdentityKey;
    engine: EngineControl;
    audit: AuditSink;
    pauseSwitch: PauseSwitch;
    // Of later lanes. A route that needs one answers `unsupported` until it is there.
    pairingHost: PairingHost;
    linkAdmission: LinkAdmission;
    linkHost: LinkHost;
    linkSwitch: LinkSwitch;
    secretCarrier: SecretCarrier;
    tryOut: TryPort;
    decision: DecisionPort;
    hostApproval: HostApproval;
    ledgerPort: LedgerPort;
    nextDelivery: NextDelivery;
    /** What waits for the owner and has no open card: for `GET /inbox`. */
    inboxItems: InboxItems;
    notify: NotifyPort;
    botList: BotList;
    healthParts: HealthParts;
    hostStatus: HostStatus;
    // Provided by the gateway.
    devices: DeviceService;
    ownerSigned: OwnerSignedCheck;
    /** What the model that answers finds in a message of the owner after all (R-312, step 5). */
    lateWords: Pick<LateWords, 'catch'>;
    /** Keeps the login of an account that a bot makes on the owner's order (L46a). */
    newLogins: Pick<NewLogins, 'keep'>;
    presence: Presence;
    setupRows: SetupRows;
    pairing: PairingService;
    openStreams: OpenStreams;
    deltas: DeltaSink;
    followedCall: FollowedCall;
    gateway: { listen(): Promise<() => Promise<void>> };
  }
}
