import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../browser/service.ts';
import type { NamedAccount } from '../../browser/new-site.ts';
import type { Site } from '../../browser/sites.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import { nameOf } from '../../browser/their-sites.ts';
import type { SignInFailure, SignInResult } from '../../browser/types.ts';
import type { SignInOf } from '../../credentials/rows.ts';
import { XinuError, withMore } from '../../errors.ts';
import { NEEDS_CHROME, NO_SITES } from '../browser/not-yet.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';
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
  /** Nothing was begun, also where the owner had allowed it: from an error that does not say so the engine ends the run. */
  const refused = (note: string): ToolResult => ({
    ...answer({ ok: false, reason: 'needs_owner' }, null, note),
    applied: false,
  });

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

  async function signIn(account: string, ctx: ToolContext): Promise<ToolResult> {
    const { runId, space, signal } = ctx;
    // Until a way of code has the login, no more than a page was opened, and a failure says that nothing was done.
    let isBare = true;
    const failed = (e: unknown): unknown =>
      isBare && e instanceof XinuError ? withMore(e, { applied: false }) : e;
    let site: Site;
    try {
      site = browser.siteFor(account, { runId, space, signingIn: true });
    } catch (e) {
      throw failed(e);
    }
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
    const tab = await browser
      .take({ runId, space, as: { account }, signingIn: true }, { signal })
      .catch((e: unknown) => {
        throw failed(e);
      });
    try {
      if (await browser.isSignedIn(tab, site, signal))
        return answer({ ok: true, how: 'already_signed_in' }, tab);
      // Code sends a login once in a run, whatever the bot asks for (L18, rule 27). After that it is the owner's own turn.
      const tried = `${runId} ${account}`;
      // From here on nobody counts as signed in there, also when a way of code comes before the owner's hand.
      if (p.tiers().length > 0) browser.sites.begins(account);
      const isOut = sent.has(tried) || isSent(p.outcome({ run: runId, account }));
      for (const t of isOut ? [] : p.tiers()) {
        isBare = false;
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
      throw failed(e);
    }
  }

  /** The account that this run may use there, or what only the owner can say. */
  function accountOf(args: unknown, { space, runId }: ToolContext): string | ToolResult {
    const { account, site, another } = asked(args);
    if (account !== null) return account;
    const chosen = browser.chooseSite(space, site, { runId, another });
    if (chosen === null) return refused(NOT_THEIRS);
    return 'which' in chosen ? severalAt(chosen.which) : chosen.account;
  }
  function signOut(args: unknown, ctx: ToolContext): ToolResult {
    const { space, runId } = ctx;
    const account = ctx.approved?.target['account'];
    // Only the login on the sheet or the recorded order can end. A choice may have changed meanwhile.
    if (typeof account !== 'string' || ctx.approved?.target['ends'] !== true) {
      const { site, account: given } = asked(args);
      if (given !== null) return refused(NO_LOGIN);
      const choice = browser.loginToEnd({ space, runId, origin: site });
      if (choice === null) return refused(NO_LOGIN);
      return 'which' in choice
        ? severalAt(choice.which)
        : refused('the choice changed: ask again for this login');
    }
    const { label, origin } = browser.sites.need(account, { runId, space, signingIn: true });
    if (browser.doorTo({ space, runId, origin }).door !== 'there') return refused(NO_LOGIN);
    browser.endLogin(account);
    return {
      ...{ content: [{ type: 'text', text: JSON.stringify({ ok: true, ended: label, note: ENDED }) }] },
      ...{ origin: 'system', labels: NONE },
    };
  }

  /** What a call would do. For what is new or ends the policy asks whether the owner has ordered it. */
  function stated(op: string, args: unknown, ctx: ToolContext): ActionFacts {
    if (op === 'sites' || !p.canClaim()) return factsOf({}, 'The sites of the owner');
    const { account, site, another } = asked(args);
    const target = account === null ? { site } : { account };
    const { runId, space } = ctx;
    if (op === 'sign_out') {
      const choice = account === null ? browser.loginToEnd({ runId, space, origin: site }) : { account };
      if (choice === null || 'which' in choice) return factsOf(target, 'Looking for your login');
      const { origin, label } = browser.sites.need(choice.account, { runId, space, signingIn: true });
      const { door, place } = browser.doorTo({ space, origin, runId });
      if (door !== 'there') return factsOf(target, 'Looking for your login');
      const where = nameOf({ origin, name: label });
      return {
        ...factsOf({ account: choice.account, ends: true }, `Your login at ${where} is no longer used`),
        account: choice.account,
        ...(place === null ? {} : { sites: place }),
      };
    }
    if (account === null) {
      const origin = site;
      const { door, place } = browser.doorTo({ space, origin, runId, another });
      const at = place === null ? {} : { sites: place };
      if (door === 'new')
        return { ...factsOf({ ...target, isNew: true }, `You sign in at ${origin} for this bot`), ...at };
    }
    const way = wayFor(args, ctx);
    return {
      ...factsOf(
        way?.use?.target ?? target,
        way?.use?.payload ?? 'Sign in with what is stored for this account',
      ),
      account: way?.use?.account ?? account,
      risks: way?.asks === true ? ['credential_release'] : [],
    };
  }

  return {
    name: SIGN_IN_TOOL,
    description:
      'Logins by account or site (https://name). sign_in: by the owner, gives a `tab`; `another`: one more. sites lists.',
    load: 'always',
    operations: {
      sign_in: {
        schema: {
          type: 'object',
          properties: { ...WHERE, another: { type: 'boolean' } },
          ...{ additionalProperties: false },
        },
        effect: (args, ctx) => (wayFor(args, ctx)?.asks === true ? 'external_effect' : 'internal_write'),
        deletes: false,
        ...{ labels: { readsPrivate: false, returnsUntrusted: false }, timeoutMs: TIMEOUT_MS },
      },
      sign_out: {
        schema: { type: 'object', properties: WHERE, additionalProperties: false },
        effect: 'internal_write',
        deletes: false,
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      sites: {
        schema: { type: 'object', properties: {}, additionalProperties: false },
        effect: 'read',
        labels: { readsPrivate: true, returnsUntrusted: false },
      },
    },
    notYet: { sites: NO_SITES, chrome: NEEDS_CHROME },
    summary: (op) => SUMMARIES[op] ?? 'Signing in to a site',
    facts: (op, args, ctx) => Promise.try(() => stated(op, args, ctx)),
    async run(op, args, ctx) {
      if (op === 'sites') {
        const sites = browser.theirSites(ctx.runId).map((s) => ({ site: s.origin, name: nameOf(s) }));
        return {
          content: [{ type: 'text', text: JSON.stringify({ sites, note: FINDING }) }],
          origin: 'system',
          labels: NONE,
        };
      }
      if (!p.canClaim())
        throw new XinuError(
          'unsupported',
          'connections to sites are not in this build yet, so nobody can sign in',
          { notYet: 'sites' },
        );
      if (op === 'sign_out') return signOut(args, ctx);
      const account = accountOf(args, ctx);
      if (typeof account !== 'string') return account;
      return signIn(account, ctx);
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
const WHERE = {
  account: { type: 'string', maxLength: 64 },
  site: { type: 'string', maxLength: 300 },
} as const;
const SUMMARIES: Readonly<Record<string, string>> = {
  sign_out: 'Ending a login at a site',
  sites: 'Looking for a site of yours',
};
const factsOf = (target: JsonObject, words: string): ActionFacts => ({
  ...{ subject: null, risks: [], target, account: null, machine: 'host' },
  payload: new TextEncoder().encode(words),
});
const NOT_THEIRS =
  'the owner alone connects a new site, and in this work they have written nothing themself or somebody else had a word: tell them, and they can ask for it in a new chat';
const NO_LOGIN = 'no login of theirs is used by you there, so there is nothing to end';
const ENDED =
  'it is no longer used: tell the owner in one sentence, and that they can sign in there once more to take it back';
const FINDING =
  'for “my bank” and the like take the one that fits; if none does, look in their mail, and if two do, ask once which. `another`: true only for a further login that they want';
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
