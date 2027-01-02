import type { VaultUseTarget } from '@xinu/proto';
import type {} from '../../credentials/codes-module.ts';
import { registerSignInTier } from '../../browser/module.ts';
import { Fill } from '../../credentials/fill.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import { onRunOver, onWorkOver } from '../../engine/registry.ts';
import { type Reader, readAction, readRun } from '../../engine/rows.ts';
import type { Action, Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { registerFacts, registerHelperGated } from '../../policy/index.ts';
import { insideQuotes } from '../../policy/outside-name.ts';
import { Registry } from '../../registry.ts';
import type { Tx } from '../../store/index.ts';
import type {} from '../../tools/shell/module.ts';
import { SIGN_IN_TOOL } from '../../tools/sign-in/sign-in-tool.ts';
import type { ToolResult } from '../../tools/types.ts';
import { vaultTalk } from '../visibility.ts';
import type {} from '../../web/module.ts';
import { Http } from '../../web/http.ts';
import { Giver } from './give.ts';
import { HeldValues } from './held.ts';
import { itemsFor, useOf } from './items.ts';
import { type Offered, Offers } from './offers.ts';
import { loginFor } from './plan.ts';
import type { WantedBy } from './port.ts';
import { Reads } from './read-now.ts';
import { endLeftUses, usesSince } from './rows.ts';
import { type UseParts, VaultSignIn } from './sign-in.ts';
import { VAULT_USE } from './switch.ts';
import { VAULT_TOOL, vaultTool } from './tool.ts';
import { CODE_KINDS, TypedCodes } from '../sinks/page.ts';
import { standIn } from '../chip.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** More uses of one item in an hour are told to the owner. */
const MANY = 10;

export interface VaultUseOptions {
  /** For tests. Else it is as the switch says. */
  isOpen?: boolean;
  /** For tests: what types a login into a page, where there is no Chrome. */
  fill?: UseParts['fill'];
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}

const others = new Registry<string, WantedBy>('tool that uses the vault');
type Used = Pick<Action, 'tool' | 'target'>;
const useIn = ({ tool, target }: Used): VaultUseTarget | null =>
  (tool === SIGN_IN_TOOL || tool === VAULT_TOOL || others.get(tool) !== undefined) &&
  typeof target['item'] === 'string'
    ? (target as unknown as VaultUseTarget)
    : null;

/** Lets a bot use a login that the owner keeps, without ever having it (L82a). */
export function vaultUseModule(o: VaultUseOptions = {}): DaemonModule {
  const isOpen = (): boolean => o.isOpen ?? VAULT_USE.open;
  let signIn: VaultSignIn | null = null;
  let begun = 0;
  let held: HeldValues | null = null;
  return {
    name: 'vault_use',
    core: false,
    requires: ['audit', 'policy', 'spaceContext', 'toolRegistry', 'vaultFiles', 'blobs', 'redactor'],
    wants: ['signInBrowser', 'guardedDialer', 'commands', 'addressRecord', 'documentWork'],
    wire(h) {
      begun = h.clock.now();
      const helper = () => h.optional('helper');
      const offers = new Offers({ clock: () => h.clock, helper });
      const values = (held = new HeldValues({ clock: h.clock, log: h.log, store: () => h.store, helper }));
      const reads = new Reads(() => h.port('redactor'));
      const made = (): VaultSignIn => (signIn ??= signInOn(h, { offers, held: values }, o.fill));

      const giver = (): Giver =>
        new Giver({
          ...{ clock: h.clock, newId: idMaker(h.clock), store: () => h.store, helper, offers, held: values },
          ...{ audit: () => h.port('audit'), policy: () => h.port('policy') },
          used: (t, item) => {
            tellOfMany(t, item, h.clock.now());
          },
        });
      const { ca } = o;
      const http = new Http({
        ...{ clock: h.clock, dialer: () => h.port('guardedDialer') },
        ...(ca === undefined ? {} : { ca }),
      });
      const typed = new TypedCodes();
      // What the owner let go into a field of its own site is as fixed as a value of the plan.
      h.extend('signInBrowser', (b) => {
        b.registerPlanned(typed.isIts);
      });
      onRunOver((_, runId) => {
        typed.over(runId);
      });
      h.provide('vaultCodes', {
        at: (r, runId, origin, among) =>
          !isOpen()
            ? []
            : itemsFor(r, readRun(r, runId)).flatMap(({ item, kind, title, hint, places }) =>
                among.includes(item) &&
                CODE_KINDS.includes(kind) &&
                places.some((p) => (p.kind === 'site' || p.kind === 'service') && p.origin === origin)
                  ? [{ item, title: standIn(kind, title, hint) }]
                  : [],
              ),
        isIn: typed.isIn,
      });
      h.extend('toolRegistry', (r) => {
        r.register(
          vaultTool({
            ...{ store: () => h.store, http, giver, commands: () => h.optional('commands') },
            commandsReady: () => h.need('core-shell'),
            addresses: () => h.port('addressRecord'),
            ...{ typed, browser: () => h.optional('signInBrowser') },
            contextOf: (runId) => h.port('spaceContext').of(runId),
            documents: { work: () => h.port('documentWork'), keeps: () => h.port('vaultFiles') },
            blobs: () => h.port('blobs'),
            reads,
            // Without Xinu Host there is no vault.
            isOpen,
          }),
        );
      });
      registerFacts(VAULT_TOOL, '*', []);
      registerHelperGated(VAULT_TOOL, 'use', null);
      registerHelperGated(VAULT_TOOL, 'read', null);

      registerSignInTier({
        tier: 1,
        // Without Xinu Host there is no vault, and the owner signs in by hand.
        uses: (a) => (isOpen() && isThere(h) ? made().uses(a) : null),
        run: (a) => (isOpen() ? made().run(a) : Promise.resolve({ ok: false, reason: 'needs_owner' })),
      });

      h.provide('vaultUse', {
        isOpen,
        uses(tool, by) {
          others.add(tool, by);
        },
        giver,
        isUse: (a) => useIn(a) !== null,
        async beforeCard(actionId) {
          const a = h.store.readTx((r) => readAction(r, actionId));
          const target = useIn(a);
          if (target === null) return;
          const login = h.store.readTx((r) => (others.get(a.tool) ?? wantedIn(h))(r, a, target));
          if (!isOpen() || login === null)
            throw new XinuError('conflict', 'this may not be used now: ask once more');
          await offers.make(a, login);
        },
        shown: (r, a) => (useIn(a) === null ? null : offers.shown(r, a.id)),
        allowed(a, wrap) {
          if (useIn(a) !== null) offers.take(a.id, wrap);
        },
        fill: (text, by) => reads.fill(text, by),
        isRead: (thread) => reads.isRead(thread),
        holds: values.holds,
        scrub(run, content) {
          dropPictures(h, content);
          return values.scrub(run, content);
        },
      });

      onWorkOver((t, root) => {
        values.over(t, root);
        reads.over(t, root);
      });
    },
    work(h) {
      h.store.tx((t) => {
        endLeftUses(t, h.clock.now(), begun);
      });
      held?.begin();
      return Promise.resolve();
    },
    stop: () => held?.stop() ?? Promise.resolve(),
  };
}

/** Nobody can look for a login in a picture, so one that is held back is not kept either (rule 35). */
function dropPictures(h: Host, content: ToolResult['content']): void {
  const pictures = new Set(content.flatMap((b) => (b.type === 'image' ? [b.blob] : [])));
  if (pictures.size === 0) return;
  try {
    h.store.tx((t) => {
      for (const sha256 of pictures) h.port('blobs').dropUnused(t, sha256);
    });
  } catch (e) {
    // Nothing names it any more, so the sweep takes it later.
    h.log.error('vault.picture', e);
  }
}

const isThere = (h: Host): boolean => (h.optional('hostStatus')?.health() ?? null) !== null;

/** Nobody has to sign in there: it was done, or this run may not use the connection, which the tool itself says. */
function isClosed(h: Host, account: string, { id, space }: Pick<Run, 'id' | 'space'>): boolean {
  const { sites } = h.port('signInBrowser');
  try {
    return sites.need(account, { runId: id, space, signingIn: true }).isSignedIn;
  } catch (e) {
    if (e instanceof XinuError) return true;
    throw e;
  }
}

const wantedIn =
  (h: Host): WantedBy =>
  (r, a, target) =>
    wanted(r, h, a, target);
/** What the action uses, as it is now. */
function wanted(r: Reader, h: Host, a: Action, target: VaultUseTarget): Offered | null {
  if (a.tool === VAULT_TOOL) {
    const run = readRun(r, a.runId);
    const use = useOf(r, run, { item: target.item, fields: target.fields, place: target.place });
    return use?.version === target.version ? use : null;
  }
  const site = target.place.kind === 'site' ? target.place.origin : '';
  const login = loginFor(r, { runId: a.runId, account: target.account ?? null, site }, (account, run) =>
    isClosed(h, account, run),
  );
  return login?.item === target.item && login.version === target.version ? login : null;
}

function signInOn(h: Host, own: Pick<UseParts, 'offers' | 'held'>, fill?: UseParts['fill']): VaultSignIn {
  const browser = h.port('signInBrowser');
  return new VaultSignIn({
    ...{ clock: h.clock, log: h.log, newId: idMaker(h.clock), ...own },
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
export function tellOfMany(t: Tx, item: string, now: number): void {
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
  // What only one talk may show is named in no other.
  const talk = vaultTalk(t, item);
  const threadId = talk === '' ? noticeThread(t, [space]) : talk;
  if (threadId !== null) putNotice(t, { code: 'vault_many_uses', text, threadId });
}
