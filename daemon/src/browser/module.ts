import { existsSync } from 'node:fs';
import { availableParallelism, loadavg, userInfo } from 'node:os';
import { join } from 'node:path';
import type { CardRecord, Json, JsonObject } from '@xinu/proto';
import { COMMIT, VERSION } from '../build-info.ts';
import { HealthReports, putNotice } from '../engine/health.ts';
import { registerSystemJob } from '../engine/module.ts';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import {
  onPolicyChange,
  onPolicyConfirm,
  registerFacts,
  registerFloor,
  registerSubjectRule,
  signature,
  siteOfDevice,
  siteOfLookup,
} from '../policy/index.ts';
import { Registry } from '../registry.ts';
import { type Tx, openOf } from '../store/index.ts';
import { sizeOf } from '../store/size.ts';
import { BROWSER_TOOL, browserTool, outlineLinks } from '../tools/browser/browser-tool.ts';
import { SIGN_IN_TOOL, type SignInTier, signInTool } from '../tools/sign-in/sign-in-tool.ts';
import { outcomeFor } from '../credentials/rows.ts';
import { registerLinks } from '../web/address-record.ts';
import { Http } from '../web/http.ts';
import { Chrome, type ChromeParts } from './chrome/chrome.ts';
import { type BrowserSystem, macBrowserSystem } from './chrome/system.ts';
import { browserComputers } from './computer.ts';
import { browserRungs } from './rungs.ts';
import { chromeIn } from './running.ts';
import { Browser } from './service.ts';
import { SETTINGS, checkSetting } from './sites.ts';
import type { BrowserService } from './types.ts';
import type {} from '../vault/use/port.ts';
import { versionBehind } from './version-age.ts';

declare module '../host.ts' {
  interface PortMap {
    browser: BrowserService;
    /**
     * The same with the holds and the dark of a sign-in. The module that types a login in asks for it (L18a), and the
     * lookup of a task, which hands a sign-in to the owner and never touches the dark (L89d).
     */
    signInBrowser: Browser;
  }
}

export interface BrowserOptions {
  /** The data folder. */
  folder: string;
  /** For tests: a Chrome without a window, and who signed the certificates of their sites. */
  test?: ChromeParts['test'];
  ca?: string;
  app?: () => string | null;
  system?: BrowserSystem;
}

const tiers = new Registry<'1' | '2', SignInTier>('way to sign in');
/** In `wire` only: L18a and L18b. The lower one is tried first. */
export const registerSignInTier = (t: SignInTier): void => tiers.add(`${t.tier}`, t);

/** The daily look at the version of Chrome is worth a question only when somebody uses it. */
const USED_MS = 24 * 3_600_000;

