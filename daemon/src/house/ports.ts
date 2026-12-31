import type { NearConnectParams, NearConnected } from '@xinu/proto';
import type { Duplex } from 'node:stream';
import type { Ability, Value } from './model.ts';
import type { Candidate, Described, PairProof, Paired, Reach, State } from '@xinu/proto/house';

// The house reaches the world through these three alone (rule 104). Each has a fake for a test and a loopback form for
// the simulated house (`fakes/house`); the real ones are L92j's.

/** The network the host stands in, as a keyed hash of its router and its prefixes. It holds no name of a network. */
export interface Mark {
  mark: string;
  link: 'wifi' | 'ethernet';
  since: number;
  /** Nothing tells this network from another one: the mark is good until the connection breaks. */
  passing?: boolean;
}
/** Null: the server stands in no network. `unknown`: Xinu Host cannot tell yet which one it is, and tries again. */
export type Seen = Mark | null | 'unknown';
/** The open ends of the channel to `xinu-house`. */
export interface Channel {
  stream: Duplex;
  /** The program has ended, by itself or because `stop` was called. */
  onEnd(fn: () => void): void;
}
/** What only Xinu Host can do for the house. `xinud` uses the first four, `xinu-house` the last two. */
export interface HelperPort {
  mark(): Promise<Seen>;
  onMark(fn: (m: Seen) => void): void;
  /**
   * Starts `xinu-house` for the network of this mark and gives its channel. Xinu Host starts nothing in another one, and
   * ends the program when the network becomes another one.
   */
  start(mark: string): Promise<Channel>;
  /** Ends it, whatever it is doing. */
  stop(): Promise<void>;
  secretStore(name: string, value: Uint8Array): Promise<void>;
  secretRead(name: string): Promise<Uint8Array | null>;
}
export type HostSide = Pick<HelperPort, 'mark' | 'onMark' | 'start' | 'stop'> & {
  discoveryOff?(): boolean;
};
/** What else Xinu Host starts: `xinu-near`, one process for each device at home that a connector of a bot speaks to (R-631). */
export interface NearChannel extends Channel {
  /** Absent on simulated channels. Only the daemon may ask for a connection for this start. */
  connect?: (target: Omit<NearConnectParams, 'slot' | 'word'>) => Promise<NearConnected['state']>;
  finish?: (id: number) => Promise<void>;
}
export interface NearSide {
  /**
   * Ends what ran in this place first. The process reaches this port and no other. `mark`: the network for which it is
   * asked. In another one it does not start, and it ends when the server gets into another one.
   */
  start(slot: number, port: number, mark: string): Promise<NearChannel>;
  /** Also when nothing runs there. */
  stop(slot: number): Promise<void>;
}
export type SecretSide = Pick<HelperPort, 'secretStore' | 'secretRead'>;
/** The one secret of L92a: the root key of our fabric and the keys of our controller. */
export const FABRIC_SECRET = 'house.fabric';

/** A thing's announcement of itself, by Bonjour. */
export interface Sign {
  /** The type by its name in `signs.json`. */
  type: string;
  /** The instance by its own name there. */
  name: string;
  /** What the host calls itself, without the address: two signs with one host are one thing. */
  host: string;
  address: string;
  port: number;
  text: Readonly<Record<string, string>>;
  /** It has said goodbye, or its time is over. */
  gone?: true;
}
export interface SignType {
  name: string;
  /** `_matter._tcp` and the like. */
  bonjour: string;
}
export interface SignSource {
  /** Listens from now on, and asks once who is there. The answer ends it. */
  open(types: readonly SignType[], tell: (s: Sign) => void): () => void;
  /** Asks once more: the owner has opened a search. It fails when nothing could be asked. */
  ask(): Promise<void>;
  /**
   * Asks who announces this type, and tells each answer with the address that it came from, also one that was told
   * before. Only an answer that says by itself where the thing is and what it is counts. The answer ends it.
   */
  hear(type: string, tell: (s: Sign) => void): () => void;
}

export interface Datagram {
  data: Uint8Array;
  address: string;
  port: number;
}
export interface DatagramSocket {
  readonly port: number;
  readonly family: 4 | 6;
  /** The group takes no address; a home socket refuses one that is not of the home. */
  send(data: Uint8Array, to?: { address: string; port: number }): Promise<void>;
  onDatagram(fn: (d: Datagram) => void): () => void;
  close(): Promise<void>;
}
/**
 * The only thing under `daemon/src/house/` that opens a socket (SEC-430). `home` is one socket for all devices of the
 * home, as Matter speaks through one: each datagram that goes out is checked, not only the first. It has no stream, so the
 * house needs no TCP and its sandbox gives none (R-624).
 */
