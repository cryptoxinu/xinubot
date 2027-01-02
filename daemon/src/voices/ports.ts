import type { DraftCard, ErrorCode, JsonObject, Labels, SendTarget } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { AccountKind } from '../policy/types.ts';
import type { CallContext } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Drafts } from './drafts.ts';
import type { Editor } from './editing.ts';
import type { StyleEvents } from './style-events.ts';
import type { ImportReport, SampleBatch } from './samples.ts';
import type { Account, Attachment, Channel, Draft, Excerpt, Recipient, Task, ThreadRef } from './types.ts';

/** One message that waits for the owner, and the ref with which it is answered. */
export interface Waiting {
  text: string;
  thread: ThreadRef;
  /** Who wrote it, where an answer goes to people and not to a place. */
  from?: string;
}
/** Reads a conversation for a reply. A connector registers one for its kind of account, in `wire`. */
export interface ThreadSource {
  /** `by` names the step billed for a read. A delegated answer gets only messages proved to belong to its audience. */
  excerpt(
    ref: ThreadRef,
    maxTokens: number,
    by?: { runId: string; stepId: string },
    forAnswer?: boolean | { audienceDigest: string; mandateId: string },
  ): Promise<Excerpt>;
  /**
   * At most two of the owner's own newest messages to exactly these people there, from this thread first: without quoted
   * text and signature block, masked.
   */
  ownLast(account: Account, to: string[], ref?: ThreadRef): Promise<string[]>;
  /**
   * What these people have written there and the owner has not answered, in whatever talk it stands, but for that of `ref`
   * where `excerpt` reads all of it. It throws when it cannot be read. Without it nobody can say so, and a new message
   * waits for the owner.
   */
  waiting?(account: Account, to: string[], ref?: ThreadRef): Promise<Waiting[]>;
  /** Where those are from. Without it they are the owner's own words from this account. */
  ownLabels?(account: Account, to: string[]): Labels;
}
/** Makes the target of a send. With none for a channel nothing can be drafted for it. */
export interface TargetBuilder {
  channel: Channel;
  /** Offer a signature for resolved recipients before composition, without letting the draft go. */
  resolved?(
    target: SendTarget,
    by: { runId: string; stepId: string },
    brief: string,
    verbatim: string[],
  ): Promise<string | undefined>;
  build(
    account: Account,
    to: Recipient[],
    subject?: string,
    thread?: ThreadRef,
    attachments?: Attachment[],
  ): Promise<SendTarget>;
  /** The plain-text block that follows a message, or none. */
  signature?(account: Account): Promise<string | null>;
  /** Whether an address is one of this channel. Without it, any is that a person has. */
  fits?(handle: string): boolean;
  /** Of several addresses of one person those with which there is a talk already. When it is one, nobody is asked which. */
  known?(account: Account, handles: readonly string[]): Promise<string[]>;
  /** What the card calls an address that is only a number, when nobody has a name for it. A stranger may have chosen it. */
  nameOf?(account: Account, handle: string): Promise<string | null>;
  /** Of several accounts the one from which these people are written to. Without it the bot has to name one. */
  choose?(accounts: readonly Account[], to: readonly string[]): Promise<string | null>;
  /** The addresses to which a message wants its answers, when they are not of who wrote it. Only the owner picks one. */
  answersTo?(thread: ThreadRef): Promise<string[]>;
}
/** The owner's own messages in an account, by the audience that they have confirmed. Read only when they ask for it. */
export type SampleSource = (account: Account, o: { since: number; limit: number }) => Promise<SampleBatch[]>;
/** Whom the owner has written to, counted. No message is read. */
export interface PeopleSource {
  /** Whether what was sent there is of the owner at all. Without it, it is. */
  isOwners?(r: Reader, account: Account): boolean;
  top(
    account: Account,
    since: number,
    limit: number,
  ): Promise<{ handle: string; name: string | null; count: number }[]>;
}

const threads = new Registry<AccountKind, ThreadSource>('thread source');
const targets = new Registry<AccountKind, TargetBuilder>('target builder');
const people = new Registry<AccountKind, PeopleSource>('people source');
const samples = new Registry<AccountKind, SampleSource>('sample source');
export const registerThreadSource = (kind: AccountKind, s: ThreadSource): void => threads.add(kind, s);
export const registerTargetBuilder = (kind: AccountKind, b: TargetBuilder): void => targets.add(kind, b);
export const registerPeopleSource = (kind: AccountKind, s: PeopleSource): void => people.add(kind, s);
export const registerSampleSource = (kind: AccountKind, s: SampleSource): void => samples.add(kind, s);
export const threadSource = (kind: string): ThreadSource | null => threads.get(kind) ?? null;
export const targetBuilder = (kind: string): TargetBuilder | null => targets.get(kind) ?? null;
/** Whether this version can write there at all, with an account or without. */
export const isBuilt = (channel: Channel): boolean =>
  targets.keys().some((k) => targets.get(k)?.channel === channel);
