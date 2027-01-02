import { createSocket } from 'node:dgram';
import { JOIN, LEAVE, withSender } from '../../daemon/src/house/local/hub.ts';

/** What a member of a group hears, with who said it. */
export type Heard = (data: Uint8Array, address: string, port: number) => void;

export interface Hub {
  readonly port: number;
  /** A member that lives in this process: it needs no socket to listen. */
  join(
    group: 'mdns' | 'ssdp',
    heard: Heard,
  ): {
    /** `address`: another one of the loopback network, for a second device. */
    say(data: Uint8Array, address?: string): void;
    leave(): void;
  };
  /** Everything that was sent to a group, for a test to look at. */
  readonly said: { group: string; data: Buffer }[];
  close(): Promise<void>;
}

/**
 * The two groups of a home on the loopback interface: a relay to which a member says that it is there, and which hands
 * on what any of them says. Nothing of it is multicast, so nothing of it can leave this computer.
 */
export async function openHub(): Promise<Hub> {
  const socket = createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  const remote = new Map<string, { group: string; port: number }>();
  const local = new Set<{ group: string; heard: Heard }>();
  const said: Hub['said'] = [];
  let isOpen = true;

  const pass = (group: string, data: Uint8Array, from: number, own?: object, address = '127.0.0.1'): void => {
    if (!isOpen) return;
    said.push({ group, data: Buffer.from(data) });
    const wrapped = withSender(data, address, from);
    for (const m of remote.values())
      if (m.group === group && m.port !== from) socket.send(wrapped, m.port, '127.0.0.1');
    for (const m of local) if (m.group === group && m !== own) m.heard(data, address, from);
  };
  socket.on('message', (data, from) => {
    const text = data.length < 40 ? data.toString('latin1') : '';
    const key = String(from.port);
    if (text.startsWith(`${JOIN.toString()} `))
      remote.set(key, { group: text.slice(JOIN.length + 1), port: from.port });
    else if (text.startsWith(LEAVE.toString())) remote.delete(key);
    else pass(remote.get(key)?.group ?? 'mdns', data, from.port);
  });
  return {
    port,
    said,
    join(group, heard) {
      const member = { group, heard };
      local.add(member);
      return {
        say: (data, address) => setImmediate(() => pass(group, data, port, member, address)),
        leave: () => void local.delete(member),
      };
    },
    close() {
      isOpen = false;
      return new Promise((resolve) => socket.close(() => resolve()));
    },
  };
}
