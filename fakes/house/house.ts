import type { Endpoint } from '@matter/node';
import { BridgedDeviceBasicInformationServer } from '@matter/node/behaviors/bridged-device-basic-information';
import { FixedLabelServer } from '@matter/node/behaviors/fixed-label';
import { OnOffServer } from '@matter/node/behaviors/on-off';
import { DimmableLightDevice } from '@matter/node/devices/dimmable-light';
import { OnOffLightDevice } from '@matter/node/devices/on-off-light';
import { AggregatorEndpoint } from '@matter/node/endpoints/aggregator';
import { BridgedNodeEndpoint } from '@matter/node/endpoints/bridged-node';
import { type Announcer, announcer } from './announce.ts';
import { type Hub, openHub } from './hub.ts';
import { MatterDevice, quietMatter } from './matter.ts';

/** A lamp that says yes and does nothing. */
class LyingOnOff extends OnOffServer {
  override on(): void {}
  override off(): void {}
}

export interface SimulatedHouse {
  readonly hub: Hub;
  readonly devices: MatterDevice[];
  /** Everything that announces itself and is no simulated device. */
  readonly others: Announcer;
  lamp(name: string, o?: { delayMs?: number; lies?: boolean; dims?: boolean }): Promise<MatterDevice>;
  /** A device that is made up by hand and not started yet. */
  device(name: string, o?: { delayMs?: number; maker?: string }): Promise<MatterDevice>;
  /** A bridge with lamps behind it, each in a room that the bridge knows. */
  bridge(name: string, children: number, rooms?: readonly string[]): Promise<MatterDevice>;
  addChild(bridge: MatterDevice, nth: number, room?: string): Promise<Endpoint>;
  close(): Promise<void>;
}

/** A house on the loopback interface (rule 105). Every device of it is a program here and none is a thing. */
export async function simulatedHouse(): Promise<SimulatedHouse> {
  quietMatter();
  const hub = await openHub();
  const devices: MatterDevice[] = [];
  const others = announcer(hub);
  const device: SimulatedHouse['device'] = async (name, o = {}) => {
    const made = await MatterDevice.make(hub, devices.length + 1, { name, ...o });
    devices.push(made);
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
    async lamp(name, { delayMs = 0, lies = false, dims = true } = {}) {
      const made = await device(name, { delayMs });
      await made.add(
        lies ? OnOffLightDevice.with(LyingOnOff) : dims ? DimmableLightDevice : OnOffLightDevice,
        'main',
      );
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
    async close() {
      await Promise.all(devices.map((d) => d.close()));
      await others.close();
      await hub.close();
    },
  };
}
