import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../browser/service.ts';
import type { NamedAccount } from '../../browser/new-site.ts';
import type { Site } from '../../browser/sites.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { SignInFailure, SignInResult } from '../../browser/types.ts';
import type { SignInOf } from '../../credentials/rows.ts';
import { XinuError } from '../../errors.ts';
import { NEEDS_CHROME, NO_SITES } from '../browser/not-yet.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import { NONE } from '../labels.ts';

export const SIGN_IN_TOOL = 'sign_in';
const TIMEOUT_MS = 17 * 60_000;

export type { SignInFailure, SignInResult } from '../../browser/types.ts';
/** A way to sign in without the owner's hands: the stored password (L18a), or a broker (L18b). */
export interface SignInTier {
  tier: 1 | 2;
  /**
   * What it would use for this call, before anything is judged: null when it has nothing for it. A way without this is
   * asked about each time.
   */
  uses?(o: { runId: string; account: string | null; site: string }): SignInUse | null;
  /** `actionId`: empty when nobody was asked. */
  run(a: {
    actionId: string;
    leaseId: string;
    accountId: string;
    runId: string;
    /** Where the site begins a sign-in, by what is known of it. */
    signInUrl: string;
    signal: AbortSignal;
  }): Promise<SignInResult>;
}
export interface SignInUse {
  /** Whether the owner approves this very act first. */
  asks: boolean;
  account: string | null;
  target: JsonObject;
  payload: string;
}
export interface SignInParts {
  browser: Browser;
  /** Whether anybody can say whose account it is (L36a). */
  canClaim(): boolean;
  /** How code signed the owner in: for this card, or of a run at this account. Null: it did not. */
  outcome(of: SignInOf): 'ok' | SignInFailure | null;
  /** In the order in which they are tried. */
  tiers(): readonly SignInTier[];
}

