import { X509Certificate, createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Chrome, type ChromeParts, type ChromeStart } from '../../src/browser/chrome/chrome.ts';
import { macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { systemClock } from '../../src/clock.ts';
import type { Clock } from '../../src/ports.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Proxy } from '../../src/web/egress/proxy.ts';
import { NONE_HELD } from './fake-network.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { type Skip, onMac } from '../../../tools/src/skips.ts';

/** The Chrome of this Mac, if there is one. A test uses it in a folder and a process of its own, and closes it. */
export const CHROME_APP = [
  join(userInfo().homedir, 'Applications', 'Google Chrome.app'),
  '/Applications/Google Chrome.app',
].find((p) => existsSync(p));
/** On the machines of GitHub a window is in nobody's way; here none may appear. */
export const HEADLESS = process.env['CI'] === undefined;
export const noChrome: Skip = CHROME_APP === undefined && onMac('no Chrome on this machine');

export interface ChromeLab {
  web: FixtureWeb;
  way: Proxy;
  log: EgressLog;
  folder: string;
  parts: ChromeParts;
  /** The test arguments: the certificate of the fixture sites is good for this browser alone. */
  args: string[];
  start(o?: Partial<ChromeStart>): Promise<Chrome>;
  faults: string[];
}

/** What a suite has to end, for a lab that several tests share. */
export class Ends {
  readonly #all: (() => unknown)[] = [];
  after(fn: () => unknown): void {
    this.#all.push(fn);
  }
  async run(): Promise<void> {
    for (const fn of this.#all) await fn();
  }
}
type Ending = Pick<TestContext, 'after'> | Ends;

/** Real Chrome, real proxy and invented sites. Whatever was started ends with the test, also when it fails. */
export async function chromeLab(
  given: Ending,
  o: { clock?: Clock; system?: Partial<ChromeParts['system']>; args?: string[] } = {},
): Promise<ChromeLab> {
  const t = given as TestContext;
  const folder = mkdtempSync(join(tmpdir(), 'xinu-chrome-'));
  const started: Chrome[] = [];
  const clock = o.clock ?? systemClock;
  t.after(async () => {
    await Promise.all(started.map((c) => c.close()));
    way.stop();
    dialer.closeAll();
    log.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const web = await startFixtureWeb(t);
  const log = new EgressLog({
    path: join(folder, 'egress.jsonl'),
    clock: systemClock,
    room: () => undefined,
  });
  const dialer = new Dialer({ clock: systemClock, log, paused: () => false, net: web.net });
  const way = new Proxy({
    ...{ dialer, log, paused: () => false, newId: randomUUID },
    ports: NONE_HELD,
    localEndpoint: () => null,
  });
  const args = [...spki(web.identity.cert), ...(o.args ?? [])];
  const parts: ChromeParts = {
    ...{ clock, system: { ...macBrowserSystem, ...o.system }, proxy: () => way },
    ...{ records: join(folder, 'processes'), test: { headless: HEADLESS, args } },
  };
  const faults: string[] = [];
  return {
    ...{ web, way, log, folder, parts, args, faults },
    async start(more = {}) {
      const c = await Chrome.start(parts, {
        ...{ app: CHROME_APP ?? '', profile: join(folder, 'work'), downloads: join(folder, 'downloads') },
        ...{ onFault: (what) => void faults.push(what), onGone: () => undefined },
        ...more,
      });
      started.push(c);
      return c;
    },
  };
}

/** The certificate of the invented sites is good for this browser alone. */
export function spki(cert: string): string[] {
  const der = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
  return [`--ignore-certificate-errors-spki-list=${createHash('sha256').update(der).digest('base64')}`];
}
