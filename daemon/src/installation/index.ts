import type { HelperResults, InstallationView, OperatorActLine } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { HostedOff } from './offered.ts';

/** What an installation learns of its own record. Without one it is the operator's own, and nothing here applies (R-242). */
export type HostedSeen = NonNullable<HelperResults['system.record']['record']>;
export type HostLevel = HelperResults['system.level']['level'];
export type NoticeState = InstallationView['notice'];

/** Why nothing begins by itself, beside what closes the gate for every installation. */
export type HostedClosed =
  /** The person has not signed what the operator could do. */
  | 'notice'
  /** The host is short, and a hosted installation gives way first. */
  | 'level';

/** What a new device is told of the place that it pairs with (R-255). Empty in the operator's own. */
export interface Joined {
  hosted?: true;
  fresh?: boolean;
  operatorName?: string;
  noticeVersion?: number;
}

/** Whose computer this runs on (L70). There is no field for an owner anywhere: one installation has one. */
export interface Installation {
  /** False in the operator's own; nothing else below applies there. */
  hosted(): boolean;
  record(): HostedSeen | null;
  /** From Xinu Host; 'red' when it cannot be read, 'green' when not hosted. */
  level(): HostLevel;
  notice(r?: Reader): NoticeState;
  /** Whether the gateway answers this route before the notice is signed. */
  beforeNotice(route: string): boolean;
  /** False for what a hosted installation does without (R-250). */
  offered(feature: HostedOff): boolean;
  /** The newest last. */
  operatorActs(since: number): OperatorActLine[];
  closes(r: Reader): HostedClosed | null;
  joined(r: Reader): Joined;
  /**
   * Whether a new device needs more than the code at the host: the proof of the recovery key, once the installation has
   * had a device (R-252).
   */
  needsProof(r: Reader): boolean;
  /** With what the proof is made. Null: the person has made no recovery key yet, so nobody can prove anything. */
  proofKey(): Promise<Uint8Array | null>;
  /** Of the working key that the person's own app made (R-252): throws for one that is none, and in an own installation. */
  checkKey(value: string): Promise<void>;
  /** The working key is in the Keychain now, so there can be backups and a new device can be let in. */
  tookKey(t: Tx): void;
  hasKey(r: Reader): boolean;
  /** A copy of the person's own is on its way back here (R-725). Until it is in place, no backup is made. */
  bringsBack(): boolean;
  /**
   * Before work that keeps the host busy (R-246): waits for the one lock of the host, and gives what ends the hold. Null:
   * the work is put off, as the host is short and another one still has it.
   */
  heavy(): Promise<(() => void) | null>;
}

declare module '../host.ts' {
  interface PortMap {
    installation: Installation;
  }
}
