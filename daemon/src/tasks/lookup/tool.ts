import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';
import type { BrowserAct } from '../../browser/classify.ts';
import { type SiteChoice, accountsFor } from '../../browser/new-site.ts';
import type { Judged } from '../../browser/page/tab.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import { isWrittenIn } from '../../browser/their-sites.ts';
import type { Snapshot } from '../../browser/types.ts';
import { XinuError } from '../../errors.ts';
import type { NewId } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import { theirMessages } from '../../memory/pass/own-messages.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { AddressFacts } from '../../policy/types.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult, WaitEnd } from '../../tools/types.ts';
import type { Comparisons } from '../compare/make.ts';
import { type Offer, CASH, POINTS, TOTAL, freshFor, offerOf, wantsCode } from '../compare/offer.ts';
import { dropOffers, offersOf, putOffers } from '../compare/store.ts';
import type { TaskRun } from '../pick/runs.ts';
import { type NotChecked, SAID_WHY, type SaidWhy } from '../plan-types.ts';
import type { TaskJson } from '../schema/types.ts';
import type { Control } from '../learned/build.ts';
import { type SiteEntry, entryOf, searchLink } from '../sites/list.ts';
import { endTurn, takeTurn } from '../sites/pace.ts';
import type { AtSite, SiteSteps } from '../learned/book.ts';
import type { ReadByCode, WholePage } from '../learned/replay.ts';
import { ByCode, PROOF_MS, type Taken } from './by-code.ts';
import { requireSearch } from './control.ts';
import { AT_ONCE, type Desk, type SiteSource, type TaskAt, type Work } from './desk.ts';
import { type SignAt, codeState, linesSeen } from '../accounts/applied.ts';
import { accountIn } from '../accounts/named.ts';
import type { VaultCodesPort } from '../../vault/use/port.ts';
import { type CellAt, type PageLine, type RowAt, linesOf, rowsOf } from './page.ts';
import { PARTS, type Part, type Used, WAYS, type Way, isOtherField, isSame, spelt } from './planned.ts';

export const LOOKUP_TOOL = 'lookup';
/** So long a place waits for a tab or for its turn at the site. */
const LINE_MS = 15 * 60_000;
/**
 * So long a run waits for a sign-in or a puzzle when nothing else is left and the owner is there. The card stays open after
 * it. Work that began by itself waits as long as the card does, for the owner may be asleep.
 */
const OWNER_MS = 15 * 60_000;
const OPEN_MS = LINE_MS + 2 * 60_000;
const ACT_MS = 100_000;
const MOST_CHARS = 20_000;
const MOST_PIECES = 60;
const MOST_ROWS = 1_000;
const MOST_PAGES = 3;
const DAY_MS = 86_400_000;

export interface LookupParts {
  clock: Clock;
  newId: NewId;
  store(): Store;
  blobs(): BlobStore;
  /** Null: there is no browser in this daemon. */
  browser(): Browser | null;
  desk: Desk;
  sites: readonly SiteEntry[];
  comparisons: Comparisons;
  /** The ways through the sites that code has learned. */
  steps: SiteSteps;
  failed(what: string, e: unknown): void;
  /** The codes of the owner. Null: there is no vault in this daemon. */
  codes(): VaultCodesPort | null;
  /** The same without any value that this work was given out of the vault. */
  scrub(runId: string, text: string): Promise<string>;
}
interface FillArg {
  ref: string;
  input: string;
  part?: Part;
  as?: Way;
}
interface OpenArgs {
  source: string;
  signIn?: boolean;
  again?: boolean;
}
interface SearchArgs {
  source: string;
  snapshotId: string;
  fill: FillArg[];
  press: string;
}
interface ReadArgs {
  source: string;
  kind: string;
  row: RowAt;
  cells: Record<string, CellAt>;
  page?: number;
  more?: boolean;
  codeSign?: SignAt;
}
/** The code with which the record of the task reads the same reason (`rules/progress.ts`). */
const CODES: Readonly<Record<NotChecked, ErrorCode>> = {
  ...{ blocked: 'policy_blocked', sign_in: 'needs_sign_in', by_hand: 'unsupported', timed_out: 'timeout' },
  ...{ page_changed: 'tool_failed', nothing_found: 'not_found', busy: 'host_busy', budget: 'provider_quota' },
  no_answer: 'unreachable',
};
type At = AtSite;

const text = (maxLength: number): JsonObject => ({ type: 'string', maxLength });
const object = (properties: JsonObject, required: string[]): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const source = { ...text(120), description: 'A place of the task, as the owner calls it' };
const result = (labels: Labels, facts: JsonObject, page?: string): ToolResult => ({
  ...{ origin: 'untrusted', labels },
  content: [
    { type: 'text', text: JSON.stringify(facts) },
    ...(page === undefined ? [] : [{ type: 'text' as const, text: page }]),
  ],
});
const seenTime = (at: number): string => new Date(at).toISOString();
/** Whose prices a call wants. */
interface Whose {
  /** Null: those that everyone gets. Nothing: nobody said it, so whichever are there will do. */
  account?: string | null;
  /** For the bot, where it gets others than it asked for. */
  note?: string;
  /** The owner's own are wanted, and nobody knows with which account. */
  missing?: string;
}

/**
 * Looks things up at the places of a taught task (R-378, R-380). The model says which element is what. What is typed is a
 * value of the plan, what is read is read by code, and nothing here books, buys, sends or signs.
 */
