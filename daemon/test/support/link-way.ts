import { randomBytes } from 'node:crypto';
import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { linkKeyOf } from '@xinu/proto/keys';
import type { FakeHelper } from './fake-helper.ts';
import { onEnd } from './on-end.ts';

export const HOST_LINK = {
  id: linkKeyOf(Buffer.alloc(32, 9)),
  relays: [{ kind: 'free' as const, url: 'https://relay.example' }],
};
export const newLinkKey = (): string => linkKeyOf(randomBytes(32));

const LAST_WORDS_MS = 250;

/**
 * Plays `xinu-link` without a network: whoever dials with a key gets through when that key is on the list that the
 * daemon gave Xinu Host, and is joined to one new connection of the daemon. It reads no byte. The real program is tested
 * with the package `XinuLink`.
 */
export class LinkWay {
  joined = 0;
  refused = 0;
  readonly #root: string;
  readonly #mac: () => FakeHelper;
  /** What the daemon says stays here until the next cut, as when the way goes with an answer on it. */
  #isMute = false;
  readonly #joints: { caller: Socket; daemon: Socket }[] = [];
  /** With the word whether its key may still be there. */
  readonly #open = new Map<Socket, () => boolean>();
  readonly #t: TestContext;

  constructor(t: TestContext, root: string, mac: () => FakeHelper) {
    this.#t = t;
    this.#root = root;
    this.#mac = mac;
    this.follow();
  }

  /** Listens to the list of the Xinu Host that is there now. */
  follow(): void {
    this.#mac().onAdmitted = () => {
      // What came with a code has a moment for the answer that is on its way.
      const gone = [...this.#open].filter(([, mayStay]) => !mayStay());
      setTimeout(() => gone.forEach(([socket]) => socket.destroy()), LAST_WORDS_MS);
    };
  }

  #door(key: string): string | null {
    const list = this.#mac().admitted;
    if (list?.code === key) return 'pairing.sock';
    return list?.devices.includes(key) === true ? 'gateway.sock' : null;
  }

  /** The end of a device that calls with this key: a port for a client of the test. */
  dial(key: string): Promise<{ port: number; server: Server }> {
    return this.#serve(() => this.#door(key));
  }

  /** The end of a new Mac that Xinu Host has dialled: it reaches the pairing routes while its offer is open. */
  dialled(key: string): Promise<{ port: number; server: Server }> {
    return this.#serve(() => (this.#mac().admitted?.offered?.includes(key) === true ? 'pairing.sock' : null));
  }

  async #serve(doorOf: () => string | null): Promise<{ port: number; server: Server }> {
    const server = createServer({ allowHalfOpen: true }, (caller) => {
      const door = doorOf();
      if (door === null) {
        this.refused += 1;
        caller.destroy();
        return;
      }
      this.joined += 1;
      this.#open.set(caller, () => doorOf() !== null);
      const daemon = connect({ path: join(this.#root, 'run', door), allowHalfOpen: true });
      caller.pipe(daemon);
      if (!this.#isMute) daemon.pipe(caller);
      this.#joints.push({ caller, daemon });
      const end = (): void => {
        this.#open.delete(caller);
        caller.destroy();
        daemon.destroy();
      };
      for (const s of [caller, daemon]) s.on('error', end).on('close', end);
    });
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    onEnd(this.#t, () => {
      for (const s of this.#open.keys()) s.destroy();
      server.close();
    });
    return { port: (server.address() as AddressInfo).port, server };
  }

  /** The daemon still hears everything, and nobody hears the daemon. The next cut ends it. */
  loseAnswers(): void {
    this.#isMute = true;
    for (const { caller, daemon } of this.#joints) daemon.unpipe(caller);
  }

  /** Every connection is cut, as when the network goes. */
  cut(): void {
    this.#isMute = false;
    this.#joints.length = 0;
    for (const s of [...this.#open.keys()]) s.destroy();
  }

  get open(): number {
    return this.#open.size;
  }
}
