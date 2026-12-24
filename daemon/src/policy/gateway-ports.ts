import type {
  ApprovalBody,
  BotRecord,
  CardKind,
  CardRecord,
  Json,
  OwnerBody,
  OwnerSigned,
  SignedAuthority,
} from '@xinu/proto';
import type { CallContext } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';

/**
 * The part of the gateway's interface (L02, `gateway/ports.ts`) that this module implements or calls, word for word.
 * When the gateway is merged this file goes, and its importers take the same names from there.
 */

/** Runs in the transaction of `Store.runOp`. */
export interface DecisionPort {
  decide(
    t: Tx,
    d: {
      deviceId: string;
      actionId: string;
      decision: ApprovalBody['decision'];
      authority: SignedAuthority;
      grant?: SignedAuthority;
    },
  ): DecidedAction;
  deny(t: Tx, d: { deviceId: string; actionId: string }): DecidedAction;
}
export interface DecidedAction {
  id: string;
  undoUntil?: number;
}

/** What the gateway hands to the handler of a route: `routes.ts` of L02. */
export interface RouteInput<B = unknown, Q = unknown> {
  params: Readonly<Record<string, string>>;
  query: Q;
  body: B;
}

export interface HostApproval {
  allowed(): boolean;
}

export interface LedgerPort {
  hostApprovalOff(t: Tx, itemId: string): void;
}

export type OnRevoked = (t: Tx, deviceId: string, o: { approvalOnly: boolean; keyIds: string[] }) => void;
export interface DeviceService {
  dropApproval(deviceId: string, keyId: string, by: string, hostInstalled?: true): void;
  /** In `wire`, through `Host.extend`: runs in the transaction that takes the trust away. */
  onRevoked(fn: OnRevoked): void;
}

/** The bots of the installation (L11). */
export interface BotList {
  list(t: Tx): BotRecord[];
}

export interface OwnerSignedCheck {
  /** The one check of an `OwnerSigned` body, also for one that came on no route. */
  check<K extends OwnerBody['kind']>(
    t: Tx,
    s: OwnerSigned,
    kinds: readonly K[],
    callerId?: string,
  ): Extract<OwnerBody, { kind: K }>;
}

export type CardAnswer = (t: Tx, card: CardRecord, answer: Json, c: CallContext) => 'final' | 'stays';
export const cardAnswers = new Registry<CardKind, CardAnswer>('answer to a card');

/**
 * What follows when the owner acknowledges a notice, by its code. The gateway calls it in the transaction of the
 * answer, after the card is resolved: both hold, or neither.
 */
export type Acknowledged = (t: Tx, card: CardRecord) => void;
export const acknowledged = new Registry<string, Acknowledged>('acknowledged notice');

declare module '../host.ts' {
  interface PortMap {
    decision: DecisionPort;
    hostApproval: HostApproval;
    ledgerPort: LedgerPort;
    devices: DeviceService;
    ownerSigned: OwnerSignedCheck;
    botList: BotList;
  }
}
