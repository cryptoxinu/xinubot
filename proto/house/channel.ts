import type {
  DeviceId,
  ErrorCode,
  HouseAbility,
  HouseKind,
  HouseLimits,
  HouseLinkId,
  HouseReach,
  HouseState,
  Json,
  JsonObject,
  OwnerSigned,
  PartId,
} from '../gen/ts/index.ts';

// The channel between `xinud` and `xinu-house` (contracts, section 13.22): one JSON object a line, both ways, over a
// socket pair that whoever starts the program leaves open. Every text in it that a device gave is outside text.

/** A thing that announced itself. `key` is what it says of itself and never its address. */
export interface Candidate {
  key: string;
  /** Where it was heard, by its name in `signs.json`. */
  sign: string;
  driver: string;
  kind?: HouseKind;
  /** Something is behind it that it does not name. */
  isBridge?: true;
  maker?: string;
  /** Its own words, at most 64 characters. */
  shown: string;
  /** It is one of ours. */
  known: boolean;
  /** How it can be added: a code, a tap, or not at all. */
  way: 'code' | 'nothing' | 'none';
}
/** What proves that the owner has the thing in his hands. A code stays in memory and stands in no answer. */
export type PairProof = { code: string } | Record<string, never>;

export interface PairedPart {
  id: PartId;
  name: string;
  kind: HouseKind;
  abilities: HouseAbility[];
  /** It reports its changes, so nobody asks it. */
  tells: boolean;
  limits?: HouseLimits;
}
export interface PairedDevice {
  id: DeviceId;
  maker?: string;
  model?: string;
  /** The name of a room, where a bridge says one. */
  room?: string;
  kind: HouseKind;
  parts: PairedPart[];
}
export interface Paired {
  link: { id: HouseLinkId; driver: string; kind: 'bridge' | 'hub' | 'fabric'; name: string };
  devices: PairedDevice[];
  /** Only in the answer to an adding: nothing here says that its maker's certificate is a true one. */
  unknownMaker?: true;
  /** The bridge has not said yet what all of its things are. What is missing here has not gone. */
  isPart?: true;
}

export type State = HouseState & {
  part: PartId;
  /** What the program kept of it. `at` is when the device was last heard, and what it is since then nobody knows. */
  isOld?: true;
};
export interface Reach {
  device: DeviceId;
  state: Exclude<HouseReach, 'lost'>;
  since: number;
  /** Of one that the program does not listen to now: when it was last heard. That it is silent is noticed later. */
  heardAt?: number;
  /** The program does not listen to it yet, so what its parts told before is old until each of them says it anew. */
  isAwaited?: true;
}
/** What was heard and is only counted. */
export interface Heard {
  /** Hosts that pass Matter on to Thread and play music too: an Apple TV, a HomePod. */
  hubs: number;
  speakers: number;
  borderRouters: number;
}

/** What each request takes and what its answer holds. */
export interface Requests {
  find: { params: { seconds: number }; result: { until: number } };
  pair: { params: { candidate?: string; proof: PairProof }; result: Paired };
  /** `ref`: a device, or a link with everything on it. `last`: `xinud` has no other, so no key stays after it. */
  unpair: { params: { ref: string; last?: true }; result: { answered: boolean } };
  /** The owner removes the house: every device, every file and every key goes, whatever `xinud` knows of them. */
  forget: { params: Record<string, never>; result: { unanswered: number } };
  /**
   * `quiet`: a lamp that is off takes the value and stays off. `authority`: what the owner has signed, for an act that opens
   * a way or lets something heat. Without it, or when it does not fit, such an act is `refused` here whatever `xinud` says.
   * `sheet`: of a rule, all of the text that the owner has signed. What the rule may open is read in it.
   */
  act: {
    params: {
      part: PartId;
      ability: HouseAbility;
      value: Json;
      deadlineMs: number;
      quiet?: true;
      authority?: OwnerSigned;
      sheet?: string;
    };
    result: { result: 'confirmed' | 'sent' | 'no_answer' | 'refused'; at: number };
  };
  read: { params: { part: PartId }; result: { states: State[] } };
  /** All that the program holds, for `xinud` to set its rows right after a start. */
  describe: { params: Record<string, never>; result: Described };
  /**
   * Where the thing with this `key` announces itself right now. It is asked anew, and not told from memory. `known`: the
   * SHA-256 of the address where it was last. Without it, or when the thing is at another one, the program listens for a
   * second longer: a thing that has just answered somebody else says nothing for so long, and one that only has its name
   * would seem to be alone.
   */
  where: { params: { key: string; known?: string }; result: Where };
  /**
   * The owner looks at a camera (R-639). `until`: the end time by the clock of this computer. `sound`: its sound is
   * switched on, with a signature of its own. `again`: the view is still open. That renews a look which goes on, and begins
   * none. The program ends one by its own clock, and when it was not renewed for 5 seconds.
   */
  look: {
    params: { look: string; part: PartId; until: number; sound: boolean; again?: true };
    result: Nothing;
  };
  look_end: { params: { look: string }; result: Nothing };
  stop: { params: Record<string, never>; result: Record<string, never> };
}
type Nothing = Record<string, never>;
/**
 * `none`: nothing answered. `twice`: the same key came from two addresses, and nobody can say which one is the owner's.
 * `interface`: the one of the home, or null where it has none.
 */
