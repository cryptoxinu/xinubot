import * as nodeCrypto from 'node:crypto';
import {
  Crypto,
  Entropy,
  Environment,
  Logger,
  MemoryStorageDriver,
  Network,
  NodeJsStyleCrypto,
  Seconds,
  StorageService,
} from '@matter/general';
import { Endpoint, type EndpointType, ServerNode } from '@matter/node';
import { DeviceCommissioner } from '@matter/protocol';
import { ManualPairingCodeCodec } from '@matter/types';
import type { Hub } from './hub.ts';
import { DeviceNetwork, type Manners } from './net.ts';

/** So many values has the part of a device's number that is in its eleven digits. */
const SHORT_NUMBERS = 16;

export type Memory = Map<string, MemoryStorageDriver>;

/** A device of the library's own simulator, with the two things that matter about it: what it is and how it answers. */
export class MatterDevice {
  readonly name: string;
  readonly manners: Manners;
  readonly node: ServerNode;
  readonly host: string;
  /** What it has in its own memory: who controls it, and what it is set to. */
  readonly memory: Memory;
  readonly #children = new Map<string, Endpoint>();
  readonly #nth: number;

  private constructor(o: {
    name: string;
    nth: number;
    manners: Manners;
    node: ServerNode;
    host: string;
    memory: Memory;
  }) {
    this.name = o.name;
    this.#nth = o.nth;
    this.manners = o.manners;
    this.node = o.node;
    this.host = o.host;
    this.memory = o.memory;
  }

  static async make(
    hub: Hub,
    nth: number,
    o: {
      name: string;
      maker?: string;
      delayMs?: number;
      tellsEveryS?: number;
      memory?: Memory;
      at?: string;
      beside?: string;
    },
  ): Promise<MatterDevice> {
    const hex = nth.toString(16).padStart(4, '0');
    const mac = `02:00:00:00:${hex.slice(0, 2)}:${hex.slice(2)}`;
    const manners: Manners = {
      ...{ isOff: false, delayMs: o.delayMs ?? 0, received: 0, sent: 0 },
      ...(o.at === undefined ? {} : { at: o.at }),
      ...(o.beside === undefined ? {} : { beside: o.beside }),
    };
    const env = new Environment(`device-${nth}`);
    const crypto = new NodeJsStyleCrypto(nodeCrypto);
    env.set(Entropy, crypto);
    env.set(Crypto, crypto);
    env.set(Network, new DeviceNetwork(hub, mac, manners));
    const service = new StorageService(env);
    const spaces: Memory = o.memory ?? new Map<string, MemoryStorageDriver>();
    service.registerDriver({
      id: 'memory',
      create({ namespace }) {
        const space = spaces.get(namespace) ?? MemoryStorageDriver.create();
        spaces.set(namespace, space);
        return space;
      },
    });
    service.defaultDriver = 'memory';
    env.set(StorageService, service);
    const node = await ServerNode.create({
      ...{ environment: env, id: `device-${nth}` },
      network: {
        ...{ port: 0, ipv4: true },
        ...(o.tellsEveryS === undefined
          ? {}
          : {
              subscriptionOptions: {
                maxInterval: Seconds(o.tellsEveryS),
                minInterval: Seconds(1),
                randomizationWindow: Seconds(1),
              },
            }),
      },
      commissioning: { passcode: 20_202_021 + nth, discriminator: (0x100 * (nth % 16) + nth) % 4096 },
      basicInformation: {
        ...{ vendorName: o.maker ?? 'Example', vendorId: 0xfff1 as never },
        ...{ productName: o.name, productId: 0x8000, nodeLabel: o.name },
        ...{ serialNumber: `S${nth}`, uniqueId: `u${nth}` },
      },
    });
    return new MatterDevice({
      ...{ name: o.name, nth },
      manners,
      node,
      ...{ host: `${mac.replaceAll(':', '').toUpperCase()}0000`, memory: spaces },
    });
  }

  async add(type: EndpointType, id: string, state: object = {}, under?: Endpoint): Promise<Endpoint> {
    const endpoint = new Endpoint(type as never, { id, ...state }) as unknown as Endpoint;
    await (under ?? this.node).add(endpoint);
    this.#children.set(id, endpoint);
    return endpoint;
  }
  endpoint(id = 'main'): Endpoint {
    const found = this.#children.get(id);
    if (found === undefined) throw new Error(`the device has no endpoint ${id}`);
    return found;
  }
  /** Changes it by hand, as a switch on the wall or the maker's app does. */
  set(cluster: string, values: Record<string, unknown>, id = 'main'): Promise<void> {
    return this.endpoint(id).setStateOf(cluster, values as never);
  }
  is(cluster: string, id = 'main'): Readonly<Record<string, unknown>> {
    return this.endpoint(id).stateOf(cluster);
  }
  /** The eleven digits on its label. They tell sixteen devices apart, so a later one of the house has only its square. */
  get code(): string {
    if (this.#nth > SHORT_NUMBERS) throw new Error('eleven digits would name two devices: use its square');
    return this.node.state.commissioning.pairingCodes.manualPairingCode;
  }
  /** Eleven digits that name this device and carry the secret of another: what it refuses itself. */
  codeWith(other: MatterDevice): string {
    const { discriminator } = this.node.state.commissioning;
    return ManualPairingCodeCodec.encode({
      discriminator,
      passcode: other.node.state.commissioning.passcode,
    });
  }
  get square(): string {
    return this.node.state.commissioning.pairingCodes.qrPairingCode;
  }
  /**
   * The home app that has it opens it for one more, as iOS does by itself at the end of its own pages. The code is the one of
   * this new window, in the form in which the system gives it to an app.
   */
  async opensForOneMore(): Promise<string> {
    await this.node.env.get(DeviceCommissioner).allowBasicCommissioning();
    return this.square;
  }
  get controllers(): number {
    return Object.keys(this.node.state.commissioning.fabrics).length;
  }
  close = (): Promise<void> => this.node.close();
}

export function quietMatter(): void {
  Logger.level = 'fatal';
}
