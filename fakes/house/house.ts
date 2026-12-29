import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { MemoryStorageDriver, type SupportedStorageTypes, fromJson, toJson } from '@matter/general';
import type { Endpoint } from '@matter/node';
import { BridgedDeviceBasicInformationServer } from '@matter/node/behaviors/bridged-device-basic-information';
import { DoorLockServer } from '@matter/node/behaviors/door-lock';
import { FixedLabelServer } from '@matter/node/behaviors/fixed-label';
import { OnOffServer } from '@matter/node/behaviors/on-off';
import { DimmableLightDevice } from '@matter/node/devices/dimmable-light';
import { DoorLockDevice } from '@matter/node/devices/door-lock';
import { OnOffLightDevice } from '@matter/node/devices/on-off-light';
import { WaterValveDevice } from '@matter/node/devices/water-valve';
import { AggregatorEndpoint } from '@matter/node/endpoints/aggregator';
import { BridgedNodeEndpoint } from '@matter/node/endpoints/bridged-node';
import { type Announcer, announcer } from './announce.ts';
import { type Hub, openHub } from './hub.ts';
import { MatterDevice, type Memory, quietMatter } from './matter.ts';

/** A lamp that says yes and does nothing. */
class LyingOnOff extends OnOffServer {
  override on(): void {}
  override off(): void {}
}

/** What a lock does when it is told to move. `sticks`: the bolt jams. `stays`: it says yes, and nothing follows. */
export const LOCK_WAYS = ['locks', 'sticks', 'stays'] as const;
export type LockWay = (typeof LOCK_WAYS)[number];
/** The bolt of a lock that does as it is told, or as `way` says. */
const boltOf = (way: () => LockWay) =>
  class Bolt extends DoorLockServer {
    override async lockDoor(request: Parameters<DoorLockServer['lockDoor']>[0]): Promise<void> {
      if (way() === 'locks') await super.lockDoor(request);
      if (way() === 'sticks') this.state.lockState = 0;
    }
    override async unlockDoor(request: Parameters<DoorLockServer['unlockDoor']>[0]): Promise<void> {
      if (way() === 'locks') await super.unlockDoor(request);
      if (way() === 'sticks') this.state.lockState = 0;
    }
  };
const DOOR = { lockType: 0, actuatorEnabled: true, operatingMode: 0 };
export interface SimulatedLock extends MatterDevice {
  way: LockWay;
  /** Somebody at the door, with a key. */
  opens(): Promise<void>;
}

export interface SimulatedHouse {
  readonly hub: Hub;
  readonly devices: MatterDevice[];
  /** Everything that announces itself and is no simulated device. */
  readonly others: Announcer;
  /** `at`: the only address that it gives, for a home that a test plays. `beside`: one that it gives beside the one here. */
  lamp(
    name: string,
    o?: { delayMs?: number; lies?: boolean; dims?: boolean; at?: string; beside?: string },
  ): Promise<MatterDevice>;
  /** A lock on a door. It is open at first. */
  lock(name: string): Promise<SimulatedLock>;
  /** A device that is made up by hand and not started yet. */
  /** `tellsEveryS`: how long it is silent at most when nothing changes. */
  device(
    name: string,
    o?: { delayMs?: number; maker?: string; tellsEveryS?: number; at?: string; beside?: string },
  ): Promise<MatterDevice>;
  /** A bridge with lamps behind it, each in a room that the bridge knows. */
  bridge(name: string, children: number, rooms?: readonly string[]): Promise<MatterDevice>;
  addChild(bridge: MatterDevice, nth: number, room?: string): Promise<Endpoint>;
  /**
   * A lock behind a bridge, `door` of its endpoint `doorChild`. The bridge says yes for it, and no bolt moves: it is what
   * a bridge does that remembers a lock which it cannot reach.
   */
  addLock(bridge: MatterDevice, name: string): Promise<void>;
  /** A valve for water. It is shut at first. */
  valve(name: string): Promise<MatterDevice>;
  close(): Promise<void>;
}

type Kept = Record<string, Record<string, SupportedStorageTypes>>;
function kept(path: string | undefined): Record<string, Kept> {
  if (path === undefined || !existsSync(path)) return {};
  const read: unknown = fromJson(readFileSync(path, 'utf8'));
  return read as Record<string, Kept>;
}
function memoryOf(k: Kept = {}): Memory {
  const memory: Memory = new Map<string, MemoryStorageDriver>();
  for (const [name, data] of Object.entries(k)) {
    const space = new MemoryStorageDriver(data as never);
    space.initialize();
    memory.set(name, space);
  }
  return memory;
}