export interface LocalDialer {
  /** For IPv6 in a home that has none of it: a socket that reaches nobody. */
  udp(to: 'mdns' | 'home', o?: { family?: 4 | 6; port?: number }): Promise<DatagramSocket>;
  /** The addresses at which a device of the home reaches us. */
  own(): readonly string[];
  /** The interface that the home stands on: what a link-local address of it carries behind the `%`. Null: it has none. */
  interface(): string | null;
}
/** Whether a device gave this address that may be written to behind a router of the home, or that is a router itself. */
export type IsGiven = (address: string, port: number) => boolean;
/**
 * The same for the Matter driver, and for it alone: a socket of its own also reaches a private network that a router in the
 * home announces, at the addresses that `given` says yes to (R-614).
 */
export interface MatterDialer extends LocalDialer {
  udp(to: 'mdns' | 'home', o?: { family?: 4 | 6; port?: number; given?: IsGiven }): Promise<DatagramSocket>;
  /** Whether an announced address may lie in the home or behind a router of it. It lets nothing through. */
  isNear(address: string): boolean;
}

/** One piece of what a camera sees or hears. Sound has 16 bits a sample, little-endian, one channel, 16,000 a second. */
export type Piece = { jpeg: Uint8Array } | { sound: Uint8Array };
export type ActResult = { result: 'confirmed' | 'sent' | 'no_answer' | 'refused'; at: number };
/** One way to speak to devices (R-461). What a device offers outside `abilities` it drops itself. */
export interface HouseDriver {
  readonly name: string;
  readonly abilities: readonly Ability[];
  /** Turns what was heard into candidates. It asks nobody. */
  find?(signs: readonly Sign[]): Candidate[];
  /** Whether this key is one of its own devices. */
  knows(key: string): boolean;
  /** Without a candidate the proof says which device it is. */
  pair(c: Candidate | null, proof: PairProof, signal: AbortSignal): Promise<Paired>;
  /**
   * False: the device did not answer, and its keys are gone here all the same. `isLast`: the owner has no other thing of
   * this house, so nothing that is kept outlives it, whether it could be read or not.
   */
  unpair(ref: string, signal: AbortSignal, isLast?: boolean): Promise<boolean>;
  /**
   * The owner removes the house: every device, file and key of it goes, also what could not be read. Says how many devices
   * did not answer, and fails while a key is still there.
   */
  forget(signal: AbortSignal): Promise<number>;
  /** Whether the key for this link or device is here, also when what it is cannot be said now. */
  holds(ref: string): boolean;
  paired(): Paired[];
  /** What its files were at the start, when one was damaged. */
  readonly damaged?: Described['damaged'];
  /** What it keeps could not be read yet, or it does not know yet what one of its devices is. It tries again by itself. */
  readonly isUnread?: boolean;
  /** What every part told last, `isOld` where nobody listens to it, and how each device can be reached, after a start. */
  states(): State[];
  reaches(): Reach[];
  act(
    part: string,
    ability: Ability,
    value: Value,
    /**
     * `quiet`: a lamp that is off takes the value and stays off. `isSigned`: the owner has signed it, and the program has
     * checked that. Without it nothing that is `guarded` goes out.
     */
    o: { signal: AbortSignal; quiet?: boolean; isSigned?: boolean },
  ): Promise<ActResult>;
  /** Only by rule 21: for "Check again", and for a part that cannot tell. */
  read(part: string, signal: AbortSignal): Promise<State[]>;
  /**
   * Shows what a camera sees, by a way that its maker documents, for as long as `signal` lets it. It ends when the camera
   * stops, and fails when it does not answer. Without `sound` the camera is not asked for any. A driver that has no such
   * way lacks this, and its cameras lack the ability `camera`.
   */
  look?(part: string, o: { sound: boolean; tell: (p: Piece) => void; signal: AbortSignal }): Promise<void>;
  watch(
    tell: (s: State, by?: 'switch' | 'maker') => void,
    reach: (r: Reach) => void,
    paired: (p: Paired) => void,
    anew: () => void,
  ): () => void;
  /** Resumes what was added before. No device is added again. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** A key of the owner that is in force, as Xinu Host knows it. */
export interface ApprovalKey {
  id: string;
  device: string;
  pub: string;
}
/** The line of Xinu Host. */
export interface SaidKeys {
  epoch: number;
  keys: readonly ApprovalKey[];
}
