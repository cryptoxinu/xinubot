import * as nodeCrypto from 'node:crypto';
import {
  Crypto,
  Entropy,
  Environment,
  Logger as MatterLogger,
  Network,
  NodeJsStyleCrypto,
  Seconds,
  StorageService,
} from '@matter/general';
import {
  type Agent,
  ChangeNotificationService,
  type ClientNode,
  ControllerBehavior,
  type Endpoint,
  NetworkClient,
  NodeConnectionState,
  ServerNode,
} from '@matter/node';
import { DescriptorClient } from '@matter/node/behaviors/descriptor';
import {
  type ClientRead,
  DeviceAttestationCheck,
  FabricAuthority,
  MaximumCommissionedFabricsReachedError,
  NetworkProfiles,
  PasscodeMismatchError,
  Read,
} from '@matter/protocol';
import {
  EndpointNumber,
  ManualPairingCodeCodec,
  QrPairingCodeCodec,
  StatusResponseError,
  type VendorId,
} from '@matter/types';
import { Descriptor } from '@matter/types/clusters/descriptor';
import type { Candidate, Described, PairProof, Paired, PairedDevice, Reach, State } from '@xinu/proto/house';
import { withDeadline } from '../../../clock.ts';
import type { Logger } from '../../../log.ts';
import type { Clock } from '../../../ports.ts';
import { classOf } from '../../classes.ts';
import { ABILITIES, type Ability, type Value, isWhatWasAsked, shownText } from '../../model.ts';
import type { ActResult, HouseDriver, MatterDialer, SecretSide, Sign } from '../../ports.ts';
import { HouseError, aborted } from '../fault.ts';
import type { Things } from '../things.ts';
import { Given, type Numbered } from './given.ts';
import {
  type Ask,
  BRIDGE,
  BRIDGED,
  type Thing,
  type View,
  aboutOf,
  askOf,
  describePart,
  pressOf,
  roomOf,
  thingsOf,
  toldBy,
} from './map.ts';
import { HouseNetwork } from './network.ts';
import { MatterStorage } from './storage.ts';
import { HouseProfiles, Turns } from './turns.ts';

/** The clusters that say what a device is and not what it does. */
const WHAT_IT_IS = new Set(['descriptor', 'parts', 'basicInformation', 'bridgedDeviceBasicInformation']);
const SETTLE_MS = 100;
/** One that lists an endpoint and says nothing of it, and nothing at all for so long, is taken as it is. */
const WHOLE_MS = 10_000;
/** What other apps show as the name of this controller. */
const LABEL = 'Xinu Bot';
const FABRIC = 'fabric';
/** How long a device may take to be found by its code and to accept it. */
const FIND_S = 15;
/** What is found where no list of the makers' roots is here, and where one is and does not name this maker. */
const UNCHECKED: ReadonlySet<DeviceAttestationCheck> = new Set([
  DeviceAttestationCheck.DclServiceUnavailable,
  DeviceAttestationCheck.PaaNotTrusted,
]);
/** Devices tell of a change by themselves. After an act that says "done", one that told nothing is asked once. */
const TELLS_MS = 1_500;
/**
 * Of these a report from before the act can come after the device's yes, when two acts follow each other quickly. It is
 * held back, or a tile would jump back and the log would name a switch that nobody touched. Not of a lock or a blind:
 * "jammed" and "moving" are news.
 */
const SETTLES: readonly Ability[] = ['power', 'level', 'colour', 'white', 'target', 'mode'];
const LEAVE_MS = 10_000;
/** So many devices are left at once when the whole house goes. */
const LEAVE_AT_ONCE = 8;
/** What is kept could not be read or started with: it is tried again after 5 seconds, and then up to 5 minutes apart. */
const AGAIN_MS = 5_000;
const MOST_MS = 5 * 60_000;
/** An act that was given up ends at once. One that does not may still get there, and nothing overtakes it. */
const ENDS_MS = 300;
/** How often a device that is not listened to yet is asked whether it is there, and how long it may take to say so. */
export const UNHEARD_MS = 30_000;
const HERE_MS = 5_000;
/** The library ends its conversations first. What it has not ended by then goes with the program, or is never used again. */
const CLOSE_MS = 3_000;
/** Twice the hour that Matter lets a sleeping sensor be silent. */
const SLEEP_MS = 2 * 3_600_000;

export interface MatterOptions {
  dir: string;
  dialer: MatterDialer;
  secrets: SecretSide;
  clock: Clock;
  log: Logger;
  things: Things;
}

interface PartHere {
  thing: Thing;
  device: PairedDevice['id'];
  /**
   * Whether its bridge says that it does not reach it. What the bridge stores of it is no word of the thing then, and a
   * yes of the bridge is none either (R-537, point 8).
   */
  isCut: () => boolean;
  /** What it told last, to tell only what is new. */
  told: Map<Ability, string>;
  /** What an act makes of it, from when it is sent until the device says so itself. */
  asked: Map<Ability, Asked>;
  /** What was sent to it last, until that has ended: also after nobody waits for its answer any more. */
  sending: Promise<void> | null;
}
interface Asked {
  value: Value;
  /** It came before the device had told of the act before it: then "on" can be the "on" of the act before the last. */
  isQuick: boolean;
}
interface NodeHere {
  id: string;
  node: ClientNode;
  /** Null until it is known what it is: after a crash that is only when the device has spoken. */
  paired: Paired | null;
  parts: Map<string, PartHere>;
  /** The devices of a bridge that the bridge itself does not reach. */
  gone: Map<string, number>;
  /** The library listens to it: what it is, it has said, and it says each change. Nothing else makes its word fresh. */
  isLive: boolean;
  /** All of it was read a moment ago, as it was added. */
  isNew: boolean;
  /** When its word was last fresh. Null: nobody knows. */
  heardAt: number | null;
  reach: Reach['state'];
  since: number;
  /** Nobody has listened to it since it was last fresh, so what it told before is old. */
  isAwaited: boolean;
  /** Devices of it that an act or a reading has heard, or not, while the node itself is as `reach` says. */
  own: Map<string, Pick<Reach, 'state' | 'since'>>;
  /** What it is, or what it tells, has changed and is looked at in a moment. */
  isStale?: boolean;
  /** How often it has been another than it was. */
  turns: number;
  isDirty?: boolean;
  /** It will be asked whether it is there. */
  isMinded?: boolean;
  timers: Set<{ cancel(): void }>;
  off: () => void;
}
interface Sinks {
  tell: (s: State, by?: 'switch' | 'maker') => void;
  reach: (r: Reach) => void;
  paired: (p: Paired) => void;
  anew: () => void;
}

