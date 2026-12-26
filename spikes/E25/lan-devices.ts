import * as nodeCrypto from 'node:crypto';
import { createInterface } from 'node:readline';
import {
  Crypto,
  Entropy,
  Environment,
  Logger,
  MemoryStorageDriver,
  Network,
  type NetworkInterfaceDetails,
  NodeJsStyleCrypto,
  StorageService,
} from '@matter/general';
import { Endpoint, ServerNode } from '@matter/node';
import { OnOffLightDevice } from '@matter/node/devices/on-off-light';
import { Given } from '../../daemon/src/house/local/matter/given.ts';
import { HouseNetwork } from '../../daemon/src/house/local/matter/network.ts';
import { homeDialer } from '../../daemon/src/house/local/home-dialer.ts';
import { placeHere } from './place.ts';

// Simulated lamps on the real interface of this computer, for one that runs beside them. A line "<n>" on the input makes
// them; each prints its code. They are programs and no things, and nobody else's device is spoken to.
Logger.level = 'fatal';
const families = (process.argv[2] ?? '4,6').split(',').map(Number) as (4 | 6)[];
const place = placeHere(undefined, families);
const dialer = homeDialer({
  ...{ place, home: () => place, clock: { elapsed: () => performance.now() } },
  log: { info: () => undefined, error: () => undefined },
  broken: (e) => console.error(e),
});

class LampNetwork extends HouseNetwork {
  readonly #mac: string;
  constructor(mac: string) {
    super(dialer, new Given());
    this.#mac = mac;
  }
  override getIpMac(): NetworkInterfaceDetails {
    const is = super.getIpMac();
    // An announcement holds the address without the interface, which means nothing to another computer.
    return { ...is, mac: this.#mac, ipV6: is.ipV6.map((a) => a.split('%')[0] ?? a) };
  }
}

const nodes: ServerNode[] = [];
async function lamp(nth: number): Promise<void> {
  const env = new Environment(`lamp-${nth}`);
  const crypto = new NodeJsStyleCrypto(nodeCrypto);
  env.set(Entropy, crypto);
  env.set(Crypto, crypto);
  env.set(Network, new LampNetwork(`02:00:00:00:00:${nth.toString(16).padStart(2, '0')}`));
  const service = new StorageService(env);
  service.registerDriver({ id: 'memory', create: () => MemoryStorageDriver.create() });
  service.defaultDriver = 'memory';
  env.set(StorageService, service);
  const node = await ServerNode.create({
    ...{ environment: env, id: `lamp-${nth}` },
    network: { port: 0, ipv4: families.includes(4) },
    commissioning: { passcode: 20_202_021 + nth, discriminator: 0x100 * nth + nth },
    basicInformation: {
      ...{ vendorName: 'Example', vendorId: 0xfff1 as never, productName: `Lamp ${nth}`, productId: 0x8000 },
      ...{ nodeLabel: `Lamp ${nth}`, serialNumber: `S${nth}`, uniqueId: `u${nth}` },
    },
  });
  await node.add(new Endpoint(OnOffLightDevice, { id: 'main' }));
  await node.start();
  nodes.push(node);
  console.log(JSON.stringify({ code: node.state.commissioning.pairingCodes.qrPairingCode }));
}
for await (const line of createInterface(process.stdin)) for (let i = 1; i <= Number(line); i++) await lamp(i);
await Promise.race([Promise.all(nodes.map((n) => n.close())), new Promise((r) => setTimeout(r, 5_000))]);
process.exit(0);
