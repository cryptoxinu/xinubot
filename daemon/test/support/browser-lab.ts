import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type BrowserOptions, browserModule } from '../../src/browser/module.ts';
import type { Browser } from '../../src/browser/service.ts';
import type { SiteConnections, SiteIdentity } from '../../src/browser/sites.ts';
import type { Store } from '../../src/store/index.ts';
import type { Called, Resumed } from '../../src/tools/types.ts';
import { CHROME_APP, type Ends, HEADLESS, spki } from './chrome-lab.ts';
import { onRealTime, said, words } from './core-tools.ts';
import type { AtWork } from './engine-start.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { accountId } from './policy-start.ts';
import { SPACE, type WebLab, account, webLab } from './web-lab.ts';

/** Stands for the connections of L36a: who owns which account, and what it was told. */
export class FakeConnections implements SiteConnections {
  readonly owners = new Map<string, string>();
  readonly told: string[] = [];
  onSignedIn: (account: string) => void = () => undefined;
  /** Where the accounts are, once there is a store. */
  store: () => Store | null = () => null;

  owns(id: string, who: SiteIdentity): boolean | null {
    const owner = this.owners.get(id);
    return owner === undefined ? null : owner === who.principal;
  }
  /** The account that it began with, or none: a site without a name raises `binding` by one. */
  signedIn(id: string, who: SiteIdentity | null, from: number): Promise<number | null> {
    const to = who === null ? from + 1 : from;
    const changes = this.store()?.tx(
      (t) =>
        t.prepare('UPDATE accounts SET binding = ? WHERE id = ? AND binding = ?').run([to, id, from]).changes,
    );
    if (Number(changes ?? 1) === 0) return Promise.resolve(null);
    this.told.push(`signed in ${who?.shown ?? 'without a name'}`);
    if (who !== null) this.owners.set(id, who.principal);
    this.onSignedIn(id);
    return Promise.resolve(to);
  }
  reportFailure(_id: string, reason: 'expired' | 'rejected', detail = 'nobody'): void {
    this.told.push(`${reason}: ${detail}`);
  }
}

export interface BrowserLab extends WebLab {
  browser: Browser;
  connections: FakeConnections;
  /** The tool `browser`. */
  b(w: AtWork, op: string, args: JsonObject): Promise<Called>;
  /** Opens a page and gives its facts and its outline. */
  open(w: AtWork, url: string, more?: JsonObject): Promise<{ facts: Facts; outline: string }>;
  act(w: AtWork, f: Facts, action: JsonObject): Promise<Called>;
  /** The run goes on because its wait has ended, as the engine tells it. */
  goOn(w: AtWork, c: Called, by: 'answer' | 'expired' | 'owner_message'): Promise<Called>;
  /** Closes every tab, so that a test that failed holds none against the next one. */
  clear(): Promise<void>;
  /** A site where the owner is signed in as `alex@example.com`, which the first bot may use. */
  site(name: string, host: string, more?: JsonObject & { allowed?: boolean; state?: string }): string;
}
export type Facts = JsonObject & { tab: string; snapshotId: string; url: string };

export const outlineOf = (c: Pick<Called, 'content'>): string => {
  const block = c.content[1];
  return block?.type === 'text' ? block.text : '';
};
/** The facts of a result, for the next action on that page. */
export const factsOf = (c: Called): Facts => said(c) as Facts;
/** The reference of the one control with this role and name. */
export function refIn(outline: string, role: string, name: string): string {
  const at = outline.split('\n').filter((l) => l.trim().startsWith(`${role} ${JSON.stringify(name)}`));
  assert.equal(at.length, 1, `${role} ${name} in\n${outline}`);
  return /\[ref=([^\]]+)\]/.exec(at[0] ?? '')?.[1] ?? assert.fail(at[0]);
}

export const testChrome = (web: FixtureWeb, headless = HEADLESS): Omit<BrowserOptions, 'folder'> => ({
  ...{ test: { headless, args: spki(web.identity.cert) }, ca: web.ca },
  app: () => CHROME_APP ?? null,
});

/** An invented list of advertising, as an installation has it after its first fetch: with it there are three tabs. */
export function putAdList(root: string, more: readonly string[]): void {
  const names = ['doubleclick.net', 'googlesyndication.com', 'adnxs.com', ...more];
  for (let i = 0; i < 20_000; i++) names.push(`ads${i}.example`);
  mkdirSync(join(root, 'browser'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'browser', 'ad-hosts.txt'), names.join('\n'), { mode: 0o600 });
}

/** The real tools, policy and engine on a real Chrome without a window, on an internet of the test. */
export async function browserLab(
  given: TestContext | Ends,
  {
    ads,
    headless,
    wire,
    ...o
  }: Partial<BrowserOptions> & {
    ads?: readonly string[];
    headless?: boolean;
    wire?: () => void;
  } = {},
): Promise<BrowserLab> {
  const connections = new FakeConnections();
  const x = (await webLab(given as TestContext, {
    wire: (h) => {
      h.provide('siteConnections', connections);
      wire?.();
    },
    more: (root, web) => {
      if (ads !== undefined) putAdList(root, ads);
      return [onRealTime(browserModule({ folder: root, ...testChrome(web, headless), ...o }))];
    },
  })) as BrowserLab;
  Object.defineProperty(x, 'browser', { get: () => x.p.port('browser') });
  x.connections = connections;
  connections.store = () => x.p.f.store ?? null;
  x.b = (w, op, args) => x.call(w, 'browser', { op, ...args });
  x.open = async (w, url, more = {}) => {
    const c = await x.b(w, 'open', { url, ...more });
    assert.notEqual(c.isError, true, words(c));
    return { facts: factsOf(c), outline: outlineOf(c) };
  };
  x.act = (w, { tab, snapshotId }, action) => x.b(w, 'act', { tab, snapshotId, action });
  x.goOn = async (w, c, by) => {
    w.ctx = { ...w.ctx, resumed: { ref: c.stepId, by } };
    const all: Resumed[] = await x.executor.resume(w.ctx);
    w.ctx = { ...w.ctx };
    return all.find((r) => r.result.stepId === c.stepId)?.result ?? assert.fail('the call did not go on');
  };
  x.clear = async () => {
    for (const { id } of x.browser.tabs.all) await x.browser.tabs.release(id);
  };
  x.site = (name, host, { allowed = true, state = 'ok', ...more } = {}) => {
    const id = accountId(name);
    const origin = `https://${host}`;
    const config = {
      ...{ signInUrl: `${origin}/login`, origins: [] },
      identity: { url: `${origin}/me`, selector: '#who' },
      ...more,
    };
    account(x.p, id, 'site', { state, config });
    x.p.tx((t) => t.prepare('UPDATE accounts SET origin_url = ? WHERE id = ?').run([origin, id]));
    connections.owners.set(id, 'alex@example.com');
    if (allowed) x.p.item('thing_setting', `browser.account.${id}`, ['primary']);
    return id;
  };
  return x;
}
export { SPACE };