/** Speaks Matter as one more controller of a device that stays in the app it is in (R-461). */
export class MatterDriver implements HouseDriver {
  readonly name = 'matter';
  readonly abilities = ABILITIES.filter((a) => a !== 'camera' && a !== 'media');
  damaged: Described['damaged'];
  readonly #o: MatterOptions;
  readonly #nodes = new Map<string, NodeHere>();
  #sinks: Sinks | null = null;
  /** What is kept could not be read yet, or not be started with. */
  #isUnread = false;
  /** The next try, and how many there were. */
  #again: { cancel(): void } | null = null;
  #tries = 0;
  readonly #stop = new AbortController();
  #storage: MatterStorage | null = null;
  #opening: Promise<MatterStorage> | null = null;
  #controller: Promise<ServerNode> | null = null;
  /** Addings under way. While there is one the controller stays. */
  #adding = 0;
  /** The owner removed the last device while one was being added. */
  #isLeft = false;
  /** A whole-house removal also owns the time spent reopening and decommissioning. */
  #removingAll: Promise<number> | null = null;
  #forgetting: Promise<void> = Promise.resolve();
  /** Left, and that is not on the disk yet: whether each has answered. */
  readonly #left = new Map<string, boolean>();
  /** The name of our fabric in what a device announces. */
  #fabric: string | null = null;
  /** The addresses that a device gave, for the controller that runs now. */
  #given = new Given();
  /** Who begins a conversation when, for the controller that runs now. */
  #turns: Turns;

  constructor(o: MatterOptions) {
    this.#o = o;
    this.#turns = this.#newTurns();
    // Its log names addresses and codes, so nothing of it is kept.
    MatterLogger.level = 'fatal';
  }