/**
 * A house on the loopback interface (rule 105). Every device of it is a program here and none is a thing. `keep`: the file
 * in which its devices remember over a restart of the house who has added them.
 */
export async function simulatedHouse({ keep }: { keep?: string } = {}): Promise<SimulatedHouse> {
  quietMatter();
  const before = kept(keep);
  const hub = await openHub();
  const devices: MatterDevice[] = [];
  const others = announcer(hub);
  let count = 0;
  let closed: Promise<void> | null = null;
  const device: SimulatedHouse['device'] = async (name, o = {}) => {
    // Counted before it is made: two that are made at once are two, with a code of its own each.
    const nth = ++count;
    const made = await MatterDevice.make(hub, nth, { name, ...o, memory: memoryOf(before[nth]) });
    devices[nth - 1] = made;
    return made;
  };
  const addChild: SimulatedHouse['addChild'] = async (bridge, nth, room) => {
    const child = await bridge.add(
      BridgedNodeEndpoint.with(BridgedDeviceBasicInformationServer, FixedLabelServer),
      `child${nth}`,
      {
        bridgedDeviceBasicInformation: {
          ...{ nodeLabel: `Lamp ${nth}`, uniqueId: `child-${nth}`, reachable: true },
          ...{ vendorName: 'Example', productName: 'Bridged lamp' },
        },
        fixedLabel: { labelList: room === undefined ? [] : [{ label: 'room', value: room }] },
      },
      bridge.endpoint('aggregator'),
    );
    await bridge.add(DimmableLightDevice, `lamp${nth}`, {}, child);
    return child;
  };
  return {
    ...{ hub, devices, others, device, addChild },
    async lamp(name, { lies = false, dims = true, ...o } = {}) {
      const made = await device(name, o);
      await made.add(
        lies ? OnOffLightDevice.with(LyingOnOff) : dims ? DimmableLightDevice : OnOffLightDevice,
        'main',
      );
      await made.node.start();
      return made;
    },
    async lock(name) {
      const made = await device(name);
      const door: Pick<SimulatedLock, 'way' | 'opens'> = {
        way: 'locks',
        opens: () => made.set('doorLock', { lockState: 2 }),
      };
      const lock = Object.assign(made, door);
      const bolt = boltOf(() => lock.way);
      await made.add(DoorLockDevice.with(bolt), 'main', { doorLock: { ...DOOR, lockState: 2 } });
      await made.node.start();
      return lock;
    },
    async addLock(bridge, name) {
      const child = await bridge.add(
        BridgedNodeEndpoint.with(BridgedDeviceBasicInformationServer),
        'doorChild',
        { bridgedDeviceBasicInformation: { nodeLabel: name, uniqueId: 'door', reachable: true } },
        bridge.endpoint('aggregator'),
      );
      const bolt = boltOf(() => 'stays');
      await bridge.add(DoorLockDevice.with(bolt), 'door', { doorLock: { ...DOOR, lockState: 1 } }, child);
    },
    async valve(name) {
      const made = await device(name);
      await made.add(WaterValveDevice, 'main', {
        valveConfigurationAndControl: { currentState: 0, targetState: 0 },
      });
      await made.node.start();
      return made;
    },
    async bridge(name, children, rooms = []) {
      const made = await device(name);
      await made.add(AggregatorEndpoint, 'aggregator');
      for (let i = 1; i <= children; i++) await addChild(made, i, rooms[(i - 1) % Math.max(rooms.length, 1)]);
      await made.node.start();
      return made;
    },
    close: () => (closed ??= end()),
  };

  async function end(): Promise<void> {
    try {
      await Promise.all(devices.map((d) => d.close()));
      const all = devices.map((d, i) => [
        String(i + 1),
        Object.fromEntries([...d.memory].map(([name, space]) => [name, space.data])),
      ]);
      if (keep !== undefined)
        writeFileSync(keep, toJson(Object.fromEntries(all) as SupportedStorageTypes), { mode: 0o600 });
    } finally {
      // Also when a device does not end well: a socket that stays open keeps its program from ending.
      await others.close();
      await hub.close();
    }
  }
}
