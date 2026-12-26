import { once } from 'node:events';
import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { onEnd } from '../../../daemon/test/support/on-end.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';

export interface Done {
  key: string;
  text: string;
  /** The time of the world at which it arrived. */
  at: number;
}

/**
 * The outside: a service in the process of the test, so that its count outlives a daemon that is killed. The effect has
 * happened as soon as its request is here; whether the daemon ever hears of it is another matter.
 */
export class Outside {
  readonly done: Done[] = [];
  /** Off: nobody can find out what became of an effect. */
  canLook = true;
  looks = 0;
  port = 0;
  readonly #now: () => number;
  #held: ServerResponse[] | null = null;

  constructor(now: () => number) {
    this.#now = now;
  }

  async open(t: TestContext): Promise<this> {
    const server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (part: Buffer) => parts.push(part));
      req.on('end', () => {
        const { key, text } = JSON.parse(Buffer.concat(parts).toString()) as Omit<Done, 'at'>;
        if (req.url === '/look') {
          this.looks += 1;
          const found = this.done.some((d) => d.key === key) ? 'applied' : 'not_applied';
          return void res.end(JSON.stringify(this.canLook ? found : 'unknown'));
        }
        this.done.push({ key, text, at: this.#now() });
        if (this.#held === null) res.end(String(this.done.length));
        else this.#held.push(res);
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    this.port = (server.address() as AddressInfo).port;
    onEnd(t, async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    return this;
  }

  /** From now on an effect happens, and its answer waits. */
  hold(): void {
    this.#held ??= [];
  }
  /** Gives every answer that waits. */
  release(): void {
    const held = this.#held ?? [];
    this.#held = null;
    for (const res of held) res.end('1');
  }
  /** Waits until so many effects have happened. */
  async arrived(n: number): Promise<void> {
    await until(() => this.done.length >= n, `the effect ${n}`);
  }
  texts(): string[] {
    return this.done.map((d) => d.text);
  }
}
