import { appendFile, mkdir, readFile, rm } from 'node:fs/promises';
import { Fixtures } from './fixtures.ts';
import { SECURE_FIXTURES, launch, type LaunchOptions, type Running } from './launch.ts';
import { TestProxy, systemResolve } from './proxy.ts';
import { faults, socketsOf } from './sockets.ts';
import { footprintMb, host, reasonToStop, type Host, type Limits } from './sys.ts';

/** Shared by all commands: folder, fixture server, proxy, records, and the stop that spares the machine. */
export class Bench {
  readonly root: string;
  readonly fixtures = new Fixtures();
  proxy!: TestProxy;
  first!: Host;
  readonly open: Running[] = [];
  readonly #out: string;
  readonly #limits: Limits = { chromeMb: 4096, freeGb: +(process.env['E3_MIN_FREE_GB'] ?? 120), swapGrowthMb: 1024 };
  #guard: NodeJS.Timeout | undefined;
  #stopping = false;

  constructor(name: string) {
    this.root = process.env['E3_DATA'] ?? new URL('../data', import.meta.url).pathname;
    this.#out = `${this.root}/out/${name}.jsonl`;
  }
  async start(): Promise<void> {
    await mkdir(`${this.root}/out`, { recursive: true, mode: 0o700 });
    await mkdir(`${this.root}/profiles`, { recursive: true, mode: 0o700 });
    await this.fixtures.start();
    this.proxy = new TestProxy(this.fixtures.names(), (h) => (h === 'rebind.test' ? Promise.resolve(['127.0.0.1']) : systemResolve(h)));
    await this.proxy.start();
    this.first = await host();
    await this.note('host', this.first);
    const watch = async (): Promise<void> => {
      const h = await host();
      const pids = (await Promise.all(this.open.map((c) => c.processes()))).flat().map((p) => p.pid);
      const why = reasonToStop(this.first, h, await footprintMb(pids), this.#limits);
      if (why !== null && !this.#stopping) {
        this.#stopping = true;
        await this.note('stopped', { why, host: h });
        await this.end();
        process.exit(3);
      }
    };
    this.#guard = setInterval(() => void watch().catch(() => undefined), 5000);
  }
  async note(what: string, data: object): Promise<void> {
    const line = JSON.stringify({ what, at: new Date().toISOString(), ...data });
    console.log(line);
    await appendFile(this.#out, line + '\n');
  }
  async chrome(name: string, o: Partial<LaunchOptions> = {}): Promise<Running> {
    const c = await launch({
      profile: `${this.root}/profiles/${name}`,
      proxy: this.proxy,
      credential: this.proxy.issue(name),
      ...o,
      extra: [SECURE_FIXTURES, ...(o.extra ?? [])],
    });
    this.open.push(c);
    return c;
  }
  async shut(c: Running): Promise<number> {
    await c.close();
    this.open.splice(this.open.indexOf(c), 1);
    return (await c.processes()).length;
  }
  forget = (name: string): Promise<void> => rm(`${this.root}/profiles/${name}`, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  async socketFaults(): Promise<string[]> {
    const pids = (await Promise.all(this.open.map((c) => c.processes()))).flat().map((p) => p.pid);
    return faults(await socketsOf(pids), this.proxy.port);
  }
  async end(): Promise<void> {
    clearInterval(this.#guard);
    for (const c of [...this.open]) await this.shut(c);
    await this.proxy.stop().catch(() => undefined);
    this.fixtures.stop();
  }
}
/** Three ordinary public pages. Their names stay in the private evidence, so they come from a file. */
export async function publicPages(): Promise<string[]> {
  const f = process.env['E3_PUBLIC'];
  return f === undefined ? [] : (await readFile(f, 'utf8')).split('\n').filter((l) => l.startsWith('https://'));
}