/** Signs in to a site: by what is stored, where that is built, and else by the owner's own hand (rule 32). */
export function signInTool(p: SignInParts): Tool {
  const { browser } = p;
  const held = new Map<string, { tab: OpenTab; cardId: string; site: Site }>();
  /** Runs in which a way of `tiers` sent a login that did not surely work, with the account. */
  const sent = new Set<string>();

  /** The first way that has something for this call. Null: only the owner's own hand is left. */
  const wayFor = (args: unknown, { runId }: ToolContext): { asks: boolean; use: SignInUse | null } | null => {
    const tiers = p.tiers();
    if (tiers.length === 0) return null;
    const { account, site } = asked(args);
    for (const t of tiers) {
      if (t.uses === undefined) return { asks: true, use: null };
      const use = t.uses({ runId, account, site });
      if (use !== null) return { asks: use.asks, use };
    }
    return null;
  };

  const answer = (r: SignInResult, tab: OpenTab | null, note?: string): ToolResult => {
    const said = { ...r, ...(tab === null ? {} : { tab: tab.id }), ...(note === undefined ? {} : { note }) };
    return {
      ...{ content: [{ type: 'text', text: JSON.stringify(said) }], origin: 'system', labels: NONE },
      ...(r.ok ? {} : { isError: true }),
    };
  };

  function waits(
    tab: OpenTab,
    site: Site,
    { cardId, until }: { cardId: string; until: number },
    ctx: ToolContext,
  ): ToolResult {
    held.set(ctx.stepId, { tab, cardId, site });
    const note = `the owner has a card to sign in to ${site.label}; this goes on by itself when they have tapped Done there`;
    return {
      ...answer({ ok: true, how: 'owner' }, tab),
      content: [{ type: 'text', text: JSON.stringify({ tab: tab.id, waits: 'sign_in', note }) }],
      wait: { needs: 'sign_in', card: cardId, expiresAt: until },
    };
  }

  async function signIn(site: Site, ctx: ToolContext): Promise<ToolResult> {
    const { account } = site;
    const { runId, space, signal } = ctx;
    // The owner said something else while the card was open, and the bot asks once more: it is the same card.
    const [open] = browser.tabs
      .ofRun(runId)
      .filter((o) => ['owner_sign_in', 'fill'].includes(o.hold ?? ''))
      .filter((o) => o.as !== 'public' && o.as.account === account);
    if (open !== undefined && browser.challenges.isWaiting(open.id)) {
      if (!(await browser.challenges.look(open.id, { asked: 'run' })))
        return waits(open, site, browser.challenges.signIn(open, site), ctx);
      await browser.signedIn(open);
      return answer({ ok: true, how: 'owner' }, open);
    }
    if (open !== undefined) await browser.drop(open);
    await browser.doorOver(account, signal);
    const tab = await browser.take({ runId, space, as: { account }, signingIn: true }, { signal });
    try {
      if (await browser.isSignedIn(tab, site, signal))
        return answer({ ok: true, how: 'already_signed_in' }, tab);
      // Code sends a login once in a run, whatever the bot asks for (L18, rule 27). After that it is the owner's own turn.
      const tried = `${runId} ${account}`;
      // From here on nobody counts as signed in there, also when a way of code comes before the owner's hand.
      if (p.tiers().length > 0) browser.sites.begins(account);
      const isOut = sent.has(tried) || isSent(p.outcome({ run: runId, account }));
      for (const t of isOut ? [] : p.tiers()) {
        const r = await t.run({
          ...{ actionId: ctx.key ?? '', leaseId: tab.id, accountId: account },
          ...{ runId, signInUrl: site.signInUrl, signal },
        });
        if (r.ok) return { ...answer(r, tab), receipt: receipt(r.how, ctx) };
        if (isSent(r.reason)) sent.add(tried);
        if (r.reason === 'rejected') browser.refused(account);
        if (r.reason !== 'needs_owner') {
          await browser.drop(tab);
          return { ...answer(r, null), applied: false };
        }
      }
      return waits(tab, site, await browser.bySignIn(tab, site, signal), ctx);
    } catch (e) {
      await browser.drop(tab);
      throw e;
    }
  }

  return {
    name: SIGN_IN_TOOL,
    description:
      'The owner signs in by hand: `account`, or `site` as https://name (`another`: one more). Gives a `tab`.',
    load: 'always',
    operations: {
      sign_in: {
        schema: {
          type: 'object',
          properties: {
            account: { type: 'string', maxLength: 64 },
            site: { type: 'string', maxLength: 300 },
            another: { type: 'boolean' },
          },
          ...{ additionalProperties: false },
        },
        effect: (args, ctx) => (wayFor(args, ctx)?.asks === true ? 'external_effect' : 'internal_write'),
        deletes: false,
        ...{ labels: { readsPrivate: false, returnsUntrusted: false }, timeoutMs: TIMEOUT_MS },
      },
    },
    notYet: { sites: NO_SITES, chrome: NEEDS_CHROME },
    summary: () => 'Signing in to a site',
    facts(_op, args, ctx) {
      const { account, site } = asked(args);
      const way = wayFor(args, ctx);
      const payload = new TextEncoder().encode(
        way?.use?.payload ?? 'Sign in with what is stored for this account',
      );
      return Promise.resolve({
        ...{
          subject: null,
          target: way?.use?.target ?? (account === null ? { site } : { account }),
          account: way?.use?.account ?? account,
          machine: 'host',
          payload,
        },
        risks: way?.asks === true ? ['credential_release'] : [],
      });
    },
    async run(_op, args, ctx) {
      if (!p.canClaim())
        throw new XinuError(
          'unsupported',
          'connections to sites are not in this build yet, so nobody can sign in',
          { notYet: 'sites' },
        );
      const { space, runId } = ctx;
      const { account: given, site, another } = asked(args);
      const chosen =
        given === null ? browser.chooseSite(space, site, { runId, another }) : { account: given };
      if (chosen === null) return answer({ ok: false, reason: 'needs_owner' }, null, UNNAMED);
      if ('which' in chosen) return severalAt(chosen.which);
      return signIn(browser.siteFor(chosen.account, { runId, space, signingIn: true }), ctx);
    },
    async resume(_op, _args, _ctx, end) {
      const h = held.get(end.stepId);
      const { challenges } = browser;
      if (h !== undefined && challenges.isWaiting(h.tab.id) && end.by !== 'expired') {
        // The run asks here. What the owner said on the card has been looked at for them.
        if (end.by !== 'owner_message') await challenges.look(h.tab.id, { asked: 'run' });
        if (challenges.isWaiting(h.tab.id)) {
          const note = `the owner has not signed in to ${h.site.label} yet: they do it on that page and tap Done on its card; sign_in waits for that again`;
          return answer({ ok: false, reason: 'needs_owner' }, null, note);
        }
      }
      held.delete(end.stepId);
      // Told from what is written, whether this process saw the end of the card or the daemon began anew meanwhile.
      const card = end.asked.at(-1);
      const went = card === undefined ? null : p.outcome({ card });
      const isThere = h !== undefined && challenges.endOf(h.cardId) !== 'lost';
      if (went === 'ok') {
        if (!isThere) return answer({ ok: true, how: 'owner' }, null, NO_TAB);
        try {
          await browser.signedIn(h.tab);
        } catch {
          return answer({ ok: true, how: 'owner' }, null, NO_TAB);
        }
        return answer({ ok: true, how: 'owner' }, h.tab);
      }
      if (isThere) await browser.drop(h.tab);
      const reason = went ?? (end.by === 'expired' ? 'expired' : 'challenge_lost');
      const note = reason === 'unconfirmed' ? SENT : reason === 'challenge_lost' ? LOST : undefined;
      return answer({ ok: false, reason }, null, note);
    },
  };
}
/** Only the owner can say which one. The names are those that they gave, and all are of this bot. */
const severalAt = (accounts: readonly NamedAccount[]): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify({ ...ASK_WHICH, accounts }) }], origin: 'system' },
  ...{ labels: NONE, isError: true, applied: false },
});
/** One of the two. Of an address only its site counts. */
function asked(args: unknown): { account: string | null; site: string; another: boolean } {
  const { account, site, another = false } = args as { account?: string; site?: string; another?: boolean };
  if ((account === undefined) === (site === undefined))
    throw new XinuError('invalid_argument', 'give either account or site');
  return { account: account ?? null, site: URL.parse(site ?? '')?.origin ?? '', another };
}
const UNNAMED =
  'the owner has not named this site and keeps no login for it: ask them for its address, or whether you should sign in there';
const ASK_WHICH = {
  ...{ ok: false, reason: 'needs_owner' },
  note: 'the owner has several accounts there: ask them once in the chat which one, by these names, then call again with `account`',
};
const LOST = 'the browser ended while the owner was signing in: ask once more';
const NO_TAB = 'the owner is signed in, and the page is closed: open the site with its account';
const SENT =
  'the login was sent and the page is gone, so nobody knows whether it worked: look before you ask again';
const isSent = (how: 'ok' | SignInFailure | null): boolean => how === 'rejected' || how === 'unconfirmed';
const receipt = (how: string, ctx: ToolContext) => ({
  ...{ level: 'read_back' as const, ref: { how }, at: ctx.clock.now() },
});