  /** What cannot be read or started now is tried again, for as long as the program runs. */
  async start(): Promise<void> {
    try {
      const storage = await this.#stored();
      this.#stop.signal.throwIfAborted();
      if ('fabrics' in storage.space('controller').data) await this.#open();
      this.#wasRead();
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      this.#isUnread = true;
      const wait = Math.min(AGAIN_MS * 2 ** this.#tries, MOST_MS);
      this.#tries += 1;
      this.#again = this.#o.clock.setTimer(wait, () => {
        this.#again = null;
        void this.start().catch(() => undefined);
      });
      throw e;
    }
  }
  #wasRead(): void {
    if (this.#stop.signal.aborted) return;
    this.#again?.cancel();
    this.#again = null;
    this.#tries = 0;
    if (!this.#isUnread) return;
    this.#isUnread = false;
    this.#sinks?.anew();
  }

  /** What is kept, read once however many ask for it. */
  #stored(): Promise<MatterStorage> {
    if (this.#stop.signal.aborted) return Promise.reject(late());
    if (this.#storage !== null) return Promise.resolve(this.#storage);
    this.#opening ??= MatterStorage.open(this.#o, this.#stop.signal)
      .then(async (storage) => {
        if (this.#stop.signal.aborted) {
          await storage.drop();
          throw late();
        }
        const { things } = this.#o;
        // The forgetting that broke off had not come to these.
        if (storage.isErased) things.clear();
        const found = [things.found, storage.found];
        this.damaged = (['gone', 'copy'] as const).find((f) => found.includes(f));
        return (this.#storage = storage);
      })
      .finally(() => (this.#opening = null));
    return this.#opening;
  }

  /** The controller, made at the first adding: a house without a Matter device holds none. */
  #open(): Promise<ServerNode> {
    this.#controller ??= this.#start().then(
      (node) => (this.#wasRead(), node),
      (e: unknown) => {
        this.#controller = null;
        throw e;
      },
    );
    return this.#controller;
  }

  async #start(): Promise<ServerNode> {
    const storage = await this.#stored();
    this.#stop.signal.throwIfAborted();
    let made: ServerNode | null = null;
    try {
      return await this.#made(storage, (node) => (made = node));
    } catch (e) {
      for (const here of this.#nodes.values()) here.off();
      this.#nodes.clear();
      this.#fabric = null;
      await this.#ended(made);
      // What a half start made of it is written nowhere. The next one reads again what is kept.
      await storage.drop();
      this.#storage = null;
      throw e;
    }
  }
  async #made(storage: MatterStorage, isMade: (node: ServerNode) => void): Promise<ServerNode> {
    const env = new Environment('house');
    const crypto = new NodeJsStyleCrypto(nodeCrypto);
    env.set(Entropy, crypto);
    env.set(Crypto, crypto);
    const given = (this.#given = new Given());
    env.set(Network, new HouseNetwork(this.#o.dialer, given));
    const turns = (this.#turns = this.#newTurns());
    env.set(NetworkProfiles, new HouseProfiles(turns, (peer) => idOf(peer.address.nodeId)));
    const service = new StorageService(env);
    service.registerDriver({
      id: 'house',
      create: (namespace) => storage.space(namespace.namespace),
    });
    service.defaultDriver = 'house';
    env.set(StorageService, service);
    const node = await ServerNode.create(ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior), {
      environment: env,
      id: 'controller',
      commissioning: { enabled: false },
      controller: { adminFabricLabel: LABEL, ip: true, ble: false },
      network: { port: 0 },
    });
    isMade(node);
    given.from(node.env);
    const fabric = await (await node.env.load(FabricAuthority)).defaultFabric({ adminFabricLabel: LABEL });
    this.#fabric = fabric.globalId.toString(16).padStart(16, '0').toUpperCase();
    node.env.get(ChangeNotificationService).change.on((c) => {
      if (c.kind === 'update') this.#changed(c.endpoint, c.behavior.id);
      else if (c.kind === 'delete') this.#changed(c.endpoint, 'parts');
      else if (c.kind === 'event') this.#pressed(c.endpoint, c.behavior.id, c.event.name, c.payload);
    });
    node.peers.clusterInstalled(DescriptorClient).on((endpoint) => this.#changed(endpoint, 'descriptor'));
    await node.start();
    for (const peer of node.peers) if (peer.lifecycle.isCommissioned) this.#adopt(peer, storage);
    turns.open();
    return node;
  }
  /** What the owner used last comes first, then all else, and what sleeps at the end: it answers when it wakes. */
  #newTurns = (): Turns =>
    new Turns(this.#o.clock, (id) => {
      const here = this.#nodes.get(id);
      if (here === undefined) return null;
      return isSleeper(here) ? 1 : -this.#o.things.usedAt(id);
    });

  /** Also while it is not known of a device what it is, or whether it will be ours. */
  get isUnread(): boolean {
    return (
      this.#isUnread || this.#adding > 0 || [...this.#nodes.values()].some((here) => here.paired === null)
    );
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    this.#again?.cancel();
    this.#again = null;
    // Opening can already be writing a migration or completing an interrupted erase.
    await this.#opening?.catch(() => undefined);
    await this.#removingAll?.catch(() => undefined);
    const controller = await this.#controller?.catch(() => null);
    this.#controller = null;
    for (const here of this.#nodes.values()) here.off();
    this.#nodes.clear();
    await this.#ended(controller);
    await this.#storage?.close();
    this.#storage = null;
  }

  /** Nothing waits for a controller for ever: not the end of the program, and not the next adding. */
  async #ended(controller: ServerNode | null | undefined): Promise<void> {
    if (controller == null) return;
    await withDeadline(this.#o.clock, CLOSE_MS, controller.close(), late).catch((e: unknown) =>
      this.#o.log.error('house.close_failed', e),
    );
  }

  watch(...[tell, reach, paired, anew]: Parameters<HouseDriver['watch']>): () => void {
    this.#sinks = { tell, reach, paired, anew };
    return () => {
      this.#sinks = null;
    };
  }

  // Finding: it listens to what devices announce and asks none of them.

  find(signs: readonly Sign[]): Candidate[] {
    const found = new Map<string, Candidate>();
    for (const s of signs) {
      if (s.type !== 'matter' && s.type !== 'matter_new') continue;
      const key = `matter:${s.host}`;
      const before = found.get(key);
      const isNew = s.type === 'matter_new';
      const known = before?.known === true || (!isNew && this.#isOurs(s.name));
      // A device in pairing mode says more of itself than one that is only in other apps.
      if (before !== undefined && !isNew) {
        found.set(key, { ...before, known });
        continue;
      }
      const shown = isNew ? shownText(s.text['DN'] ?? '') : '';
      found.set(key, {
        ...{ key, sign: s.type, driver: this.name, shown, known, way: 'code' },
      });
    }
    return [...found.values()];
  }
  #isOurs = (instance: string): boolean =>
    this.#fabric !== null && instance.toUpperCase().startsWith(`${this.#fabric}-`);
  knows = (key: string): boolean => key.startsWith('matter:') && this.#fabric !== null;

  // Adding and removing.

  async pair(_: Candidate | null, proof: PairProof, signal: AbortSignal): Promise<Paired> {
    if (this.#removingAll !== null || this.#stop.signal.aborted) throw late();
    const code = 'code' in proof ? codeOf(proof.code) : null;
    if (code === null) throw new HouseError('wrong_code');
    this.#adding += 1;
    try {
      // One that could not be done to its end is finished before anything new is kept.
      await aborted(
        signal,
        this.#forgetting.catch(() => undefined),
      );
      return await this.#add(code, signal);
    } finally {
      this.#adding -= 1;
      // One that came to nothing leaves no key of ours behind either, in a house that is empty. One whose devices could
      // not be read or started is not empty, and keeps all that it has.
      if (this.#adding === 0 && this.#nodes.size === 0) {
        if (this.#isLeft) this.#forgetting = this.#forgetFabric();
        else if (this.#storage?.isKept === false) this.#forgetting = this.#unmade();
        await this.#forgetting.catch((e: unknown) => this.#o.log.error('house.forget_failed', e));
      }
      // Nobody waits for the answer any more. What came of it is seen in what is held now.
      if (signal.aborted && this.#adding === 0) this.#sinks?.anew();
    }
  }
  /** Ends the controller. What is kept is not touched. */
  async #ending(): Promise<void> {
    const controller = await this.#controller?.catch(() => null);
    this.#controller = null;
    this.#fabric = null;
    await this.#ended(controller);
  }
  async #unmade(): Promise<void> {
    await this.#ending();
    await this.#storage?.drop();
  }
  async #add(code: Code, signal: AbortSignal): Promise<Paired> {
    const controller = await this.#open();
    this.#storage?.needRoom(this.#adding);
    let node: ClientNode;
    let [isCodeRight, isMakerKnown] = [false, true];
    const adding = this.#given.adding(numberOf(code));
    try {
      node = await controller.peers.commission({
        ...{ ...code, abort: signal, timeout: Seconds(FIND_S), autoSubscribe: true },
        continueCommissioningAfterPase: () => (isCodeRight = true),
        // Whether the maker's certificate is a true one could only be asked on the internet. The house asks nobody, and
        // says so where a device is added.
        onAttestationFailure: (findings) => {
          isMakerKnown = !findings.some((f) => UNCHECKED.has(f.type));
          return findings.every((f) => f.level !== 'error');
        },
      });
    } catch (e) {
      this.#o.log.info('house.pair_failed', { reason: nameOf(e) });
      throw new HouseError(!isCodeRight && adding.isOutside() ? 'outside' : whyNot(e, isCodeRight));
    } finally {
      adding.end();
    }
    // The ids of devices that no key here reaches any more.
    if (this.#storage?.hasLost === true) this.#o.things.clear();
    const storage = await this.#stored();
    const here = this.#adopt(node, storage, true);
    const paired = (here.paired ??= this.#describe(here));
    try {
      await storage.keep();
    } catch (e) {
      this.#o.log.error('house.keep_failed', e);
      throw await this.#takenBack(here, e);
    }
    this.#tellAll(here);
    return isMakerKnown ? paired : { ...paired, unknownMaker: true };
  }
  /** The device has our key and it could not be kept here: so it is taken off again. Says what is to be told of that. */
  async #takenBack(here: NodeHere, why: unknown): Promise<Error> {
    const isOff = await this.#leave(here, new AbortController().signal).catch(() => false);
    here.off();
    this.#nodes.delete(here.id);
    this.#o.things.forget(here.id);
    if (!isOff) return new HouseError('still_listed');
    return why instanceof Error ? why : new Error('the key was not kept');
  }

  async unpair(ref: string, signal: AbortSignal, isLast = false): Promise<boolean> {
    // The start may have failed. Then nobody has looked yet at what there is.
    const isRead = await this.#reopened();
    const { things } = this.#o;
    const nodes = this.#nodesOf(ref);
    if (nodes.length === 0 && !this.#isLeaving(ref)) {
      if (!isRead && !isLast) throw new Error('what is kept of the devices cannot be read now');
      if (this.#nodes.size > 0 || !isLast) {
        for (const id of things.owners(ref)) if (id !== FABRIC) things.forget(id);
        throw new HouseError('not_known');
      }
      // What cannot be read may hold more than `xinud` knows of, and that goes only when all of it is to go.
      if (!isRead && this.#known().some((id) => !this.#isOf(id, ref)))
        throw new Error('there is more than can be read now');
      // The owner removes the last that he has, and it cannot be told so. Here nothing of it is left all the same.
      await (this.#forgetting = this.#forgetFabric());
      return false;
    }
    for (const [id, here] of nodes) {
      const answered = await this.#leave(here, signal);
      here.off();
      this.#nodes.delete(id);
      this.#left.set(id, answered);
    }
    // Until this is on the disk it has not gone, and whoever asks once more is told how it ended.
    const left = [...this.#left].filter(([id]) => this.#isOf(id, ref));
    if (this.#nodes.size === 0 && this.#adding === 0) await (this.#forgetting = this.#forgetFabric());
    else {
      await this.#storage?.flush();
      this.#isLeft = this.#nodes.size === 0;
    }
    for (const [id] of left) {
      things.forget(id);
      this.#left.delete(id);
    }
    return left.every(([, answered]) => answered);
  }
  /** Takes our controller off one device, and the device out of what is kept. False: it did not answer. Fails while it is still here. */
  async #leave(here: NodeHere, signal: AbortSignal): Promise<boolean> {
    try {
      const leave = this.#turns.hurry(here.id, () => here.node.decommission());
      await withDeadline(this.#o.clock, LEAVE_MS, aborted(signal, leave), late);
      return true;
    } catch {
      // The device does not answer. Our key for it goes all the same, so nothing here can reach it any more.
      await here.node.delete();
      return false;
    }
  }

  async forget(signal: AbortSignal): Promise<number> {
    // The caller may have timed out while commissioning still owns the controller.
    if (this.#adding > 0 || this.#removingAll !== null || this.#stop.signal.aborted) throw late();
    this.#removingAll = this.#forgetAll(signal);
    try {
      return await this.#removingAll;
    } finally {
      this.#removingAll = null;
    }
  }

  async #forgetAll(signal: AbortSignal): Promise<number> {
    await this.#forgetting.catch(() => undefined);
    // What cannot be read cannot be told so. It goes all the same.
    const isRead = await this.#reopened();
    let unanswered = isRead ? 0 : Math.max(1, this.#known().length);
    const all = [...this.#nodes.values()];
    for (let i = 0; i < all.length; i += LEAVE_AT_ONCE) {
      const answers = all.slice(i, i + LEAVE_AT_ONCE).map((h) => this.#leave(h, signal).catch(() => false));
      unanswered += (await Promise.all(answers)).filter((answered) => !answered).length;
    }
    for (const here of all) here.off();
    this.#nodes.clear();
    this.#left.clear();
    await (this.#forgetting = this.#forgetFabric());
    return unanswered;
  }

  /** What we speak to ourselves, by the ids that were given out: also what cannot be read now. */
  #known = (): string[] => this.#o.things.all.filter((id) => id !== FABRIC);
  /** Waits for a controller that is being made, and makes the one that a start has not. False: what is kept cannot be read. */
  async #reopened(): Promise<boolean> {
    try {
      const { isKept } = await this.#stored();
      if (this.#controller !== null || isKept) await this.#open();
      return true;
    } catch (e) {
      this.#o.log.error('house.driver_failed', e, { driver: this.name });
      return false;
    }
  }
  /** Also one that a start which failed has not brought back: its key is here. */
  holds = (ref: string): boolean =>
    this.#nodesOf(ref).length > 0 ||
    this.#isLeaving(ref) ||
    ((this.#controller === null || this.#isUnread) && this.#o.things.owners(ref).length > 0);
  #isLeaving = (ref: string): boolean => [...this.#left.keys()].some((id) => this.#isOf(id, ref));
  /** By the ids that were given out, not by what is known now: also one that has not spoken since a crash can be left. */
  #isOf(id: string, ref: string): boolean {
    const { things } = this.#o;
    return things.holds(FABRIC, ref) ? !things.isBridge(id) : things.holds(id, ref);
  }
  #nodesOf = (ref: string): [string, NodeHere][] => [...this.#nodes].filter(([id]) => this.#isOf(id, ref));
  /** With the last device our fabric is one of nobody: a new one is made at the next adding, and no key is kept. */
  async #forgetFabric(): Promise<void> {
    this.#isLeft = false;
    await this.#ending();
    await this.#opening?.catch(() => undefined);
    await this.#storage?.drop();
    // The next one who asks for it finds the mark of a forgetting that breaks off here, and finishes it.
    this.#storage = null;
    await MatterStorage.erase(this.#o);
    this.#o.things.clear();
    this.#wasRead();
  }

  paired = (): Paired[] => [...this.#nodes.values()].flatMap((n) => n.paired ?? []);

  // What a device is, tells and does.

  /** `isNew`: it was added right now, and read. What was there before a start is old until it has spoken again. */
  #adopt(node: ClientNode, storage: MatterStorage, isNew = false): NodeHere {
    const id = idOf(node.peerAddress?.nodeId ?? node.id);
    const network = node.eventsOf(NetworkClient);
    const alive = (): void => {
      if (here.isLive || isHeard(node)) this.#live(here);
    };
    const active = (isActive: boolean): void => (isActive ? this.#live(here) : this.#silent(here));
    network.subscriptionAlive.on(alive);
    network.subscriptionStatusChanged.on(active);
    const now = this.#o.clock.now();
    const here: NodeHere = {
      ...{ id, node, parts: new Map(), gone: new Map(), own: new Map(), paired: null },
      ...{ isLive: false, isNew, isAwaited: !isNew, turns: 0, timers: new Set() },
      ...{ reach: 'ok', since: now, heardAt: isNew ? now : (storage.heard.get(id) ?? null) },
      off: () => {
        network.subscriptionAlive.off(alive);
        network.subscriptionStatusChanged.off(active);
        for (const t of here.timers) t.cancel();
      },
    };
    this.#nodes.set(id, here);
    // Also when the program ends before the device has spoken by itself.
    if (isNew) storage.heard.set(id, now);
    if (isWhole(node)) here.paired = this.#describe(here);
    if (isHeard(node)) this.#live(here);
    else if (isNew) this.#mind(here);
    else {
      here.reach = isSleeper(here) ? 'sleeping' : 'no_answer';
      if (here.reach === 'sleeping') this.#waitFor(here);
    }
    return here;
  }

  /** Makes the parts of a node anew from what it says it is, with the ids that they have had. */
  #describe({ id, node, parts, gone }: NodeHere): Paired {
    const { things } = this.#o;
    const before = new Map(parts);
    const [wasGone, now] = [new Map(gone), this.#o.clock.now()];
    parts.clear();
    gone.clear();
    const device = (
      name: string,
      about: Endpoint,
      all: readonly Endpoint[],
      cluster: string,
    ): PairedDevice => {
      const views = all.map(viewOf);
      const says = aboutOf(viewOf(about).state(cluster));
      const deviceId = things.device(id, name);
      const found = thingsOf(views);
      const room = roomOf([viewOf(about), ...views]);
      const isCut = (): boolean => viewOf(about).state(cluster)?.['reachable'] === false;
      if (isCut()) gone.set(deviceId, wasGone.get(deviceId) ?? now);
      return {
        ...{ id: deviceId, kind: found[0]?.kind ?? 'other' },
        ...(says.maker === undefined ? {} : { maker: says.maker }),
        ...(says.model === undefined ? {} : { model: says.model }),
        ...(room === undefined ? {} : { room }),
        parts: found.map((thing, i) => {
          const part = things.part(id, `${name}/${thing.endpoints[0]?.number ?? 0}`);
          const was = before.get(part) ?? { told: new Map(), asked: new Map(), sending: null };
          parts.set(part, { ...was, thing, device: deviceId, isCut });
          return describePart(thing, part, says, found.length > 1 ? i + 1 : null);
        }),
      };
    };
    const all = [...node.endpoints].filter((e) => e !== (node as unknown as Endpoint));
    const bridge = all.find((e) => viewOf(e).types.includes(BRIDGE));
    const isPart = isWhole(node) ? {} : { isPart: true as const };
    if (bridge === undefined)
      return {
        ...isPart,
        link: { id: things.link(FABRIC), driver: this.name, kind: 'fabric', name: 'Matter' },
        devices: [device('0', node, all, 'basicInformation')],
      };
    const name = aboutOf(viewOf(node).state('basicInformation')).name;
    return {
      ...isPart,
      link: { id: things.link(id), driver: this.name, kind: 'bridge', name },
      devices: all
        .filter((e) => viewOf(e).types.includes(BRIDGED))
        .map((e) => {
          const says = viewOf(e).state('bridgedDeviceBasicInformation');
          const own = says?.['uniqueId'];
          const key = typeof own === 'string' && own !== '' ? own : String(e.number);
          return device(key, e, [e, ...below(e)], 'bridgedDeviceBasicInformation');
        }),
    };
  }

  /** Something of a node is another than it was. Reports come in bundles, so it is looked at once for each. */
  #changed(endpoint: Endpoint, cluster: string): void {
    const here = this.#hereOf(endpoint);
    if (here === undefined) return;
    if (here.isLive) this.#wasHeard(here);
    if (WHAT_IT_IS.has(cluster)) return this.#isOther(here);
    if (here.isDirty === true) return;
    here.isDirty = true;
    queueMicrotask(() => {
      here.isDirty = false;
      if (this.#nodes.has(here.id)) this.#tellAll(here);
    });
  }

  /**
   * Its endpoints are others now: something came or went behind a bridge. They arrive one by one, so it waits until all
   * that are listed are there. One that is not whole after that is told as what it is: a part (`isPart`).
   */
  #isOther(here: NodeHere): void {
    here.turns += 1;
    if (here.isStale === true) return;
    here.isStale = true;
    const look = (): void => {
      this.#redescribe(here);
      this.#tellAll(here);
    };
    this.#later(here, SETTLE_MS, () => {
      here.isStale = false;
      if (isWhole(here.node)) return look();
      const { turns } = here;
      this.#later(here, WHOLE_MS, () => {
        if (here.turns === turns) look();
      });
    });
  }

  #redescribe(here: NodeHere): void {
    const [before, gone] = [here.paired, new Map(here.gone)];
    const paired = (here.paired = this.#describe(here));
    // What can be reached again says anew how it is, also when that is what it said before.
    for (const p of here.parts.values()) if (gone.has(p.device) && !here.gone.has(p.device)) p.told.clear();
    if (JSON.stringify(paired) !== JSON.stringify(before)) this.#sinks?.paired(paired);
    for (const d of paired.devices)
      if (before === null || gone.has(d.id) !== here.gone.has(d.id))
        this.#sinks?.reach(this.#reachOf(here, d.id));
  }

  /** What it told before is told by nobody: only what it says while the library listens to it, or as it is added. */
  #tellAll(here: NodeHere): void {
    if (!here.isLive && !here.isNew) return;
    for (const [part, p] of here.parts) {
      if (p.isCut()) continue;
      for (const [ability, value] of Object.entries(toldBy(p.thing)) as [Ability, Value][]) {
        const text = JSON.stringify(value);
        if (p.told.get(ability) === text) continue;
        const asked = p.asked.get(ability);
        if (asked !== undefined && !isWhatWasAsked(ability, asked.value, value)) continue;
        if (asked?.isQuick === false) p.asked.delete(ability);
        p.told.set(ability, text);
        this.#sinks?.tell(this.#state(part, ability, value, 'told'));
      }
    }
  }
  #state = (part: string, ability: Ability, value: Value, source: State['source']): State => ({
    part,
    ability,
    value,
    at: this.#o.clock.now(),
    source,
  });

  /** A press of a button is over when it is told: it is no state, so it is told each time. */
  #pressed(endpoint: Endpoint, cluster: string, event: string, payload: unknown): void {
    if (cluster !== 'switch') return;
    const here = this.#hereOf(endpoint);
    // One from before is told when it listens again. Nobody presses it now.
    if (here?.isLive !== true) return;
    const part = [...here.parts].find(([, p]) => p.thing.endpoints.some((e) => e.number === endpoint.number));
    if (part === undefined) return;
    const press = pressOf(viewOf(endpoint), event, payload);
    if (press !== null) this.#sinks?.tell(this.#state(part[0], 'sensor', { press }, 'told'), 'switch');
  }

  #hereOf(endpoint: Endpoint): NodeHere | undefined {
    let e: Endpoint | undefined = endpoint;
    while (e !== undefined) {
      for (const here of this.#nodes.values()) if ((here.node as unknown as Endpoint) === e) return here;
      e = e.owner;
    }
    return undefined;
  }

  #reachOf(here: NodeHere, device: PairedDevice['id']): Reach {
    const own = here.own.get(device) ?? { state: here.reach, since: here.since };
    const goneAt = own.state === 'ok' ? here.gone.get(device) : undefined;
    const { state, since } = goneAt === undefined ? own : { state: 'no_answer' as const, since: goneAt };
    // The library notices late that a device is silent, and nobody knows how it was in between.
    const heardAt = here.isLive || here.isNew ? null : here.heardAt;
    const isAwaited = here.isAwaited && (state === 'ok' || state === 'sleeping');
    return {
      ...{ device, state, since },
      ...(heardAt === null ? {} : { heardAt }),
      ...(isAwaited ? { isAwaited } : {}),
    };
  }
  /** Changes how a node is reached, and tells it of each device for which that is another now. `isSaid`: of all. */
  #turn(here: NodeHere, change: () => void, isSaid = false): void {
    const all = (): Reach[] => (here.paired?.devices ?? []).map((d) => this.#reachOf(here, d.id));
    const before = all().map((r) => JSON.stringify(r));
    change();
    for (const [i, r] of all().entries())
      if (isSaid || JSON.stringify(r) !== before[i]) this.#sinks?.reach(r);
  }
  #put(here: NodeHere, state: Reach['state']): void {
    here.own.clear();
    if (here.reach === state) return;
    here.reach = state;
    here.since = this.#o.clock.now();
  }
  #wasHeard(here: NodeHere): void {
    here.heardAt = this.#o.clock.now();
    this.#storage?.heard.set(here.id, here.heardAt);
  }

  /** The library listens to it, and has just heard it. From the first time on all that it says is told anew. */
  #live(here: NodeHere): void {
    const isFirst = !here.isLive;
    here.isLive = true;
    here.isNew = false;
    this.#wasHeard(here);
    if (isFirst) {
      for (const p of here.parts.values()) p.told.clear();
      this.#tellAll(here);
    }
    this.#turn(here, () => {
      here.isAwaited = false;
      this.#put(here, 'ok');
    });
  }
  /**
   * An act or a reading has heard a device, or not. It says nothing of what else hangs on the same node: how that is, the
   * node says itself when the library listens to it.
   */
  #spoke(here: NodeHere, device: PairedDevice['id'], state: 'ok' | 'no_answer'): void {
    if (this.#reachOf(here, device).state === state) return;
    this.#turn(here, () => {
      if (here.reach === state) here.own.delete(device);
      else here.own.set(device, { state, since: this.#o.clock.now() });
    });
    if (state === 'ok') this.#mind(here);
  }

  /**
   * The library tells when a device that it listens to falls silent. Of one that is silent before it listens it tells
   * nothing, and it tries again after 15 seconds and up to an hour. So until it listens, one that counts as there is
   * asked whether it is; and as nobody tells what changes on it, what it said before is old by then.
   */
  #mind(here: NodeHere): void {
    if (here.isMinded === true || here.isLive) return;
    here.isMinded = true;
    const isThought = (): boolean =>
      here.reach === 'ok' || [...here.own.values()].some((o) => o.state === 'ok');
    const isDone = (): boolean => here.isLive || !isThought() || !this.#holds(here);
    this.#later(here, UNHEARD_MS, () => {
      here.isMinded = false;
      if (isDone()) return;
      void this.#isThere(here.node).then((isThere) => {
        if (isDone()) return;
        if (!isThere) return this.#silent(here);
        this.#turn(
          here,
          () => {
            here.isNew = false;
            here.isAwaited = true;
          },
          true,
        );
        this.#mind(here);
      });
    });
  }
  #holds = (here: NodeHere): boolean => this.#nodes.get(here.id) === here;
  async #isThere(node: ClientNode): Promise<boolean> {
    const stop = new AbortController();
    const root = Read.Attribute({
      endpoint: EndpointNumber(0),
      cluster: Descriptor,
      attributes: 'partsList',
    });
    const request: ClientRead = { ...Read(root), abort: stop.signal };
    const ask = async (): Promise<void> => {
      for await (const _ of node.interaction.read(request)) void _;
    };
    try {
      await withDeadline(this.#o.clock, HERE_MS, ask(), late);
      return true;
    } catch (e) {
      return isAnswer(e);
    } finally {
      stop.abort();
    }
  }

  /**
   * The device has missed its keep-alives. A sensor on a battery sleeps, and is given twice its own interval before it
   * counts as one that does not answer (rule 22).
   */
  #silent(here: NodeHere): void {
    const wasLive = here.isLive;
    here.isLive = false;
    here.isNew = false;
    if (!isSleeper(here)) return this.#lost(here);
    const wasAsleep = here.reach === 'sleeping';
    this.#turn(here, () => {
      if (!wasLive) here.isAwaited = true;
      this.#put(here, 'sleeping');
    });
    if (!wasAsleep) this.#waitFor(here);
  }
  #lost(here: NodeHere): void {
    this.#turn(here, () => {
      here.isAwaited = true;
      this.#put(here, 'no_answer');
    });
  }
  #waitFor(here: NodeHere): void {
    const at = here.since;
    this.#later(here, SLEEP_MS, () => {
      if (here.reach === 'sleeping' && here.since === at) this.#lost(here);
    });
  }
  #later(here: NodeHere, ms: number, fn: () => void): void {
    const timer = this.#o.clock.setTimer(ms, () => {
      here.timers.delete(timer);
      fn();
    });
    here.timers.add(timer);
  }

  #part(id: string): { here: NodeHere; part: PartHere } {
    for (const here of this.#nodes.values()) {
      const part = here.parts.get(id);
      if (part !== undefined) return { here, part };
    }
    throw new HouseError('not_known');
  }

  async act(
    id: string,
    ability: Ability,
    value: Value,
    { signal, quiet, isSigned = false }: { signal: AbortSignal; quiet?: boolean; isSigned?: boolean },
  ): Promise<ActResult> {
    const { here, part } = this.#part(id);
    const ended = (result: ActResult['result']): ActResult => ({ result, at: this.#o.clock.now() });
    // `xinud` has refused it already. Nothing that needs a signature leaves this program without one.
    if (!isSigned && classOf(part.thing.kind, ability, value, {}) === 'guarded') return ended('refused');
    const ask = askOf(part.thing, ability, value, quiet);
    if (ask === null) return ended('refused');
    const endpoint = [...here.node.endpoints].find((e) => e.number === ask.endpoint);
    if (endpoint === undefined) return ended('refused');
    const send = sendOf(endpoint, ask, signal);
    if (send === null) return ended('refused');
    // What was given up may still be on its way. Of two that contradict each other the later one has to come last.
    if (part.sending !== null)
      try {
        await withDeadline(this.#o.clock, ENDS_MS, part.sending, late);
      } catch {
        return ended('no_answer');
      }
    const asked = { value, isQuick: part.asked.has(ability) };
    // Of these a yes is the device's word that it is so. A valve, like a lock, says it itself when it has turned.
    const isSettled = SETTLES.includes(ability) && part.thing.kind !== 'valve';
    if (isSettled) part.asked.set(ability, asked);
    // What was held back for an act that came to nothing is told after all.
    const release = (): void => {
      if (part.asked.get(ability) !== asked) return;
      part.asked.delete(ability);
      this.#tellAll(here);
    };
    this.#o.things.used(here.id);
    const sent = this.#turns.hurry(here.id, send);
    const sending = sent
      .catch(() => undefined)
      .then(() => {
        const now = here.parts.get(id);
        if (now?.sending === sending) now.sending = null;
      });
    part.sending = sending;
    try {
      await aborted(signal, sent);
    } catch (e) {
      release();
      if (isAnswer(e)) return ended('refused');
      this.#spoke(here, part.device, 'no_answer');
      return ended('no_answer');
    }
    this.#spoke(here, part.device, 'ok');
    // The bridge has said yes, and says itself that this thing does not hear it.
    if (part.isCut()) {
      release();
      return ended('no_answer');
    }
    // `xinud` takes the yes for the state. So what was told before it is no news any more, and the same again is.
    part.told.delete(ability);
    // What is kept of a device that nobody listens to is no word of now.
    const isThere = (): boolean => {
      if (!here.isLive) return false;
      const told = toldBy(part.thing)[ability];
      return told !== undefined && isWhatWasAsked(ability, value, told);
    };
    if (!isSettled && isThere()) return ended('confirmed');
    // The device has said yes and not yet what it is now. One that never says it is asked, once; and so is one after
    // quick taps, for a switch on the wall that came between two of its reports can be missing in both.
    this.#later(here, TELLS_MS, () => {
      const last = part.asked.get(ability);
      // A newer act on it waits for itself.
      if (last !== undefined && last !== asked) return;
      part.asked.delete(ability);
      if (asked.isQuick || !isThere()) void this.#look(here, part, ability).catch(() => undefined);
    });
    // Of what turns or drives a yes is not enough: it says itself that it is there, or nobody does.
    return ended(isSettled ? 'confirmed' : 'sent');
  }

  /**
   * Asks a device what it is, and tells it also when it is what it told before: an act may have been believed. A newer
   * act on it makes the answer an old one. Of what a bridge does not reach it answers from its memory: that is told to
   * nobody.
   */
  async #look(here: NodeHere, part: PartHere, only?: Ability): Promise<State[]> {
    const id = [...here.parts].find(([, p]) => p === part)?.[0];
    const all = part.thing.endpoints.map((e) => Read.Attribute({ endpoint: EndpointNumber(e.number) }));
    // The state of the node follows by itself what is read.
    const request: ClientRead = { ...Read(...all), includeKnownVersions: true };
    for await (const _ of here.node.interaction.read(request)) void _;
    this.#spoke(here, part.device, 'ok');
    if (id === undefined || part.isCut()) return [];
    const states = (Object.entries(toldBy(part.thing)) as [Ability, Value][]).map(([ability, value]) => {
      part.told.set(ability, JSON.stringify(value));
      return this.#state(id, ability, value, 'read');
    });
    if (only !== undefined)
      for (const s of states) if (s.ability === only && !part.asked.has(only)) this.#sinks?.tell(s);
    return states;
  }

  async read(id: string, signal: AbortSignal): Promise<State[]> {
    const { here, part } = this.#part(id);
    let states: State[];
    try {
      states = await aborted(
        signal,
        this.#turns.hurry(here.id, () => this.#look(here, part)),
      );
    } catch (e) {
      if (!isAnswer(e)) this.#spoke(here, part.device, 'no_answer');
      throw new HouseError('no_answer');
    }
    // The bridge is well, and what is behind it is not.
    if (part.isCut()) throw new HouseError('no_answer');
    return states;
  }

  /**
   * What every part told last, for `xinud` to set its rows after a start. Of a device that nobody listens to it is what was
   * kept, with the time at which that device was last heard. Where nobody knows that time, it is told by nobody.
   */
  states(): State[] {
    return [...this.#nodes.values()].flatMap((here) => {
      const isFresh = here.isLive || here.isNew;
      const at = here.isLive ? this.#o.clock.now() : here.heardAt;
      if (at === null) return [];
      return [...here.parts].flatMap(([id, p]) =>
        (p.isCut() ? [] : (Object.entries(toldBy(p.thing)) as [Ability, Value][])).map(([a, v]): State => ({
          ...{ ...this.#state(id, a, v, here.isNew ? 'read' : 'told'), at },
          ...(isFresh ? {} : { isOld: true }),
        })),
      );
    });
  }
  reaches = (): Reach[] =>
    [...this.#nodes.values()].flatMap((h) => (h.paired?.devices ?? []).map((d) => this.#reachOf(h, d.id)));
}