/** A real, visible Chrome for the bots, which is there only while one of them needs it (L17). */
export function browserModule(o: BrowserOptions): DaemonModule {
  let browser: Browser | null = null;
  let unhook: (() => void) | null = null;
  let begun: Promise<void> | null = null;
  return {
    name: 'browser',
    core: false,
    requires: ['toolRegistry', 'leases', 'quotas'],
    wants: ['workspace', 'downloads', 'pathGuard', 'ladder', 'egressProxy'],
    wire(h) {
      const { clock } = h;
      const store = () => h.store;
      const health = new HealthReports();
      const system = o.system ?? macBrowserSystem;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const chrome: ChromeParts = {
        ...{ clock, system, proxy: () => h.port('egressProxy'), records: join(o.folder, 'run', 'processes') },
        ...(o.test === undefined ? {} : { test: o.test }),
      };
      const homes = [join(userInfo().homedir, 'Applications'), '/Applications'];
      const made = new Browser({
        ...{ clock, folder: o.folder, system, build: `${VERSION} ${COMMIT}`, store },
        app: o.app ?? (() => chromeIn(homes, existsSync)),
        start: (how) => Chrome.start(chrome, how),
        leases: () => h.port('leases'),
        quotas: () => h.port('quotas'),
        downloads: () => h.port('downloads'),
        blobs: () => h.port('blobs'),
        http: () => http,
        helper: () => h.optional('helper'),
        connections: () => h.optional('siteConnections'),
        policy: () => h.optional('policyChanges'),
        load: () => (loadavg()[0] ?? 0) / availableParallelism(),
        tell: (state, text) => {
          tell(h, health, state, text);
        },
        failed: (what, e) => h.log.error(what, e),
      });
      browser = made;
      h.provide('browser', made);
      h.provide('signInBrowser', made);
      h.provide('browserComputers', browserComputers({ browser: made, clock, spaces: () => spacesIn(h) }));

      h.extend('leases', (l) => {
        l.onExpire('tab', ({ id }) => made.tabs.close(id));
      });

      const tools = [
        browserTool({
          ...{ browser: made, store, addresses: () => h.port('addressRecord') },
          citations: () => h.optional('citations'),
          async withoutVault(runId, texts) {
            const { id, rootId } = store().readTx((r) => readRun(r, runId));
            const asked = texts.map((text) => ({ type: 'text' as const, text }));
            const clean = await h.optional('vaultUse')?.scrub({ id, rootId }, asked);
            const said = (clean ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : []));
            // What could not be looked through comes back as one word for all of it.
            return said.length === texts.length ? said : null;
          },
          deviceAt: (url, isNamed) => h.port('egressProxy').deviceAt(url, isNamed),
          ...{ workspace: () => h.port('workspace'), guard: () => h.port('pathGuard') },
        }),
        signInTool({
          ...{ browser: made, canClaim: () => h.optional('siteConnections') !== null },
          outcome: (of) => h.store.readTx((r) => outcomeFor(r, of)),
          tiers: () => (['1', '2'] as const).flatMap((n) => tiers.get(n) ?? []),
        }),
      ];
      h.extend('toolRegistry', (r) => tools.forEach((t) => r.register(t)));
      registerFacts(BROWSER_TOOL, 'open', ['address']);
      registerFacts(BROWSER_TOOL, '*', []);
      registerSubjectRule(BROWSER_TOOL, 'act', null, siteOfLookup);
      registerSubjectRule(BROWSER_TOOL, 'open', null, siteOfDevice);
      registerFacts(SIGN_IN_TOOL, '*', []);
      registerFloor(SIGN_IN_TOOL, 'sign_in', null, ({ target }) =>
        target['isNew'] === true ? [signature('new_site')] : [],
      );
      registerFloor(SIGN_IN_TOOL, 'sign_out', null, ({ target }) =>
        target['ends'] === true ? [signature('ends_login')] : [],
      );
      registerLinks(BROWSER_TOOL, outlineLinks);

      const refuse = (runId: string, account: string, query: string, reason: string): void =>
        h.port('refusedSearches').refuse(runId, account, query, reason);
      for (const rung of browserRungs({ browser: made, store, refuse }))
        h.extend('ladder', (l) => l.register(rung));

      const rights = {
        check: (_t: Tx, i: { key: string; value: Json }) => checkSetting(i.key, i.value),
        after: (t: Tx) => void openOf(t).afterCommit.push(() => made.rightsChanged()),
      };
      onPolicyChange('thing_setting', rights, SETTINGS);
      onPolicyConfirm('thing_setting', SETTINGS, () => undefined);
      for (const kind of ['challenge', 'sign_in'] as const)
        onCardAnswer(kind, (t, card, answer) => answered(t, made, card, answer));

      registerSystemJob('browser.upkeep', 'every@60m', async () => {
        await made.files.tidy(clock.now(), false);
        const folders = ['profiles', 'quarantine', 'browser'].map((f) => sizeOf(join(o.folder, f)));
        const sizes = await Promise.all(folders);
        h.port('quotas').report(
          'browser',
          sizes.reduce((a, b) => a + b, 0),
        );
      });
      registerSystemJob('browser.version', 'daily@05:20', async () => {
        const { version } = made.running;
        if (version === null || clock.now() - made.usedAt > USED_MS) return;
        const signal = new AbortController().signal;
        const newer = await versionBehind({ http, clock, signal }, version);
        if (newer === null) return;
        const text = `Chrome on your Mac is ${version}. Version ${newer} came out more than two weeks ago: open Chrome once so that it updates.`;
        h.store.tx((t) => void noticeOnce(t, 'browser_old', text));
      });
    },
    work(h) {
      const made = browser;
      if (made === null) return Promise.resolve();
      begun = made.begin().catch((e: unknown) => h.log.error('browser.begin', e));
      unhook ??= h.store.onCommit((events) => {
        made.saw(events);
      });
      return begun;
    },
    async stop(deadline) {
      unhook?.();
      unhook = null;
      await browser?.stop(deadline, begun);
    },
  };
}

/** What the owner says on the card: at the Mac, or in the view. The look itself comes after this transaction. */
function answered(t: Tx, browser: Browser, card: CardRecord, answer: Json): 'final' | 'stays' {
  const { action, same } =
    typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? answer : ({} as JsonObject);
  if (action === 'give_up') {
    browser.challenges.giveUp(t, card.id);
    return 'final';
  }
  if (action !== 'done' && action !== 'done_at_mac')
    throw new XinuError('invalid_argument', 'this card takes "done_at_mac" and "give_up"');
  const tab = browser.challenges.ofCard(card.id);
  if (tab === null) throw new XinuError('conflict', 'the page of this card is gone');
  queueMicrotask(() => void browser.challenges.look(tab, { asked: 'owner', same: same === true }));
  return 'stays';
}

function tell(h: Host, health: HealthReports, state: 'ok' | 'degraded' | 'critical', text: string): void {
  h.store.tx((t) => {
    health.report(t, 'browser', state, ...(text === '' ? [] : [text]));
    if (state !== 'ok') noticeOnce(t, 'browser_off', text);
  });
}
/** One card for one state of things, and none beside an open one with the same words. */
function noticeOnce(t: Tx, code: string, text: string): void {
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') = ? AND json_extract(body, '$.text') = ?`,
    )
    .get([code, text]);
  if (open === undefined) putNotice(t, { code, text });
}
const spacesIn = (h: Host): { id: string; name: string }[] =>
  h.store
    .readTx((r) => r.prepare('SELECT DISTINCT space FROM threads UNION SELECT space FROM accounts').all())
    .map((row) => String(row['space']))
    .toSorted()
    .map((id) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) }));
