import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { PRIME, type Credential, type TestProxy } from './proxy.ts';
import { browserProcess, processesOf, sleep, succeeds, type Proc } from './sys.ts';

export const CHROME = '/Applications/Google Chrome.app';
const TEAM = 'EQHXZ8M8AV';

/** SEC-072. Without `--strict`: that refuses a genuine Chrome once Finder has put a label on the app. */
export async function checkSignature(app = CHROME, id = 'com.google.Chrome'): Promise<void> {
  const need = `=identifier "${id}" and anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`;
  if (!(await succeeds('/usr/bin/codesign', ['--verify', '-R', need, app]))) throw new Error("the signature of the browser is not the vendor's");
}

/** The library's defaults that this start takes away, each with its reason in the result file. */
export const DROPPED = [
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--enable-unsafe-swiftshader',
  '--disable-ipc-flooding-protection',
  '--allow-pre-commit-input',
] as const;
export const RENDERING = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] as const;

/** The library's list without the entries that weaken the browser. A later switch of the same name wins. */
const FEATURES_OFF = [
  'AvoidUnnecessaryBeforeUnloadCheckSync', 'LensOverlay', 'MediaRouter', 'PaintHolding', 'SuppressFullscreenFromUnfocusedView',
  // Without this a page can have Chrome ask the local network for a name of its choice (mDNS), past the proxy.
  'WebRtcHideLocalIpsWithMdns',
  'AvoidCorsURLLoaderRestartOnRedirect', 'OptimizationHints', 'NetworkTimeServiceQuerying', 'AimEnabled', 'PreconnectToSearch',
];
export const OURS = [
  '--disable-quic',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  '--disable-session-crashed-bubble',
  '--force-device-scale-factor=1',
  '--window-size=1280,900',
  `--disable-features=${FEATURES_OFF.join(',')}`,
] as const;

const PREFERENCES = {
  credentials_enable_service: false,
  profile: { password_manager_enabled: false, exit_type: 'Normal' },
  autofill: { profile_enabled: false, credit_card_enabled: false },
  signin: { allowed_on_next_startup: false },
  webrtc: { ip_handling_policy: 'disable_non_proxied_udp', multiple_routes_enabled: false, nonproxied_udp_enabled: false },
  net: { network_prediction_options: 2 },
  search: { suggest_enabled: false },
  dns_over_https: { mode: 'off' },
  safebrowsing: { enabled: true, enhanced: false },
};

export interface LaunchOptions {
  profile: string;
  proxy: TestProxy | null;
  credential?: Credential;
  /** Adds or removes switches for one experiment. */
  extra?: string[];
  drop?: readonly string[];
  /** The bare library defaults and no setting of ours, for the comparison and the planted faults. */
  bare?: boolean;
  executablePath?: string;
  timeout?: number;
  /** Hands the credential to the library, as its documentation says, instead of `prime`. For the comparison. */
  libraryAuth?: boolean;
}
export interface Running {
  context: BrowserContext;
  profile: string;
  processes: () => Promise<Proc[]>;
  commandLine: string;
  close: () => Promise<void>;
}

export async function launch(o: LaunchOptions): Promise<Running> {
  if (o.executablePath === undefined) await checkSignature();
  await mkdir(`${o.profile}/Default`, { recursive: true, mode: 0o700 });
  if (o.bare !== true) await writeFile(`${o.profile}/Default/Preferences`, JSON.stringify(PREFERENCES), { flag: 'wx', mode: 0o600 }).catch(ignoreExisting);
  const context = await chromium.launchPersistentContext(o.profile, {
    ...(o.executablePath === undefined ? { channel: 'chrome' } : { executablePath: o.executablePath }),
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    acceptDownloads: false,
    timeout: o.timeout ?? 60_000,
    ignoreDefaultArgs: o.bare === true ? [...(o.drop ?? [])] : [...DROPPED, ...(o.drop ?? [])],
    args: [...(o.bare === true ? [] : OURS), ...(o.extra ?? [])],
    ...(o.proxy === null ? {} : { proxy: { server: o.proxy.server, ...(o.libraryAuth === true ? o.credential : {}) } }),
  });
  const processes = (): Promise<Proc[]> => processesOf(o.profile);
  if (o.proxy !== null && o.credential && o.libraryAuth !== true)
    try {
      await prime(context.pages()[0] ?? (await context.newPage()), o.credential);
    } catch (e) {
      // Chrome runs already and nobody else knows of it: left alone it would stay, and keep this process alive too.
      await closeAndWait(context, processes);
      throw e;
    }
  const commandLine = browserProcess(await processes())?.command ?? '';
  return { context, profile: o.profile, processes, commandLine, close: () => closeAndWait(context, processes) };
}
/**
 * Answers the proxy's question once, on an address that only the proxy knows. Chrome then keeps the credential in memory
 * for this context. Given to the library instead, it stops every request of every page for as long as Chrome runs, which
 * switches the HTTP cache off and breaks the first load of a site with a service worker.
 */
export async function prime(page: Page, credential: Credential): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Fetch.requestPaused', (e) => void cdp.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => undefined));
  cdp.on('Fetch.authRequired', (e) => {
    const authChallengeResponse = e.authChallenge.source === 'Proxy' ? { response: 'ProvideCredentials' as const, ...credential } : { response: 'CancelAuth' as const };
    void cdp.send('Fetch.continueWithAuth', { requestId: e.requestId, authChallengeResponse }).catch(() => undefined);
  });
  await cdp.send('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: `${PRIME}/*` }] });
  let r = null;
  // On a loaded host a connection over loopback can get no answer for seconds, without Chrome as well (`loopback`).
  for (let tries = 1; r === null; tries++)
    r = await page.goto(`${PRIME}/`, { timeout: 15_000 }).catch(async (e: Error) => {
      if (tries === 3 || !e.message.includes('ERR_PROXY_CONNECTION_FAILED')) throw e;
      await sleep(500);
      return null;
    });
  if (r?.status() !== 200) throw new Error('the proxy did not take the credential');
  await cdp.send('Fetch.disable');
  await cdp.detach();
  await page.goto('about:blank');
}
function ignoreExisting(e: NodeJS.ErrnoException): void {
  if (e.code !== 'EEXIST') throw e;
}
async function closeAndWait(context: BrowserContext, processes: () => Promise<Proc[]>): Promise<void> {
  await context.close().catch(() => undefined);
  for (let i = 0; i < 40 && (await processes()).length > 0; i++) await sleep(250);
}

/** A fixture needs a secure origin for its service worker; a real page has one by https. Test only. */
export const SECURE_FIXTURES = '--unsafely-treat-insecure-origin-as-secure=http://fixture.test,http://other.test';