/** How an act goes out. Null: the device has no such command, so there is nothing to send and nothing that it could say yes to. */
function sendOf(endpoint: Endpoint, ask: Ask, signal: AbortSignal): (() => Promise<void>) | null {
  if ('write' in ask) return () => endpoint.setStateOf(ask.cluster, ask.write as never);
  const type = endpoint.behaviors.supported[ask.cluster];
  if (type === undefined || !endpoint.behaviors.elementsOf(type).commands.has(ask.command)) return null;
  // With the signal the library stops sending it as well: what nobody waits for any more goes out no more.
  const run = async (agent: Agent): Promise<void> => {
    const commands = agent.get(type) as unknown as Record<string, (args?: object) => Promise<unknown>>;
    await commands[ask.command]?.(ask.args);
  };
  return async () => endpoint.act('house.act', run, { abort: signal });
}

const idOf = (node: bigint | string): string => `matter:${String(node)}`;
/** Nothing but sensors on a battery. Several of them in one device have one battery, and one of them tells it. */
function isSleeper(here: NodeHere): boolean {
  const parts = [...here.parts.values()];
  const onBattery = new Set(
    parts.filter((p) => p.thing.endpoints.some((e) => battery(e))).map((p) => p.device),
  );
  return parts.length > 0 && parts.every((p) => p.thing.kind === 'sensor' && onBattery.has(p.device));
}

