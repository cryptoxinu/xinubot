import type { VaultUseTarget } from '@xinu/proto';
import type {} from '../../credentials/codes-module.ts';
import { registerSignInTier } from '../../browser/module.ts';
import { Fill } from '../../credentials/fill.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import { onRunEnd } from '../../engine/registry.ts';
import { type Reader, findRun, readAction } from '../../engine/rows.ts';
import type { Action, Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { insideQuotes } from '../../policy/outside-name.ts';
import { type Tx, openOf } from '../../store/index.ts';
import { SIGN_IN_TOOL } from '../../tools/sign-in/sign-in-tool.ts';
import { Offers } from './offers.ts';
import { type LoginUse, loginFor } from './plan.ts';
import type {} from './port.ts';
import { endLeftUses, holdsValues, usesSince } from './rows.ts';
import { scrubbed } from './scrub.ts';
import { type UseParts, VaultSignIn } from './sign-in.ts';
import { VAULT_USE } from './switch.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** More uses of one item in an hour are told to the owner. */
const MANY = 10;

export interface VaultUseOptions {
  /** For tests. Else it is as the switch says. */
  isOpen?: boolean;
  /** For tests: what types a login into a page, where there is no Chrome. */
  fill?: UseParts['fill'];
}

type Used = Pick<Action, 'tool' | 'target'>;
const useIn = ({ tool, target }: Used): VaultUseTarget | null =>
  tool === SIGN_IN_TOOL && typeof target['item'] === 'string' ? (target as unknown as VaultUseTarget) : null;

/** Lets a bot use a login that the owner keeps, without ever having it (L82a). */
export function vaultUseModule(o: VaultUseOptions = {}): DaemonModule {
  const isOpen = (): boolean => o.isOpen ?? VAULT_USE.open;
  let signIn: VaultSignIn | null = null;
  let begun = 0;
  let isTidy = false;
  return {
    name: 'vault_use',
    core: false,
    requires: ['audit', 'policy'],
    wants: ['signInBrowser'],
    wire(h) {
      begun = h.clock.now();
      const helper = () => h.optional('helper');
      const offers = new Offers({ clock: () => h.clock, helper });
      const made = (): VaultSignIn => (signIn ??= signInOn(h, offers, o.fill));

      registerSignInTier({
        tier: 1,
        // Without Xinu Host there is no vault, and the owner signs in by hand.
        uses: (a) => (isOpen() && isThere(h) ? made().uses(a) : null),
        run: (a) => (isOpen() ? made().run(a) : Promise.resolve({ ok: false, reason: 'needs_owner' })),
      });

      h.provide('vaultUse', {
        isUse: (a) => useIn(a) !== null,
        async beforeCard(actionId) {
          const a = h.store.readTx((r) => readAction(r, actionId));
          const target = useIn(a);
          if (target === null) return;
          const login = h.store.readTx((r) => wanted(r, h, a, target));
          if (!isOpen() || login === null)
            throw new XinuError('conflict', 'this login may not be used now: ask once more');
          await offers.make(a, login);
        },
        shown: (r, a) => (useIn(a) === null ? null : offers.shown(r, a.id)),
        allowed(a, wrap) {
          if (useIn(a) !== null) offers.take(a.id, wrap);
        },
        holds: (root) => h.store.readTx((r) => holdsValues(r, root)),
        scrub: (root, content) => scrubbed(helper(), root, content),
      });

      onRunEnd((t, runId) => {
        const run = findRun(t, runId);
        if (run?.rootId !== runId || !holdsValues(t, runId)) return;
        openOf(t).afterCommit.push(() => {
          // It forgets by itself after a day.
          helper()
            ?.call('vault.run_end', { run: runId })
            .catch((e: unknown) => h.log.error('vault.run_end', e));
        });
      });
    },
    work(h) {
      if (isTidy) return Promise.resolve();
      isTidy = true;
      h.store.tx((t) => {
        endLeftUses(t, h.clock.now(), begun);
      });
      return Promise.resolve();
    },
  };
}

const isThere = (h: Host): boolean => (h.optional('hostStatus')?.health() ?? null) !== null;

/** Nobody has to sign in there: it was done, or this run may not use the connection, which the tool itself says. */
function isClosed(h: Host, account: string, { id, space }: Pick<Run, 'id' | 'space'>): boolean {
  const { sites } = h.port('signInBrowser');
  try {
    return sites.isConfirmed(sites.need(account, { runId: id, space, signingIn: true }));
  } catch (e) {
    if (e instanceof XinuError) return true;
    throw e;
  }
}

/** The login of the action, as it is now. */
function wanted(r: Reader, h: Host, a: Action, target: VaultUseTarget): LoginUse | null {
  const site = target.place.kind === 'site' ? target.place.origin : '';
  const login = loginFor(r, { runId: a.runId, account: target.account ?? null, site }, (account, run) =>
    isClosed(h, account, run),
  );
  return login?.item === target.item && login.version === target.version ? login : null;
}

function signInOn(h: Host, offers: Offers, fill?: UseParts['fill']): VaultSignIn {
  const browser = h.port('signInBrowser');
  return new VaultSignIn({
    ...{ clock: h.clock, log: h.log, newId: idMaker(h.clock), offers },
    ...{ store: () => h.store, helper: () => h.optional('helper'), codes: () => h.optional('signInCodes') },
    ...{ audit: () => h.port('audit'), policy: () => h.port('policy') },
    fill: fill ?? new Fill({ browser, clock: h.clock }),
    isClosed: (account, run) => isClosed(h, account, run),
    tabOf: (lease) => browser.tabs.all.find((tab) => tab.id === lease) ?? null,
    // The tab is not dark yet, and nobody is signed in there: that is no fault here.
    siteOf: ({ as, runId, space }) =>
      as === 'public' ? null : browser.siteFor(as.account, { runId, space, signingIn: true }),
    claim: (t, seen) => browser.sites.claim(t, seen),
    used: (t, item) => {
      tellOfMany(t, item, h.clock.now());
    },
  });
}

/** Once a day for one item. */
function tellOfMany(t: Tx, item: string, now: number): void {
  if (usesSince(t, item, now - HOUR_MS) <= MANY) return;
  const row = t.prepare('SELECT title, space FROM vault_items WHERE id = ?').get([item]);
  if (row === undefined) return;
  const space = String(row['space']);
  const text = `Your bots used “${insideQuotes(String(row['title']))}” more than ${MANY} times within an hour. If you do not want that, set it to “Never” in your vault.`;
  const told = t
    .prepare(
      `SELECT 1 FROM cards WHERE kind = 'notice' AND created_at > ? AND json_extract(body, '$.code') = 'vault_many_uses'
         AND json_extract(body, '$.text') = ? LIMIT 1`,
    )
    .get([now - DAY_MS, text]);
  if (told !== undefined) return;
  const threadId = noticeThread(t, [space]);
  if (threadId !== null) putNotice(t, { code: 'vault_many_uses', text, threadId });
}
