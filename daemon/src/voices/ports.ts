import type { Origin, SendTarget } from '@xinu/proto';
import type { AccountKind } from '../policy/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Drafts } from './drafts.ts';
import type { StyleEvents } from './style-events.ts';
import type { ImportReport, SampleBatch } from './samples.ts';
import type { Account, Attachment, Channel, Excerpt, Recipient, Task, ThreadRef } from './types.ts';

/** Reads a conversation for a reply. A connector registers one for its kind of account, in `wire`. */
export interface ThreadSource {
  excerpt(ref: ThreadRef, maxTokens: number): Promise<Excerpt>;
  /**
   * At most two of the owner's own newest messages to exactly these people there, from this thread first: without quoted
   * text and signature block, masked.
   */
  ownLast(account: Account, to: string[], ref?: ThreadRef): Promise<string[]>;
}
/** Makes the target of a send. With none for a channel nothing can be drafted for it. */
export interface TargetBuilder {
  channel: Channel;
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
  /** Of several accounts the one from which these people are written to. Without it the bot has to name one. */
  choose?(accounts: readonly Account[], to: readonly string[]): Promise<string | null>;
  /** The addresses to which a message wants its answers, when they are not of who wrote it. Only the owner picks one. */
  answersTo?(thread: ThreadRef): Promise<string[]>;
}
/** The owner's own messages in an account, by the audience that they have confirmed. Read only when they ask for it. */
export type SampleSource = (account: Account, o: { since: number; limit: number }) => Promise<SampleBatch[]>;
/** Whom the owner has written to, counted. No message is read. */
export interface PeopleSource {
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

/** L21. Without it a person is joined here, by the one address that the owner said yes to. */
export interface PeopleJoin {
  merge(t: Tx, into: string, from: string, by: 'owner' | 'code'): unknown;
  ensure(
    t: Tx,
    ctx: { space: string },
    handle: string,
    name: string | null,
    origin: Origin,
  ): { entityId: string };
}

export interface VoicesPort {
  /** For the samplers of the connectors: offers the owner's own messages as exemplars. */
  importSamples(i: SampleBatch): ImportReport;
}
declare module '../host.ts' {
  interface PortMap {
    drafts: Drafts;
    styleEvents: StyleEvents;
    voices: VoicesPort;
    /** L21. */
    people: PeopleJoin;
  }
}
export type { Task };