/** The library listens to it, and so notices its silence. */
const isHeard = (node: ClientNode): boolean =>
  node.lifecycle.connectionState === NodeConnectionState.Connected;
const battery = (e: View): boolean => typeof e.state('powerSource')?.['batPercentRemaining'] === 'number';

const viewOf = (e: Endpoint): View => ({
  number: e.number,
  get types() {
    const list = e.maybeStateOf('descriptor')?.['deviceTypeList'] as { deviceType: number }[] | undefined;
    return (list ?? []).map((t) => Number(t.deviceType));
  },
  state: (cluster) => e.maybeStateOf(cluster),
});
/** Whether all is there of what it says that it has. The root lists every endpoint, also those behind a bridge. */
function isWhole(node: ClientNode): boolean {
  const listed = viewOf(node).state('descriptor')?.['partsList'];
  if (!Array.isArray(listed) || listed.length === 0) return false;
  const there = new Set(
    [...node.endpoints].filter((e) => viewOf(e).types.length > 0).map((e) => Number(e.number)),
  );
  return listed.every((n) => there.has(Number(n)));
}
const below = (e: Endpoint): Endpoint[] => [...e.parts].flatMap((p) => [p, ...below(p)]);

/** A code as it is printed: eleven digits with their check digit, or the text of the square. Null for anything else. */
interface Code {
  passcode: number;
  discriminator?: number;
  /** The four bits of it that the digits have. matter.js reads them and then asks every device that waits to be added. */
  shortDiscriminator?: number;
  vendorId?: VendorId;
  productId?: number;
}
const numberOf = ({ discriminator, shortDiscriminator = 0 }: Code): Numbered =>
  discriminator === undefined ? { shortDiscriminator } : { longDiscriminator: discriminator };
