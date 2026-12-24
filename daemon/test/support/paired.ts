import type { DeviceKind } from '@xinu/proto';
import type { TestContext } from 'node:test';
import { type FakeGateway, type GatewayOptions, fakeGateway } from './fake-gateway.ts';
import { ScriptedClients, type ScriptedDevice } from './scripted-client.ts';

export interface Paired {
  g: FakeGateway;
  clients: ScriptedClients;
  /** Pairs one more device: a Mac through its own offer, any other with a code. */
  add: (kind: DeviceKind) => Promise<ScriptedDevice>;
  phone: ScriptedDevice;
}

/** A daemon and a phone that is paired with it. */
export async function paired(t: TestContext, o: GatewayOptions & { seed?: number } = {}): Promise<Paired> {
  const g = await fakeGateway(t, o);
  const clients = new ScriptedClients(t, g, o.seed);
  const add = async (kind: DeviceKind): Promise<ScriptedDevice> => {
    const device = clients.device(kind);
    if (kind === 'mac') {
      const offer = device.offer({ approve: true });
      await p.phone.enrol(offer);
      device.daemonPub = g.identity.publicKey;
      await device.wait();
      // Its first request makes its approval key active.
      await device.call('GET', '/inbox');
      return device;
    }
    return device.pair(g.host.port('pairing').begin().qr);
  };
  const p = { g, clients, add } as Paired;
  p.phone = await add('phone');
  return p;
}