export function lookupTool(p: LookupParts): Tool {
  const { desk, clock } = p;
  const browser = (): Browser => {
    const b = p.browser();
    if (b === null) throw new XinuError('unsupported', 'there is no browser in this daemon');
    return b;
  };
  const at = (ctx: ToolContext, name: string): At => {
    const x = p.store().readTx((r) => desk.at(r, ctx.runId, name));
    if (x.source === null) throw new XinuError('invalid_argument', 'say which place of the task');
    return { ...x, source: x.source };
  };
  const working = (ctx: ToolContext, name: string): At & { work: Work; tab: OpenTab } => {
    const x = at(ctx, name);
    const work = desk.find(ctx.runId, x.source.id);
    if (work?.tab == null || work.waits !== undefined)
      throw new XinuError('not_found', `${x.source.label} is not open: use lookup.open first`);
    if (byCode.isTooDear(work))
      throw ended(work, 'page_changed', 'Its page has changed, and finding the new way costs too much.');
    return { ...x, work, tab: browser().tabs.get(work.tab.id, ctx.runId) };
  };
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const stop = (): void => {
        timer.cancel();
        reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
      };
      const timer = clock.setTimer(ms, () => {
        signal.removeEventListener('abort', stop);
        resolve();
      });
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
  const ended = (w: Work, why: NotChecked, words: string, isOver = false): XinuError => {
    desk.end(w, why, isOver);
    return new XinuError(
      CODES[why],
      `${words} ${w.source.label} is over for this run and stands under "Not checked". Go on with the other places.`,
    );
  };

  // -- What is still fresh

  const isFor = ({ account, missing }: Whose, as: string | null): boolean =>
    missing === undefined && (account === undefined || account === as);
  /**
   * The one test of whether rows that were read before answer a call: at this place the same would be typed again, they are
   * those of the account that is asked for, and they are not too old (R-380, point 5). Where nothing was typed nobody can
   * tell what they answered.
   */
  function stillAnswer(
    rows: readonly Offer[],
    used: readonly Used[],
    { inputs }: TaskRun,
    whose: Whose,
  ): boolean {
    if (rows.length === 0 || used.length === 0 || !isSame(used, inputs)) return false;
    return rows.every((o) => o.freshUntil > clock.now() && isFor(whose, o.account));
  }
  /** The codes that go into a field of this place now. Rows of its open rate answer no more once there is one. */
  const codesAt = (runId: string, { origin, items = [] }: SiteSource): { item: string; title: string }[] =>
    items.length === 0 ? [] : p.store().readTx((r) => p.codes()?.at(r, runId, origin, items) ?? []);
  const hasNewCode = (rows: readonly Offer[], runId: string, s: SiteSource): boolean =>
    // Where they are signed in none is typed, so none can be new there.
    rows.some((o) => o.code === 'no' && o.account === null) && codesAt(runId, s).length > 0;
  /** Rows of the same task from the talk right before. */
  function keepFresh(ctx: ToolContext, { row, task }: TaskAt): void {
    const now = clock.now();
    p.store().tx((t) => {
      if (row.look !== undefined) return;
      const last = t
        .prepare(
          `SELECT x.run_id, x.plan FROM task_runs x JOIN runs r ON r.id = x.run_id
           WHERE r.thread_id = ? AND x.task = ? AND x.run_id <> ? AND x.created_at > ? ORDER BY x.rowid DESC LIMIT 1`,
        )
        .get([ctx.threadId, row.task, row.runId, now - DAY_MS]);
      const { look } = JSON.parse(String(last?.['plan'] ?? '{}')) as Pick<typeof row, 'look'>;
      if (last === undefined || look === undefined) return;
      const before = offersOf(t, String(last['run_id']));
      for (const s of task.sources) {
        const rows = before.filter((o) => o.source === s.id);
        const used = look.used[s.id] ?? [];
        const { origin } = s;
        if (origin === undefined || !stillAnswer(rows, used, row, {})) continue;
        // Whose they are has to be the account that the task names by now.
        if (s.account !== undefined && rows.some((o) => o.account !== s.account)) continue;
        if (hasNewCode(rows, ctx.runId, { ...s, origin })) continue;
        // They keep their time, and the page that proves them.
        putOffers(
          t,
          p.blobs(),
          rows.map((o) => ({ ...o, id: p.newId('ofr'), runId: row.runId })),
          now,
        );
        desk.note(t, ctx.runId, { ...s, origin }, { used });
      }
    });
  }

  // -- Opening a place

  /** The turn of this run at the site. What it waits for stands on its line. */
  async function takesTurn(w: Work, ctx: ToolContext): Promise<void> {
    const { origin } = w.source;
    const since = clock.now();
    for (;;) {
      const turn = p.store().tx((t) => {
        const now = clock.now();
        return takeTurn(t, origin, { runId: ctx.runId, now, entry: entryOf(p.sites, origin) });
      });
      if (turn === null) return;
      if (turn === 'day')
        throw ended(w, 'budget', 'No more is looked up there today, out of courtesy to the site.');
      if (clock.now() + turn.waitMs - since > LINE_MS)
        throw ended(w, 'busy', 'Another run is at work there.');
      desk.now(w, { is: 'waiting' });
      await wait(turn.waitMs, ctx.signal);
    }
  }
  async function takesTab(
    w: Work,
    as: OpenTab['as'],
    ctx: ToolContext,
    more: { signingIn?: true } = {},
  ): Promise<OpenTab> {
    const late = new AbortController();
    const timer = clock.setTimer(LINE_MS, () => {
      late.abort();
    });
    // The place in the line is known as soon as there is one.
    const line = clock.setTimer(200, () => {
      const place = browser().line(ctx.runId)?.place;
      if (w.tab === null) desk.now(w, { is: 'waiting', ...(place === undefined ? {} : { place }) });
    });
    try {
      const { runId, space } = ctx;
      return await browser().take(
        { runId, space, as, ...more },
        { signal: AbortSignal.any([ctx.signal, late.signal]) },
      );
    } catch (e) {
      if (late.signal.aborted) throw ended(w, 'busy', 'The browser was busy for a quarter of an hour.');
      throw e;
    } finally {
      timer.cancel();
      line.cancel();
    }
  }
  /**
   * The account of the owner at this site: one that is there, one for a login that they keep, or one that the task itself
   * makes, where the step they were shown rests on words of theirs with this very site (R-498). Any other is made by
   * `sign_in`, whose act they order or see first. `which`: only they know it.
   */
  function connection(
    { source: s, task }: At,
    ctx: ToolContext,
  ): { chosen: SiteChoice; why?: string; isOff: boolean } {
    const spans = task.steps.filter((x) => x.source === s.id).flatMap((x) => x.from);
    // The words that taught the task named the site, and not those of today.
    const { taught, isWritten } = p.store().readTx((r) => {
      const ids = new Set(spans.map(({ messageId }) => messageId));
      const runs = [...ids].flatMap((id) => {
        const run = r.prepare('SELECT run_id FROM messages WHERE id = ?').get([id])?.['run_id'];
        return typeof run === 'string' ? [run] : [];
      });
      const said = theirMessages(r, { runs }).filter((m) => ids.has(m.id));
      return { taught: runs, isWritten: isWrittenIn(said, s.origin) };
    });
    let several: SiteChoice = null;
    let why: string | undefined;
    let isOff = false;
    for (const runId of new Set([ctx.runId, ...taught])) {
      try {
        const { door } = browser().doorTo({ space: ctx.space, origin: s.origin, runId });
        if (door === 'new' && !isWritten) continue;
        const chosen = browser().chooseSite(ctx.space, s.origin, { runId });
        if (chosen !== null && 'account' in chosen) return { chosen, isOff };
        several ??= chosen;
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        why ??= e.message;
        isOff ||= e.code === 'unsupported';
      }
    }
    return { chosen: several, isOff, ...(why === undefined ? {} : { why }) };
  }
  /**
   * The task names the account for this place, so no other one is signed in there, and the bot is not asked which (rule
   * 79). What the owner says today comes before it, where the place is the only one of the task at its site.
   */
  function named({ source: s, task, ...x }: At, account: string, ctx: ToolContext): Whose {
    const { space, bot, runId } = ctx;
    const { all, today } = p.store().readTx((r) => ({
      all: accountsFor(r, { space, bot, origin: s.origin }),
      today: theirMessages(r, { runs: [runId] })
        .map((m) => m.text)
        .join('\n'),
    }));
    const isOnly = task.sources.filter((y) => y.origin === s.origin).length === 1;
    const said = isOnly ? accountIn(today, s, () => all)?.account : undefined;
    const meant = all.find((a) => a.account === (said ?? account));
    if (meant?.isMine === true) return { account: meant.account };
    if (meant !== undefined) {
      // It is nobody's yet: the words that taught the task give it to this bot.
      const { chosen } = connection({ ...x, source: s, task }, ctx);
      if (chosen !== null && 'account' in chosen && chosen.account === meant.account)
        return { account: meant.account };
    }
    const names = all.filter((a) => a.isMine).map((a) => a.label);
    return {
      missing: `The account that the owner named for ${s.label} is not there for you any more. Take no other one by yourself: ask them which one to use${names.length === 0 ? '' : ` (${names.join(', ')})`}.`,
    };
  }
  /** Whose prices these are is the owner's word, which the bot gives as `signIn`. Code reads no words for it. */
  function whoseOf(x: At, signIn: boolean | undefined, ctx: ToolContext): Whose {
    if (signIn === false) return { account: null };
    if (x.source.account !== undefined) return named(x, x.source.account, ctx);
    if (signIn === undefined) return {};
    const { chosen, why, isOff } = connection(x, ctx);
    if (chosen !== null && 'account' in chosen) return { account: chosen.account };
    if (chosen !== null) {
      const names = chosen.which.map((a) => a.label).join(', ');
      return { missing: `The owner has several accounts there. Ask them which one: ${names}.` };
    }
    if (isOff)
      return {
        account: null,
        note: `Nobody can sign in there (${why ?? ''}), so these are the prices for everyone and not those of the owner: say so.`,
      };
    return {
      missing: `The owner signs in there, and there is no login for it: ${why ?? `call sign_in with ${x.source.origin} and open this place again`}.`,
    };
  }
  const isSignedIn = (account: string): boolean =>
    p
      .store()
      .readTx((r) => r.prepare('SELECT state FROM accounts WHERE id = ?').get([account])?.['state'] === 'ok');

  /** A page as the model reads it, once it is one that can be used. */
  async function shown(
    w: Work,
    tab: OpenTab,
    s: Snapshot,
    ctx: ToolContext,
    note?: string,
  ): Promise<ToolResult> {
    if (s.refusal !== undefined) {
      const isMany = p
        .store()
        .tx((t) => desk.note(t, ctx.runId, w.source, { why: 'blocked', isOver: true, isRefusal: true }));
      const often = isMany
        ? ' It has done so three times within a week: say that once, and ask whether you should go on there.'
        : '';
      throw ended(w, 'blocked', `The site sent the browser away.${often}`, true);
    }
    if (s.challenge?.kind === 'wall' && !s.challenge.solved) return asksOwner(w, tab, ctx, 'challenge');
    desk.now(w, { is: 'looking' });
    w.seen = linesSeen(linesOf(s.outline));
    const kept = p.codes()?.isIn(w.runId, tab.id) === true ? [] : codesAt(w.runId, w.source);
    const codes = tab.as === 'public' ? kept : [];
    const { snapshotId, url, title, nextOffset } = s;
    return result(
      browser().labelsOf(tab),
      {
        ...{ source: w.source.label, tab: tab.id, snapshotId, url, title },
        ...(nextOffset === undefined ? {} : { nextOffset }),
        ...(note === undefined ? {} : { note }),
        ...(codes.length === 0
          ? {}
          : {
              codes: codes.map((c) => ({ ...c })),
              useCodes:
                'Before you search, give the one for this place to `vault.use` with `page` for its field',
            }),
        ...(kept.length > codes.length
          ? {
              noCodes:
                'The owner is signed in here, so no code is typed: search without it. The rows say so.',
            }
          : {}),
      },
      s.outline,
    );
  }
  /**
   * A place stands open. Where code has learned the way it goes by itself, and a model has nothing to do there; where there
   * is none, or the page has changed, the model sees the page and looks.
   */
  async function arrives(
    w: Work,
    x: At,
    s: { page: Snapshot; tab: OpenTab; isAtFront: boolean; note?: string | undefined },
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const { page, tab, note } = s;
    const isShut = page.refusal !== undefined || page.challenge !== undefined;
    // Where a code of the owner is to be typed, it is typed as they see it: by `vault.use`.
    if (isShut || codesAt(w.runId, w.source).length > 0) return shown(w, tab, page, ctx, note);
    desk.now(w, { is: 'looking' });
    let taken: Taken | null;
    try {
      taken = await byCode.take(w, x, tab, ctx, s.isAtFront);
    } catch (e) {
      throw sentAway(w, e);
    }
    if (taken === null) return shown(w, tab, page, ctx, note);
    if (taken.is === 'met') return shown(w, tab, taken.page, ctx, note);
    if (taken.is === 'changed' || taken.is === 'led')
      return shown(w, tab, taken.page, ctx, [taken.note, note].filter((n) => n !== undefined).join(' '));
    const [first] = taken.offers;
    return result(browser().labelsOf(tab), {
      ...{ source: w.source.label, rows: taken.offers.length, first: first?.fields ?? {}, closed: true },
      note: 'Code has searched and read this place by the steps that it learned there before. Go on with the others.',
      ...(note === undefined ? {} : { prices: note }),
    });
  }
  /** Puts it to the owner once and goes on with the others. Nobody else than the owner does anything there. */
  async function asksOwner(
    w: Work,
    tab: OpenTab,
    ctx: ToolContext,
    needs: 'sign_in' | 'challenge',
  ): Promise<never> {
    const b = browser();
    const { runId, space } = ctx;
    try {
      const { cardId, until } =
        needs === 'challenge' || tab.as === 'public'
          ? await b.byOwner(tab)
          : await b.bySignIn(tab, b.siteFor(tab.as.account, { runId, space, signingIn: true }), ctx.signal);
      w.waits = { needs, cardId, until };
    } catch (e) {
      if (!(e instanceof XinuError && e.details?.['reason'] === 'pin_limit')) throw e;
      throw ended(w, needs === 'sign_in' ? 'sign_in' : 'blocked', 'Two other pages wait for the owner.');
    }
    // Nothing is asked of the site until they are done, so no other run has to wait for this one.
    p.store().tx((t) => {
      endTurn(t, w.source.origin, { runId, now: clock.now() });
    });
    desk.now(w, { is: 'needs', what: needs });
    throw new XinuError('needs_sign_in', stillWaits(w));
  }
  const stillWaits = (w: Work): string =>
    `the owner has a card for ${w.source.label}: ${
      w.waits?.needs === 'challenge' ? 'the site asks for a person' : 'they sign in there themselves'
    }. Go on with the other places now, and open this one again when they are done`;

  async function signsIn(w: Work, x: At, account: string, ctx: ToolContext): Promise<ToolResult> {
    const b = browser();
    if (isSignedIn(account)) {
      const tab = await takesTab(w, { account }, ctx);
      w.tab = tab;
      const page = await b.visit(tab, `${x.source.origin}/`, { signal: ctx.signal }).catch((e: unknown) => {
        if (e instanceof XinuError && e.code === 'needs_sign_in') return null;
        throw e;
      });
      if (page !== null) return arrives(w, x, { page, tab, isAtFront: true }, ctx);
      // The site has ended the session meanwhile, so the owner signs in once more.
      await b.drop(tab);
      w.tab = null;
    }
    const { runId, space, signal } = ctx;
    await b.doorOver(account, signal);
    const tab = await takesTab(w, { account }, ctx, { signingIn: true });
    w.tab = tab;
    if (await b.isSignedIn(tab, b.siteFor(account, { runId, space, signingIn: true }), signal))
      return arrives(w, x, { page: await b.look(tab, { signal }), tab, isAtFront: false }, ctx);
    return asksOwner(w, tab, ctx, 'sign_in');
  }

  // -- What waits for the owner

  const waitingIn = (runId: string): Work[] => desk.of(runId).filter((w) => w.waits !== undefined);
  /** How it stands with a card, by what the browser knows and by its row, which another run or device can have closed. */
  function standOf({ waits, tab }: Work): 'solved' | 'open' | 'over' {
    if (waits === undefined || tab === null) return 'over';
    const { challenges } = browser();
    const end = challenges.endOf(waits.cardId);
    if (end !== null) return end === 'solved' ? 'solved' : 'over';
    const card = p
      .store()
      .readTx((r) => r.prepare('SELECT state FROM cards WHERE id = ?').get([waits.cardId]));
    return challenges.isWaiting(tab.id) && card?.['state'] === 'open' ? 'open' : 'over';
  }
  /** The place whose card was settled, and one that was solved before one that is over. */
  const settledIn = (runId: string): Work | undefined => {
    const all = waitingIn(runId);
    return all.find((w) => standOf(w) === 'solved') ?? all.find((w) => standOf(w) === 'over');
  };
  const whyOf = (w: Work): NotChecked => (w.waits?.needs === 'challenge' ? 'blocked' : 'sign_in');

  /** The owner has done their part at this place, or gave it up. `asked`: the bot had asked for another one. */
  async function goesOn(w: Work, ctx: ToolContext, asked: Work = w): Promise<ToolResult> {
    const { waits, tab } = w;
    const stand = standOf(w);
    if (waits === undefined || tab === null || stand !== 'solved') {
      const why = whyOf(w);
      delete w.waits;
      throw ended(w, why, 'The owner did not go on there.');
    }
    delete w.waits;
    const b = browser();
    try {
      if (waits.needs === 'sign_in') await b.signedIn(tab);
      const { label } = asked.source;
      const note =
        asked === w
          ? undefined
          : `The owner is done at ${w.source.label}, so this is the page of that place. Search and read it, and then open ${label} again`;
      const page = await b.look(tab, { signal: ctx.signal });
      const x = at(ctx, w.source.id);
      // The answer is of the place that was asked for, and code goes no way at another one.
      return asked === w
        ? await arrives(w, x, { page, tab, isAtFront: false }, ctx)
        : await shown(w, tab, page, ctx, note);
    } catch (e) {
      // Its page is gone. A new card for the same place stands in `waits`, and that one goes on.
      if (w.waits === undefined && desk.of(ctx.runId).includes(w)) desk.end(w, reasonOf(e));
      throw e;
    }
  }
  /** Nothing else is left: the run rests until the owner has settled any of the cards that it has. */
  function rests(w: Work, ctx: ToolContext): ToolResult {
    const all = waitingIn(ctx.runId);
    const names = all.map((x) => x.source.label).join(' or ');
    const until = Math.max(...all.map((x) => x.waits?.until ?? 0));
    const note = `everything else is done; this goes on by itself when the owner is ready at ${names}`;
    const needs = w.waits?.needs ?? 'sign_in';
    return {
      ...result(NONE, { source: w.source.label, waits: needs, note }),
      wait: {
        needs,
        cards: all.flatMap((x) => x.waits?.cardId ?? []),
        expiresAt: ctx.attended ? Math.min(until, clock.now() + OWNER_MS) : until,
      },
    };
  }
  /** The bot asks for a place that waits for the owner. */
  async function asksAgain(w: Work, x: At, ctx: ToolContext): Promise<ToolResult> {
    if (standOf(w) === 'open' && w.tab !== null) await browser().challenges.look(w.tab.id, { asked: 'run' });
    if (standOf(w) !== 'open') return goesOn(w, ctx);
    const others = x.task.sources.some(
      (s) =>
        s.origin !== undefined &&
        s.id !== w.source.id &&
        desk.find(ctx.runId, s.id)?.waits === undefined &&
        !(x.row.reached?.sources ?? []).some((r) => r.id === s.id && (r.rows > 0 || r.why !== undefined)),
    );
    if (others) throw new XinuError('needs_sign_in', stillWaits(w));
    const settled = settledIn(ctx.runId);
    return settled === undefined ? rests(w, ctx) : goesOn(settled, ctx, w);
  }
  async function afterWait(w: Work, ctx: ToolContext, by: WaitEnd['by']): Promise<ToolResult> {
    const { runId } = ctx;
    if (by === 'owner_message')
      return result(NONE, {
        source: w.source.label,
        note: `the owner has written, which follows. Their card for ${w.source.label} is still there: open the place again to wait for it`,
      });
    const settled = settledIn(runId);
    if (settled !== undefined && (by !== 'expired' || standOf(settled) === 'solved'))
      return goesOn(settled, ctx, w);
    if (by !== 'expired') return rests(w, ctx);
    // The run ends without these places.
    const all = waitingIn(runId);
    for (const one of all) desk.end(one, whyOf(one));
    const names = all.map((one) => one.source.label).join(' and ');
    throw new XinuError(
      CODES[whyOf(w)],
      `The owner was not there. ${names}: over for this run, and under "Not checked". Go on with what is left.`,
    );
  }

  // -- Opening it

  async function open(
    { source: name, signIn, again = false }: OpenArgs,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    keepFresh(ctx, at(ctx, name));
    const x = at(ctx, name);
    const { runId } = ctx;
    const { source: s, row } = x;
    const whose = whoseOf(x, signIn, ctx);
    const isOver = p.store().readTx((r) => desk.isOver(r, runId, s.origin));
    const rows = p
      .store()
      .readTx((r) => offersOf(r, row.runId))
      .filter((o) => o.source === s.id);
    // Nothing of before is used that this call does not ask for: neither a page that stands open nor rows that were read.
    const there = desk.find(runId, s.id);
    if (there?.tab != null) {
      const { tab, used } = there;
      const isAnew = again && rows.length > 0;
      if (!isAnew && isSame(used, row.inputs) && isFor(whose, tab.as === 'public' ? null : tab.as.account))
        return there.waits !== undefined
          ? asksAgain(there, x, ctx)
          : shown(there, tab, await browser().look(tab, { signal: ctx.signal }), ctx, whose.note);
      desk.end(there);
    }
    const [first] = rows;
    if (first !== undefined) {
      const isEnough = !hasNewCode(rows, runId, s) || desk.wasSearchedWithCode(runId, s.id);
      if (!again && isEnough && stillAnswer(rows, row.look?.used[s.id] ?? [], row, whose))
        return result(NONE, {
          ...{ source: s.label, rows: rows.length, seen: seenTime(first.seenAt) },
          ...{
            note: 'These rows still answer the question, so nothing was opened. Go on with the other places.',
          },
          ...(whose.note === undefined ? {} : { prices: whose.note }),
        });
      // They are not known any more: when this look fails, no price of before stands in its place.
      p.store().tx((t) => {
        dropOffers(t, p.blobs(), { runId: row.runId, source: s.id });
        desk.note(t, runId, s, isOver ? { why: 'blocked' } : {});
      });
    }
    if (isOver)
      throw new XinuError('policy_blocked', `${s.label} sent the browser away, so it is over for this run`);
    // Two accounts at one site go one after the other, each in its own folder (rule 80).
    const other = desk
      .of(runId)
      .find((w) => siteKey(w.source.origin) === siteKey(s.origin) && w.source.account !== s.account);
    if (other !== undefined)
      throw new XinuError(
        'lease_limit',
        `${other.source.label} is the same site with another account: read or close it first`,
      );
    const busy = desk.of(runId).filter((w) => w.waits === undefined);
    if (busy.length >= AT_ONCE)
      throw new XinuError(
        'lease_limit',
        `two places are at work: read or close ${busy.map((w) => w.source.label).join(' or ')} first`,
      );
    const w = desk.begin(runId, s, { is: 'looking' });
    try {
      const entry = entryOf(p.sites, s.origin);
      if (entry?.byHand === true) {
        const link = searchLink(entry, (input) => row.inputs.find((i) => i.name === input)?.value ?? null);
        throw ended(w, 'by_hand', `The owner looks there themselves: ${link}`);
      }
      // What a guest sees there is not what they asked for, so it never comes in its place without a word.
      if (whose.missing !== undefined) throw ended(w, 'sign_in', whose.missing);
      await takesTurn(w, ctx);
      requireGoing(ctx);
      if (typeof whose.account === 'string') return await signsIn(w, x, whose.account, ctx);
      desk.now(w, { is: 'looking' });
      const tab = await takesTab(w, 'public', ctx);
      w.tab = tab;
      const b = browser();
      const page = await b.visit(tab, `${s.origin}/`, { signal: ctx.signal });
      if (page.refusal !== undefined || page.challenge !== undefined) return await shown(w, tab, page, ctx);
      if ((await b.form(b.tabs.view(tab))).signIn === 'form') {
        if (signIn !== undefined)
          throw ended(
            w,
            'sign_in',
            `It shows nothing to whoever is not signed in. ${whose.note ?? ''}`.trim(),
          );
        desk.end(w, 'sign_in');
        throw new XinuError(
          'needs_sign_in',
          `${s.label} shows a sign-in and nothing else. Unless the owner said not to sign in, open it once more with signIn: true`,
        );
      }
      // Reading its form was a look of its own, and only the last one can be acted on.
      const now = await b.look(tab, { signal: ctx.signal });
      return await arrives(w, x, { page: now, tab, isAtFront: true, note: whose.note }, ctx);
    } catch (e) {
      if (w.waits === undefined && desk.of(runId).includes(w)) {
        const isWall = e instanceof XinuError && e.code === 'challenge' && w.tab !== null;
        if (isWall && w.tab !== null) return await asksOwner(w, w.tab, ctx, 'challenge');
        desk.end(w, reasonOf(e));
      }
      throw e;
    }
  }

  // -- The form of a place

  async function search(args: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
    const x = working(ctx, args.source);
    const { work: w, tab } = x;
    const b = browser();
    const { signal } = ctx;
    let id = args.snapshotId;
    /** The control as it was named, found again when the page has changed under it meanwhile. */
    const named = [...args.fill.map((f) => f.ref), args.press].map((ref) => {
      const { line, facts } = b.judged(tab, id, { kind: 'hover', ref });
      return { ref, role: line?.role ?? '', name: line?.name ?? '', tag: facts?.tag ?? '' };
    });
    let seen: Snapshot | undefined;
    const does = async (n: number, make: (ref: string) => BrowserAct): Promise<void> => {
      const control = named[n];
      if (control === undefined) return;
      let { ref } = control;
      if (id !== args.snapshotId) {
        const [one, ...more] = await b.locate(b.tabs.view(tab), { role: control.role, name: control.name });
        if (one === undefined || more.length > 0)
          throw new XinuError('stale_reference', 'the form has changed: open the place again to see it');
        ref = one.ref;
      }
      const act = make(ref);
      const isRead = (now: Judged): void => {
        requireGoing(ctx);
        requireSearch(now, { ...x.source, name: control.name });
      };
      isRead(await b.judge(tab, id, act, signal));
      const done = await b.carry(tab, { id, act, check: isRead }, signal);
      if (done.seen !== undefined) [seen, id] = [done.seen, done.seen.snapshotId];
    };
    // All of it is checked before the first letter is typed, so that a refusal leaves the page as it was.
    const fill = args.fill.map(({ input, part, as }, n): Used => {
      const name = named[n]?.name ?? '';
      const value = x.row.inputs.find((i) => i.name === input)?.value;
      const typed = value === undefined ? null : spelt(value, part, as);
      if (typed === null)
        throw new XinuError(
          'invalid_argument',
          `the plan has no such value: ${input}${part === undefined ? '' : `, ${part}`}. Its inputs: ${x.row.inputs.map((i) => i.name).join(', ')}`,
        );
      if (isOtherField(name))
        throw new XinuError('policy_blocked', `"${name}" asks for something else than a value of the plan`);
      return {
        ...{ input, text: typed },
        ...(part === undefined ? {} : { part }),
        ...(as === undefined ? {} : { as }),
      };
    });
    try {
      for (const [n, used] of fill.entries()) {
        const { input, part, text: typed } = used;
        await does(n, (ref) =>
          named[n]?.tag === 'select'
            ? { kind: 'select', ref, values: [typed] }
            : { kind: 'type', ref, text: typed, replace: true },
        );
        w.used = [...w.used.filter((u) => u.input !== input || u.part !== part), used];
      }
      seen = undefined;
      w.before = w.seen;
      await does(args.fill.length, (ref) => ({ kind: 'click', ref }));
      const of = (n: number): Control => ({ role: named[n]?.role ?? '', name: named[n]?.name ?? '' });
      w.trace?.push({
        ...{ did: 'search', press: of(args.fill.length) },
        fill: args.fill.map(({ input, part, as }, n) => ({
          ...{ at: of(n), isChoice: named[n]?.tag === 'select', input },
          ...(part === undefined ? {} : { part }),
          ...(as === undefined ? {} : { as }),
        })),
      });
      return await shown(w, tab, seen ?? (await b.look(tab, { signal })), ctx);
    } catch (e) {
      throw sentAway(w, e);
    }
  }
  /** Signed out in the middle of it: nobody tries that again behind the owner's back. */
  const sentAway = (w: Work, e: unknown): unknown =>
    e instanceof XinuError &&
    e.code === 'needs_sign_in' &&
    w.waits === undefined &&
    desk.of(w.runId).includes(w)
      ? ended(w, 'sign_in', 'The site has signed the owner out.', true)
      : e;

  // -- What stands there

  async function whole(
    tab: OpenTab,
    signal: AbortSignal,
    clean?: (text: string) => Promise<string>,
  ): Promise<WholePage> {
    const lines: PageLine[] = [];
    const frames = new Map<string, string>();
    let offset = 0;
    for (let n = 0; n < MOST_PIECES; n++) {
      const s = await browser().look(tab, { offset, signal });
      lines.push(...linesOf(clean === undefined ? s.outline : await clean(s.outline)));
      for (const { ref, origin } of s.frames ?? []) frames.set(ref, origin);
      if (s.nextOffset === undefined)
        return { lines, url: s.url, frames: [...frames].map(([ref, origin]) => ({ ref, origin })) };
      offset = s.nextOffset;
    }
    throw new XinuError('unsupported', 'the page is longer than what is read: make the search narrower');
  }
  const keeps = ({ id, runId }: OpenTab): Promise<string | undefined> => {
    const b = browser();
    return b.capture(b.tabs.view(b.tabs.get(id, String(runId)))).then(
      (blob) => blob.sha256,
      () => undefined,
    );
  };
  /** What code has read of a page, as rows of this run. */
  function offersFrom(x: At, tab: OpenTab, found: ReadByCode & { capture?: string }): Offer[] {
    const { kind, rows, rest, url, capture } = found;
    const seenAt = clock.now();
    const isCoded = wantsCode(x.task, x.source);
    return rows.slice(0, MOST_ROWS).map((row) => ({
      ...offerOf(row, rest, {
        ...{ id: p.newId('ofr'), runId: x.row.runId, source: x.source, seenAt, kind, page: url },
        ...{ account: tab.as === 'public' ? null : tab.as.account, freshMs: freshFor(x.task, kind) },
        ...(capture === undefined ? {} : { capture }),
      }),
      // None was typed, unless whoever has typed one says so.
      ...(isCoded ? { code: 'no' as const } : {}),
    }));
  }
  async function read(args: ReadArgs, ctx: ToolContext): Promise<ToolResult> {
    const x = working(ctx, args.source);
    const { work: w, tab } = x;
    const b = browser();
    const { page: n = 1, kind, more = false } = args;
    // The page can show the code that was typed. Rows are kept and shown, so it is taken out before anything is read.
    const isTyped = p.codes()?.isIn(ctx.runId, tab.id) === true;
    let found: Awaited<ReturnType<typeof whole>>;
    try {
      found = await whole(tab, ctx.signal, isTyped ? (s) => p.scrub(ctx.runId, s) : undefined);
    } catch (e) {
      throw sentAway(w, e);
    }
    const { lines } = found;
    const origin = URL.parse(found.url)?.origin ?? '';
    // The address of results can hold the code too, and it is kept with each row.
    const url = isTyped ? `${origin}/` : found.url;
    if (siteKey(origin) !== siteKey(x.source.origin))
      throw new XinuError(
        'policy_blocked',
        `this page is not of ${x.source.label}, so nothing of it is a row`,
      );
    const { rows, rest } = rowsOf(lines, args.row, args.cells, [TOTAL, POINTS, CASH]);
    if (rows.length === 0)
      throw new XinuError(
        'invalid_argument',
        'no row with a total, points or cash stands there. Look at the outline again and say in which element each of them is, or close the place with the reason',
      );
    // The page as it is now proves the rows. One that cannot be printed leaves them without a picture, and is told.
    // Nobody can take a code out of a picture, so a page that can show one is not kept.
    const capture = isTyped ? undefined : await keeps(tab);
    const plain = offersFrom(x, tab, {
      ...{ kind, rows, rest, url },
      ...(capture === undefined ? {} : { capture }),
    });
    const open = p
      .store()
      .readTx((r) => offersOf(r, x.row.runId))
      .filter((o) => o.source === x.source.id && o.code === 'no');
    const code = wantsCode(x.task, x.source)
      ? codeState({ isTyped, sign: args.codeSign, lines, before: w.before, offers: plain, open })
      : undefined;
    const offers = code === undefined ? plain : plain.map((o): Offer => ({ ...o, code }));
    if (isTyped) desk.searchedWithCode(ctx.runId, x.source.id);
    p.store().tx((t) => {
      putOffers(t, p.blobs(), offers, clock.now());
      if (n === 1) dropOffers(t, p.blobs(), { runId: x.row.runId, source: x.source.id, kind, but: offers });
      desk.note(t, ctx.runId, x.source, { used: w.used });
    });
    // Several pages of one kind, and a page that holds a code, are no way that code goes by itself.
    if (more || n > 1 || isTyped) w.trace = null;
    else w.trace?.push({ did: 'read', kind, row: args.row, cells: args.cells });
    if (more) desk.draw(ctx.runId);
    else {
      await byCode.prove(w, tab, ctx);
      // Its time can have run out meanwhile.
      if (desk.of(ctx.runId).includes(w)) desk.end(w);
    }
    const [first] = offers;
    return result(b.labelsOf(tab), {
      ...{ source: x.source.label, rows: offers.length, first: first?.fields ?? {} },
      ...(first?.total === undefined && first?.points === undefined
        ? {
            note: 'The figure of the first row could not be read as a sum, so it is shown as it is and not ranked.',
          }
        : {}),
      ...(code === undefined ? {} : { code }),
      ...(capture !== undefined
        ? {}
        : {
            proof: isTyped ? 'the page is not kept, as it can show the code' : 'the page could not be kept',
          }),
      ...(more ? {} : { closed: true }),
    });
  }

  const byCode = new ByCode({
    ...{ clock, desk, wait, browser, whole, capture: keeps, offers: offersFrom },
    ...{ store: () => p.store(), blobs: () => p.blobs(), steps: p.steps },
    failed: (what, e) => {
      p.failed(what, e);
    },
  });
  const byName: Record<string, (args: never, ctx: ToolContext) => Promise<ToolResult>> = {
    open,
    search,
    read,
    close: ({ source: name, why }: { source: string; why: SaidWhy }, ctx) => {
      const x = at(ctx, name);
      const w = desk.find(ctx.runId, x.source.id);
      if (w !== undefined && why === 'nothing_found') byCode.wasEmpty(w);
      if (w !== undefined) desk.end(w, why);
      else p.store().tx((t) => desk.note(t, ctx.runId, x.source, { why }));
      return Promise.resolve(result(NONE, { source: x.source.label, closed: true, why }));
    },
    compare: (_: unknown, ctx) => p.comparisons.show(ctx),
  };
  const reads = { effect: 'read', reach: 'own', labels: 'per_result' } as const;
  const field = /^[a-z][a-z ]{0,23}$/;

  return {
    name: LOOKUP_TOOL,
    description:
      'Looks up the places of a task that the owner taught, and compares them. For each place: open; then search, where code types the values of the plan; then read, where you say which element holds what and code reads it. At the end compare. It never books or pays.',
    load: 'deferred',
    isOffered: () => p.browser() !== null,
    operations: {
      open: {
        schema: object(
          {
            source,
            signIn: {
              type: 'boolean',
              description:
                'True when the words of the owner say that they sign in there or want what their own account gets. False when they say not to sign in. Left out when they say neither',
            },
            again: {
              type: 'boolean',
              description: 'They want it looked up anew, also what was read already',
            },
          },
          ['source'],
        ),
        ...{ ...reads, waits: true, timeoutMs: OPEN_MS, maxChars: MOST_CHARS },
      },
      search: {
        schema: object(
          {
            ...{
              source,
              snapshotId: text(40),
              press: { ...text(40), description: 'The ref of its search button' },
            },
            fill: {
              type: 'array',
              maxItems: 12,
              items: object(
                {
                  ref: text(40),
                  input: { ...text(60), description: 'The name of an input of the task, never a value' },
                  part: { enum: [...PARTS], description: 'Of days: the first, the last, or how many' },
                  as: {
                    enum: [...WAYS],
                    description: 'How the field wants a day: 2027-03-12, 12/03/2027, 03/12/2027 …',
                  },
                },
                ['ref', 'input'],
              ),
            },
          },
          ['source', 'snapshotId', 'fill', 'press'],
        ),
        ...{ ...reads, waits: true, timeoutMs: ACT_MS, maxChars: MOST_CHARS },
      },
      read: {
        schema: object(
          {
            source,
            kind: {
              type: 'string',
              pattern: '^[A-Za-z][A-Za-z ]{0,39}$',
              description: 'What is compared: Flights, Cars',
            },
            row: object({ role: text(30), has: text(80) }, ['role']),
            cells: {
              type: 'object',
              maxProperties: 10,
              additionalProperties: object(
                { role: text(30), label: text(60), n: { type: 'integer', minimum: 1, maximum: 40 } },
                [],
              ),
              description:
                'For each field where it stands in a row: the role of its line, the words right before it, and which one of them. Use total, points and cash for the figures',
            },
            page: { type: 'integer', minimum: 1, maximum: MOST_PAGES },
            more: { type: 'boolean', description: 'You go on to a next page of results' },
            codeSign: {
              ...object({ role: text(30), has: text(80) }, ['has']),
              description:
                'After a code of the owner was typed: words of the line that shows that it counted, as they stand there. Left out when none does',
            },
          },
          ['source', 'kind', 'row', 'cells'],
        ),
        ...{ ...reads, timeoutMs: ACT_MS + PROOF_MS },
      },
      close: { schema: object({ source, why: { enum: [...SAID_WHY] } }, ['source', 'why']), ...reads },
      compare: { schema: object({}, []), ...reads, maxChars: MOST_CHARS },
    },
    summary: (op, args) =>
      op === 'compare'
        ? 'Comparing'
        : `Looking at ${(args as { source?: string }).source ?? 'a place'}`.slice(0, 80),
    facts: (op, args, ctx) =>
      Promise.try((): ActionFacts => {
        const payload = new TextEncoder().encode(`${op} a place of a task`);
        const none = { subject: null, risks: [], machine: 'host' as const, account: null, payload };
        if (op === 'compare' || op === 'close') return { ...none, target: {} };
        const { source: s, row, task } = at(ctx, (args as { source: string }).source);
        const url = `${s.origin}/`;
        const target = { origin: s.origin, url };
        if (op === 'open') return { ...none, target, address: addressOf(task, url) };
        if (op !== 'search') return { ...none, target };
        const typed = (args as SearchArgs).fill.flatMap(({ input, part, as }) => {
          const value = row.inputs.find((i) => i.name === input)?.value;
          return value === undefined ? [] : (spelt(value, part, as) ?? []);
        });
        return { ...none, target, typed: { origin: s.origin, text: typed.join('\n'), planned: true } };
      }),
    async run(op, args, ctx) {
      if (op === 'read') {
        const odd = Object.keys((args as ReadArgs).cells).find((name) => !field.test(name));
        if (odd !== undefined)
          throw new XinuError(
            'invalid_argument',
            'a field has a name in small letters, such as total or stops',
          );
      }
      const fn = byName[op];
      if (fn === undefined) throw new XinuError('invalid_argument', 'there is no such operation');
      return fn(args as never, ctx);
    },
    async resume(_op, args, ctx, end: WaitEnd) {
      const asked = args as OpenArgs;
      const x = at(ctx, asked.source);
      const w = desk.find(ctx.runId, x.source.id);
      // A restart of the daemon has lost the page.
      if (w?.waits === undefined) return open(asked, ctx);
      try {
        return await afterWait(w, ctx, end.by);
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        return { ...result(NONE, { source: x.source.label, code: e.code, note: e.message }), isError: true };
      }
    },
  };
}

/**
 * The address of a place stands in the task, where code wrote it down from the owner's words, the site list or a run that
 * was made a task. Nothing of it is of the model, which only says which of the places. Who named it the policy sees itself.
 */
const addressOf = (task: Pick<TaskJson, 'id'>, url: string): AddressFacts => ({
  ...{ url, unchanged: true, siteGiven: true, composedLength: 0, ownerNamed: false, masked: false },
  learnedFrom: `task:${task.id}`,
});
const REASONS: Partial<Record<XinuError['code'], NotChecked>> = {
  ...{ policy_blocked: 'blocked', challenge: 'blocked', needs_sign_in: 'sign_in' },
  ...{ timeout: 'timed_out', lease_limit: 'busy', host_busy: 'busy' },
};
/** Why a place has no rows, by what went wrong on the way there. */
function reasonOf(e: unknown): NotChecked {
  if (!(e instanceof XinuError)) return 'no_answer';
  return REASONS[e.code] ?? 'no_answer';
}