function codeOf(given: string): Code | null {
  const text = given.trim();
  try {
    if (/^MT:/i.test(text)) {
      const [one] = QrPairingCodeCodec.decode(text.toUpperCase());
      return one === undefined ? null : { passcode: one.passcode, discriminator: one.discriminator };
    }
    const digits = text.replace(/[\s.-]/g, '');
    if (!/^\d{11}(\d{10})?$/.test(digits)) return null;
    const { passcode, shortDiscriminator, vendorId, productId } = ManualPairingCodeCodec.decode(digits);
    if (shortDiscriminator === undefined) return null;
    return {
      ...{ passcode, shortDiscriminator },
      ...(vendorId === undefined || productId === undefined ? {} : { vendorId, productId }),
    };
  } catch {
    return null;
  }
}

/** All the errors that one is made of. matter.js wraps the one that matters. */
function* causes(e: unknown): Generator<Error> {
  if (!(e instanceof Error)) return;
  yield e;
  yield* causes(e.cause);
  for (const inner of (e as { errors?: unknown[] }).errors ?? []) yield* causes(inner);
}
const nameOf = (e: unknown): string => [...causes(e)].map((c) => c.constructor.name).join('<') || 'unknown';

/**
 * A code is wrong when each device that was asked said so. Where one did not come to an answer, or none was found, the
 * time ran out: that can be an old code as well as a slow device, and nobody here knows which.
 */
function whyNot(e: unknown, isCodeRight: boolean): 'wrong_code' | 'no_room' | 'no_answer' {
  const has = (x: unknown, kind: new (...a: never[]) => Error): boolean =>
    [...causes(x)].some((c) => c instanceof kind);
  if (isCodeRight) return has(e, MaximumCommissionedFabricsReachedError) ? 'no_room' : 'no_answer';
  const asked = (e as { errors?: unknown[] }).errors ?? [e];
  return asked.length > 0 && asked.every((x) => has(x, PasscodeMismatchError)) ? 'wrong_code' : 'no_answer';
}
/** The device has spoken, and said no. */
const isAnswer = (e: unknown): boolean => [...causes(e)].some((c) => c instanceof StatusResponseError);

const late = (): Error => new HouseError('no_answer');
