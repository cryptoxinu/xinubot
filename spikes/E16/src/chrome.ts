import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';

type Params = Record<string, unknown>;
export type CdpEvent = { method: string; params: Params; sessionId?: string };
type Answer = { id?: number; result?: Params; error?: { message: string } } & Partial<CdpEvent>;

export const chromePath = (): string =>
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) =>
    existsSync(p),
  ) ?? 'google-chrome';

/** The switches of spike E3 that touch the picture, or keep Chrome from asking the network. */
const FLAGS = [
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--use-mock-keychain',
  '--password-store=basic',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-quic',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  '--force-device-scale-factor=1',
  '--window-size=1280,900',
];

/** One Chrome over a pipe, with no debugging port. */
export class Chrome {
  readonly #p: ChildProcess;
  readonly #waiting = new Map<number, { ok: (r: Params) => void; bad: (e: Error) => void }>();
  readonly #listeners = new Set<(e: CdpEvent) => void>();
  readonly ended: Promise<void>;
  #id = 0;
  #rest: Buffer[] = [];

  private constructor(p: ChildProcess) {
    this.#p = p;
    this.ended = new Promise((ok) => p.once('exit', () => ok()));
    void this.ended.then(() => {
      for (const w of this.#waiting.values()) w.bad(new Error('Chrome has ended'));
      this.#waiting.clear();
    });
    (p.stdio[3] as Writable).on('error', () => undefined);
    (p.stdio[4] as Readable).on('data', (d: Buffer) => this.#read(d));
  }

  static async start(profile: string, extra: string[] = []): Promise<Chrome> {
    await mkdir(`${profile}/Default`, { recursive: true, mode: 0o700 });
    await writeFile(`${profile}/Default/Preferences`, JSON.stringify({ profile: { exit_type: 'Normal' } }), {
      flag: 'wx',
    }).catch(() => undefined);
    const p = spawn(chromePath(), [...FLAGS, `--user-data-dir=${profile}`, ...extra, 'about:blank'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    });
    const c = new Chrome(p);
    await c.send('Browser.getVersion');
    return c;
  }

  get pid(): number {
    return this.#p.pid ?? 0;
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<Params> {
    const id = ++this.#id;
    return new Promise((ok, bad) => {
      this.#waiting.set(id, { ok, bad });
      const text = JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) });
      (this.#p.stdio[3] as Writable).write(`${text}\0`);
    });
  }
  on(fn: (e: CdpEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => void this.#listeners.delete(fn);
  }

  /** The first tab, opened at this address, once it has loaded. */
  async open(url: string): Promise<string> {
    const { targetInfos } = (await this.send('Target.getTargets')) as {
      targetInfos: { type: string; targetId: string }[];
    };
    const tab = targetInfos.find((t) => t.type === 'page');
    const targetId =
      tab?.targetId ?? ((await this.send('Target.createTarget', { url: 'about:blank' }))['targetId'] as string);
    const { sessionId } = (await this.send('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };
    await this.send('Page.enable', {}, sessionId);
    await this.goto(sessionId, url);
    return sessionId;
  }
  async goto(sessionId: string, url: string): Promise<void> {
    const loaded = new Promise<void>((ok) => {
      const off = this.on((e) => {
        if (e.method !== 'Page.loadEventFired' || e.sessionId !== sessionId) return;
        off();
        ok();
      });
    });
    await this.send('Page.navigate', { url }, sessionId);
    await loaded;
  }
  async evaluate(sessionId: string, expression: string): Promise<unknown> {
    const r = (await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )) as { result?: { value?: unknown }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  }

  async close(): Promise<void> {
    void this.send('Browser.close').catch(() => undefined);
    const timer = setTimeout(() => this.#p.kill('SIGKILL'), 5000);
    await this.ended;
    clearTimeout(timer);
  }

  #read(d: Buffer): void {
    let from = 0;
    for (let at = d.indexOf(0); at >= 0; at = d.indexOf(0, from)) {
      this.#rest.push(d.subarray(from, at));
      this.#take(JSON.parse(Buffer.concat(this.#rest).toString()) as Answer);
      this.#rest = [];
      from = at + 1;
    }
    if (from < d.length) this.#rest.push(d.subarray(from));
  }
  #take(m: Answer): void {
    if (m.id === undefined) {
      for (const fn of this.#listeners) fn(m as CdpEvent);
      return;
    }
    const w = this.#waiting.get(m.id);
    this.#waiting.delete(m.id);
    if (m.error) w?.bad(new Error(m.error.message));
    else w?.ok(m.result ?? {});
  }
}
