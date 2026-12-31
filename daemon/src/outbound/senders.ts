import type { CanSend, ErrorCode, JsonObject, Receipt, SendTarget, SignedAuthority } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Action, Unsure } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { AccountKind } from '../policy/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Draft } from '../voices/types.ts';

/** The step for which something is asked of a service. */
export interface ByRun {
  /** The owner typed this on a question card. A paid check belongs after Undo. */
  typedAnswer?: boolean;
  runId: string;
  stepId: string;
}
/** One message as it is told from every other one. */
export interface Outgoing {
  account: string;
  target: SendTarget;
  intentId: string;
  textDigest: string;
  /** The action itself, once there is one. */
  actionId: string | null;
}
/** The same before anything is asked, with when its text was written. */
export interface Written extends Omit<Outgoing, 'actionId'> {
  writtenAt: number;
}
/** What a channel does with a message that may go. A connector registers one for its kind of account, in `wire`. */
export interface Sender {
  /**
   * Submits what `bytesOf(a)` gives, and the attachments that the target of `a` names, once. It reads nothing from the
   * draft or from a copy at the provider, and nothing below it tries again. It throws `EffectNotApplied` only on proof that
   * nothing has left; any other error means that nobody knows. `signal` ends when the time for it is over.
   */
  send(a: Action, key: string, authority: SignedAuthority | null, signal: AbortSignal): Promise<Receipt>;
  /**
   * What the service knows of this very action: by its key, or by a record that our own side made while it sent. A message
   * that merely says the same is null (R-131). `not_delivered`: the service says that it did not go and will not.
   */
  readBack?(a: Action): Promise<Receipt | Unsure | 'not_delivered' | null>;
  /** Throws when the owner has switched off since that it leaves. Read in the transaction that lets it go. */
  mayLeave?(r: Reader, a: Pick<Action, 'account'>): void;
  /**
   * Throws while something like it is on its way or may stand there, and while nothing may go out there at all. Read where
   * it is prepared, and again in the transaction that lets it go. No yes of the owner reaches past it.
   */
  mayGo?(r: Reader, m: Outgoing): void;
  /**
   * An earlier message of the same order may have gone, in other words. Looks at the service for it, and throws
   * `duplicate_unresolved` with `stands` where it is. Asked before the rules are, and it never throws because nobody can tell.
   */
  lookFirst?(m: Written, by: ByRun): Promise<void>;
  /** Proof by our own record that nothing of this very action has left. */
  leftNothing?(a: Action): Promise<boolean>;
  /** Why the service did not take it, for the card of the draft that is open again. */
  whyNot?(
    r: Reader,
    a: Action,
  ): {
    words: string;
    canSend?: CanSend;
    /** A new version of the post that this answers needs a new review. */
    changed?: { target: SendTarget; shown: JsonObject };
  } | null;
  /** One draft of this channel can be several messages, parted by a line of dashes. */
  series?: {
    /** The target of each that is not the first, without which one it follows. Null: this one is never several. */
    next(target: SendTarget): SendTarget | null;
    /** Where those that are left go on. `stand`: the actions before them that are done, in order. */
    goesOn(r: Reader, target: SendTarget, stand: readonly string[]): SendTarget;
  };
  /**
   * Without it a message can always be sent there. `text`: with its signature block, where it is known already. `by`: for
   * whose work a service that costs money is asked.
   */
  canSend?(target: SendTarget, text?: Uint8Array, by?: ByRun): Promise<CanSend>;
  /** The owner may sign now. The card shows what must happen before delivery can start. */
  waitsFor?(target: SendTarget): Promise<'host_locked' | null>;
  /** The target as it is now: a chat with who is in it. Without it, it is what the draft says. */
  liveTarget?(target: SendTarget, by?: ByRun): Promise<SendTarget>;
}

const senders = new Registry<AccountKind, Sender>('sender');
export const registerSender = (kind: AccountKind, s: Sender): void => senders.add(kind, s);
/** For `effect.ts` alone, which holds the only call of `send`. */
export const senderOf = (kind: AccountKind): Sender | null => senders.get(kind) ?? null;
/** What may be asked of a channel before anything is allowed. */
export const waysOf = (kind: AccountKind): Omit<Sender, 'send' | 'readBack'> | null =>
  senders.get(kind) ?? null;

/** A file that lies nowhere in the clear: one of the vault, on its way out. */
export interface HeldFile {
  name: string;
  data: Uint8Array;
}
const held = new WeakMap<Action, { payload: Uint8Array; files: readonly HeldFile[] }>();
/** The bytes that were approved, checked against the digest by the engine just before. */
export const holdBytes = (a: Action, payload: Uint8Array, files: readonly HeldFile[] = []): void =>
  void held.set(a, { payload, files });
/** What goes with the text beside the attachments of the target. */
export const filesOf = (a: Action): readonly HeldFile[] => held.get(a)?.files ?? [];
/** The one place where a sender gets what it sends: the text, with its signature block. */
export function bytesOf(a: Action): Uint8Array {
  const payload = held.get(a)?.payload;
  if (payload === undefined) throw new XinuError('approval_mismatch', 'this action is not being sent');
  return payload;
}

/** `confirmed`: with a receipt, or found by a look-up. `owner_resolved`: the owner has said that it went. */
export type How = 'confirmed' | 'owner_resolved' | 'owner_reported' | 'seen_in_store';
type SentHook = (t: Tx, d: Draft, how: How) => void;
const hooks = new Registry<string, SentHook>('hook of what was sent');
/** Runs in the transaction in which a draft becomes `sent`. One that throws is logged and takes nothing back. */
export const onSent = (fn: SentHook): void => hooks.add(`${hooks.keys().length}`, fn);
export const sentHooks = (): SentHook[] => hooks.keys().flatMap((k) => hooks.get(k) ?? []);

const CODES: Partial<Record<CanSend, ErrorCode>> = {
  host_locked: 'host_locked',
  permission_missing: 'permission_missing',
  switched_off: 'policy_blocked',
  too_large: 'too_large',
};
const WHY: Record<Exclude<CanSend, 'ok'>, string> = {
  host_locked: 'the Mac is locked',
  permission_missing: 'a permission on the Mac is missing',
  unsupported: 'this version cannot send there',
  reply_window: 'the time in which this service takes an answer is over',
  out_of_scope: 'the account was connected without the right to send',
  no_right: 'the account may not write there',
  copy_only: 'this service lets nobody but you send',
  switched_off: 'sending is switched off for this account',
  too_large: 'this is too large for the service. Take out a file, or send it by hand',
};
/** Null when it can. */
export const refusalOf = (can: CanSend): XinuError | null =>
  can === 'ok' ? null : new XinuError(CODES[can] ?? 'unsupported', WHY[can], { canSend: can });