/** Whether it can write anywhere. */
export const hasChannel = (): boolean => targets.keys().length > 0;
export const peopleSource = (kind: string): PeopleSource | null => people.get(kind) ?? null;
export const sampleSource = (kind: string): SampleSource | null => samples.get(kind) ?? null;
export const peopleKinds = (): string[] => people.keys();

/**
 * What a card shows of a draft for one channel beside what it shows of every draft. It only reads. The card may not be
 * there yet, so the labels that it has or gets come along.
 */
export type CardPart = (r: Reader, d: Draft, text: string, labels: Labels) => Partial<DraftCard>;
const parts = new Registry<Channel, CardPart>('part of the card of a draft');
export const registerCardPart = (channel: Channel, fn: CardPart): void => parts.add(channel, fn);
export const cardPart = (channel: Channel): CardPart | null => parts.get(channel) ?? null;

/** What a tap on a draft does that another part of the daemon knows (L13b): send now, undo, hand off. */
export type DraftAnswer = (t: Tx, d: Draft, answer: JsonObject, c: CallContext) => ReturnType<CardAnswer>;
const answers = new Registry<string, DraftAnswer>('answer of a draft');
export const registerDraftAnswer = (action: string, fn: DraftAnswer): void => answers.add(action, fn);
/** Answers a card that only says what became of a message, whatever its draft is by now (R-144). */
const settling = new Registry<'settles', CardAnswer>('answer of a card that settles');
export const registerSettling = (fn: CardAnswer): void => settling.add('settles', fn);
export const settlingAnswer = (): CardAnswer | null => settling.get('settles') ?? null;

/**
 * What came of a draft that a bot was to send if it may. `notSent`: it is on its card, and `why` is for the bot. `goesAt`: the
 * owner ordered it, and it goes by itself then unless they take it back.
 */
export type SentOrNot =
  { sent: { receiptLevel: string } } | { goesAt: number } | { notSent: { code: ErrorCode; why?: string } };
/** The call that is to send it. */
export interface ToSend {
  runId: string;
  stepId: string;
  /** The draft as this call has made it. Another revision is somebody else's, and does not go. */
  rev: number;
  signal: AbortSignal;
}
type SendIfAllowed = (draftId: string, by: ToSend) => Promise<SentOrNot>;
const sendIfs = new Registry<'send', SendIfAllowed>('way to send without a tap');
export const registerSendIfAllowed = (fn: SendIfAllowed): void => sendIfs.add('send', fn);
export const sendIfAllowed = (): SendIfAllowed | null => sendIfs.get('send') ?? null;

/** Sends what the owner has typed on the card of the question who writes, as they typed it. It never throws. */
type SendAnswer = (draftId: string) => Promise<void>;
const sendAnswers = new Registry<'send', SendAnswer>('way to send an answer of the owner');
export const registerSendAnswer = (fn: SendAnswer): void => sendAnswers.add('send', fn);
export const sendAnswer = (): SendAnswer | null => sendAnswers.get('send') ?? null;

const releases = new Registry<'held', () => Promise<void>>('way to recheck held drafts');
export const registerReleaseHeld = (fn: () => Promise<void>): void => releases.add('held', fn);
export const releaseHeld = (): void => void releases.get('held')?.();

export const draftAnswer = (action: string): DraftAnswer | null => answers.get(action) ?? null;

export interface VoicesPort {
  /** For the samplers of the connectors: offers the owner's own messages as exemplars. */
  importSamples(i: SampleBatch): ImportReport;
  /** Who the owner may take somebody for in a space. */
  audiences(r: Reader, space: string): string[];
  has(r: Reader, space: string, voice: string): boolean;
  /** The voice of a space for whoever has none of their own. */
  neutral(r: Reader, space: string): string;
  edit: Editor;
  /** Reads the thread and the target of a draft again, and puts on its card what has changed. */
  look(draftId: string): Promise<void>;
}
declare module '../host.ts' {
  interface PortMap {
    drafts: Drafts;
    styleEvents: StyleEvents;
    voices: VoicesPort;
  }
}
export type { Task };
