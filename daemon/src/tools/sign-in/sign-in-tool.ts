import type { Browser } from '../../browser/service.ts';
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
  run(a: { actionId: string; leaseId: string; accountId: string }): Promise<SignInResult>;
}
export interface SignInParts {
  browser: Browser;
  /** Whether anybody can say whose account it is (L36a). */
  canClaim(): boolean;
  /** How code signed the owner in: for this card, for the last one of a run, or of a run at this account. Null: it did not. */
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

  const answer = (r: SignInResult, tab: OpenTab | null, note?: string): ToolResult => {
    const said = { ...r, ...(tab === null ? {} : { tab: tab.id }), ...(note === undefined ? {} : { note }) };
    return {
      ...{ content: [{ type: 'text', text: JSON.stringify(said) }], origin: 'system', labels: NONE },
      ...(r.ok ? {} : { isError: true }),
    };
  };

  /** The page is gone. What code knows of the sign-in holds all the same. */
  const without = (how: 'ok' | SignInFailure | null): ToolResult => {
    if (how === 'ok') return answer({ ok: true, how: 'owner' }, null, NO_TAB);
    return answer({ ok: false, reason: how ?? 'challenge_lost' }, null, how === 'unconfirmed' ? SENT : LOST);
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
      wait: { needs: 'sign_in', expiresAt: until },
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
        return waits(open, site, browser.challenges.signIn(open, account), ctx);
      await browser.signedIn(open);
      return answer({ ok: true, how: 'owner' }, open);
    }
    if (open !== undefined) await browser.drop(open);
    const tab = await browser.take({ runId, space, as: { account }, signingIn: true }, { signal });
    try {
      if (await browser.isSignedIn(tab, site, signal))
        return answer({ ok: true, how: 'already_signed_in' }, tab);
      // Code sends a login once in a run, whatever the bot asks for (L18, rule 27). After that it is the owner's own turn.
      const tried = `${runId} ${account}`;
      const isOut = sent.has(tried) || isSent(p.outcome({ run: runId, account }));
      for (const t of isOut ? [] : p.tiers()) {
        const r = await t.run({ actionId: ctx.key ?? '', leaseId: tab.id, accountId: account });
        if (r.ok) return { ...answer(r, tab), receipt: receipt(r.how, ctx) };
        if (isSent(r.reason)) sent.add(tried);
        if (r.reason === 'rejected') browser.sites.refused(account);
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
      'The owner signs in to a site by hand: `account` of its connection, or `site` as https://name. Gives a `tab`.',
    load: 'always',
    operations: {
      sign_in: {
        schema: {
          type: 'object',
          properties: {
            account: { type: 'string', maxLength: 64 },
            site: { type: 'string', maxLength: 300 },
          },
          ...{ additionalProperties: false },
        },
        effect: () => (p.tiers().length === 0 ? 'internal_write' : 'external_effect'),
        ...{ labels: { readsPrivate: false, returnsUntrusted: false }, timeoutMs: TIMEOUT_MS },
      },
    },
    notYet: { sites: NO_SITES, chrome: NEEDS_CHROME },
    summary: () => 'Signing in to a site',
    facts(_op, args) {
      const { account, site } = asked(args);
      const payload = new TextEncoder().encode('Sign in with what is stored for this account');
      return Promise.resolve({
        ...{
          subject: null,
          target: account === null ? { site } : { account },
          account,
          machine: 'host',
          payload,
        },
        risks: p.tiers().length === 0 ? [] : ['credential_release'],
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
      const { account: given, site } = asked(args);
      const account = given ?? browser.ensureSite(space, site, { runId });
      if (account === null) return answer({ ok: false, reason: 'needs_owner' }, null, UNNAMED);
      return signIn(browser.siteFor(account, { runId, space, signingIn: true }), ctx);
    },
    async resume(_op, _args, ctx, end) {
      const h = held.get(end.stepId);
      // The daemon began anew meanwhile. The sign-in itself may have come to its end before that.
      if (h === undefined) return without(p.outcome({ run: ctx.runId }));
      const { tab, cardId, site } = h;
      const { challenges } = browser;
      if (challenges.isWaiting(tab.id) && end.by !== 'expired') {
        // The run asks here. What the owner said on the card has been looked at for them.
        if (end.by !== 'owner_message') await challenges.look(tab.id, { asked: 'run' });
        if (challenges.isWaiting(tab.id)) {
          const note = `the owner has not signed in to ${site.label} yet: they do it on that page and tap Done on its card; sign_in waits for that again`;
          return answer({ ok: false, reason: 'needs_owner' }, null, note);
        }
      }
      held.delete(end.stepId);
      const how = challenges.endOf(cardId);
      if (how === 'solved') {
        try {
          await browser.signedIn(tab);
        } catch {
          return answer({ ok: true, how: 'owner' }, null, NO_TAB);
        }
        return answer({ ok: true, how: 'owner' }, tab);
      }
      const went = p.outcome({ card: cardId });
      if (how === 'lost') return without(went);
      await browser.drop(tab);
      // The phone says the same: a login that was sent may have worked, whoever ended the card then.
      if (went === 'unconfirmed') return without(went);
      const reason = challenges.wasGivenUp(cardId) ? 'denied' : 'expired';
      return answer({ ok: false, reason }, null);
    },
  };
}
/** One of the two. Of an address only its site counts. */
function asked(args: unknown): { account: string | null; site: string } {
  const { account, site } = args as { account?: string; site?: string };
  if ((account === undefined) === (site === undefined))
    throw new XinuError('invalid_argument', 'give either account or site');
  return { account: account ?? null, site: URL.parse(site ?? '')?.origin ?? '' };
}
const UNNAMED =
  'the owner has not named this site and keeps no login for it: ask them for its address, or whether you should sign in there';
const LOST = 'the browser ended while the owner was signing in: ask once more';
const NO_TAB = 'the owner is signed in, and the page is closed: open the site with its account';
const SENT =
  'the login was sent and the page is gone, so nobody knows whether it worked: look before you ask again';
const isSent = (how: 'ok' | SignInFailure | null): boolean => how === 'rejected' || how === 'unconfirmed';
const receipt = (how: string, ctx: ToolContext) => ({
  ...{ level: 'read_back' as const, ref: { how }, at: ctx.clock.now() },
});