export type Where =
  { found: 'here'; address: string; port: number; interface: string | null } | { found: 'none' | 'twice' };
export interface Described {
  /**
   * A file of the house was damaged when the program started. `copy`: the one before it is used. `gone`: what was added
   * is not known any more.
   */
  damaged?: 'copy' | 'gone';
  /** What is kept could not be read yet, which `anew` ends, or it is not known of a device what it is. Nothing has gone. */
  isUnread?: true;
  paired: Paired[];
  /** What was told or read just now, and with `isOld` what was kept. */
  states: State[];
  reach: Reach[];
}
export type HouseOp = keyof Requests;

/** What the program tells without being asked. `by`: who made a change, where the device says it. */
export type HouseEvent =
  | { event: 'candidate'; candidate: Candidate; gone?: true }
  | { event: 'heard'; heard: Heard }
  | { event: 'state'; state: State; by?: 'switch' | 'maker' }
  | { event: 'reach'; reach: Reach }
  /** Something came or went behind a bridge that is ours already. */
  | { event: 'paired'; paired: Paired }
  /** One piece of a look, in base64. A picture is a JPEG. It is handed on at once, and is in no file and no log. */
  | { event: 'frame'; look: string; picture: string }
  | { event: 'frame'; look: string; sound: string }
  /** `camera`: it did not answer, or stopped. */
  | { event: 'look_end'; look: string; why: 'time' | 'unseen' | 'camera' }
  /** What it holds could be read after all, so `xinud` asks for all of it again. */
  | { event: 'anew' };

/** Why a pairing or an act did not happen. `full`: this server has no room for the keys of one more device. `not_permitted`: macOS lets the program send nothing in the home. `still_listed`: the device took us, the key for it could not be kept, and the device did not let go of us. The words are chosen by `xinud`, so none of a device's gets into them. */
export type HouseFault = {
  code: ErrorCode;
  why?:
    | 'wrong_code'
    | 'no_room'
    | 'full'
    | 'no_answer'
    | 'outside'
    | 'not_known'
    | 'not_allowed'
    | 'not_permitted'
    | 'still_listed';
};
export type ToHouse = { [O in HouseOp]: { id: number; op: O } & Requests[O]['params'] }[HouseOp];
export type FromHouse =
  { id: number; ok: Json } | { id: number; fault: HouseFault } | HouseEvent | { event: 'ready' };

/** The longest line. A house of 500 parts described in full stays under it. */
export const MAX_LINE = 4 * 1024 * 1024;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const EVENTS: ReadonlySet<unknown> = new Set([
  'candidate',
  'heard',
  'state',
  'reach',
  'paired',
  'frame',
  'look_end',
  'anew',
  'ready',
]);
const OPS: ReadonlySet<unknown> = new Set([
  'find',
  'pair',
  'unpair',
  'forget',
  'act',
  'read',
  'describe',
  'where',
  'look',
  'look_end',
  'stop',
]);

function parsed(line: string): JsonObject {
  if (line.length > MAX_LINE) throw new TypeError('the line is too long');
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    // The parser quotes what it could not read, and that may be a piece of a picture.
    throw new TypeError('a line is no JSON');
  }
  if (!isObject(v)) throw new TypeError('a line holds one object');
  return v;
}

/** A line for `xinu-house`. Throws for one that is no request. */
export function toHouse(line: string): ToHouse {
  const v = parsed(line);
  if (!Number.isSafeInteger(v['id']) || !OPS.has(v['op'])) throw new TypeError('this is no request');
  return v as unknown as ToHouse;
}

/** A line of `xinu-house`. Throws for one that is neither an answer nor an event. */
export function fromHouse(line: string): FromHouse {
  const v = parsed(line);
  const isAnswer = Number.isSafeInteger(v['id']) && ('ok' in v || isObject(v['fault']));
  if (!isAnswer && !EVENTS.has(v['event'])) throw new TypeError('this is no answer and no event');
  return v as unknown as FromHouse;
}
