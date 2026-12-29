import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';
import type { BrowserAct } from '../../browser/classify.ts';
import type { SiteChoice } from '../../browser/new-site.ts';
import type { Judged } from '../../browser/page/tab.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { Snapshot } from '../../browser/types.ts';
import { XinuError } from '../../errors.ts';
import type { NewId } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { AddressFacts } from '../../policy/types.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult, WaitEnd } from '../../tools/types.ts';
import type { Comparisons } from '../compare/make.ts';
import { CASH, POINTS, TOTAL, freshFor, offerOf, wantsCode } from '../compare/offer.ts';
import { dropOffers, offersOf, putOffers } from '../compare/store.ts';
import { type NotChecked, SAID_WHY, type SaidWhy } from '../plan-types.ts';
import type { TaskJson } from '../schema/types.ts';
import { type SiteEntry, entryOf, searchLink } from '../sites/list.ts';
import { endTurn, takeTurn } from '../sites/pace.ts';
import { AT_ONCE, type Desk, type SiteSource, type TaskAt, type Work } from './desk.ts';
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
}
/** The code with which the record of the task reads the same reason (`rules/progress.ts`). */
const CODES: Readonly<Record<NotChecked, ErrorCode>> = {
  ...{ blocked: 'policy_blocked', sign_in: 'needs_sign_in', by_hand: 'unsupported', timed_out: 'timeout' },
  ...{ page_changed: 'tool_failed', nothing_found: 'not_found', busy: 'host_busy', budget: 'provider_quota' },
  no_answer: 'unreachable',
};
type At = TaskAt & { source: SiteSource };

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
/** Words of the owner that say who signs in there. */
const SIGNS_IN =
  /(?<!\p{L})(?:sign|log)(?:s|ged|ned)?[ -]?in(?!\p{L})|(?<!\p{L})my (?:account|points|miles|login)(?!\p{L})/iu;

/**
 * Looks things up at the places of a taught task (R-378, R-380). The model says which element is what. What is typed is a
 * value of the plan, what is read is read by code, and nothing here books, buys, sends or signs.
 */
export function lookupTool(p: LookupParts): Tool {
  const { desk, clock } = p;
  /** Which place a call waits at, by its step. A restart loses it with the page. */
  const held = new Map<string, Work>();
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

  /** Rows of the same task from the talk right before, where the same would be typed again (R-380, point 5). */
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
        const used = look.used[s.id];
        const isKept = rows.length > 0 && rows.every((o) => o.freshUntil > now);
        if (s.origin === undefined || used === undefined || !isKept || !isSame(used, row.inputs)) continue;
        // They keep their time, and the page that proves them.
        putOffers(
          t,
          p.blobs(),
          rows.map((o) => ({ ...o, id: p.newId('ofr'), runId: row.runId })),
          now,
        );
        desk.note(t, ctx.runId, { ...s, origin: s.origin }, { used });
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
  /** The account of the owner at this site: one that is there, or one that their words make (R-498). `which`: only they know it. */
  function connection({ source: s, task }: At, ctx: ToolContext): { chosen: SiteChoice; why?: string } {
    const spans = task.steps.filter((x) => x.source === s.id).flatMap((x) => x.from);
    // The words that taught the task named the site, and not those of today.
    const taught = p.store().readTx((r) =>
      spans.flatMap(({ messageId }) => {
        const run = r.prepare('SELECT run_id FROM messages WHERE id = ?').get([messageId])?.['run_id'];
        return typeof run === 'string' ? [run] : [];
      }),
    );
    let several: SiteChoice = null;
    let why: string | undefined;
    for (const runId of [ctx.runId, ...new Set(taught)]) {
      try {
        const chosen = browser().chooseSite(ctx.space, s.origin, { runId });
        if (chosen !== null && 'account' in chosen) return { chosen };
        several ??= chosen;
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        why ??= e.message;
      }
    }
    return { chosen: several, ...(why === undefined ? {} : { why }) };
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
    const { snapshotId, url, title, nextOffset } = s;
    return result(
      browser().labelsOf(tab),
      {
        ...{ source: w.source.label, tab: tab.id, snapshotId, url, title },
        ...(nextOffset === undefined ? {} : { nextOffset }),
        ...(note === undefined ? {} : { note }),
      },
      s.outline,
    );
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

  async function signsIn(w: Work, x: At, ctx: ToolContext): Promise<ToolResult> {
    const { chosen, why } = connection(x, ctx);
    if (chosen === null)
      throw ended(
        w,
        'sign_in',
        `The owner signs in there, and there is no account for it: ${why ?? 'they have not named its address'}.`,
      );
    if ('which' in chosen) {
      const names = chosen.which.map((a) => a.label).join(', ');
      throw ended(w, 'sign_in', `The owner has several accounts there. Ask them which one: ${names}.`);
    }
    const { account } = chosen;
    const b = browser();
    if (w.tab !== null) await b.drop(w.tab);
    w.tab = null;
    if (isSignedIn(account)) {
      const tab = await takesTab(w, { account }, ctx);
      w.tab = tab;
      const page = await b.visit(tab, `${x.source.origin}/`, { signal: ctx.signal }).catch((e: unknown) => {
        if (e instanceof XinuError && e.code === 'needs_sign_in') return null;
        throw e;
      });
      if (page !== null) return shown(w, tab, page, ctx);
      // The site has ended the session meanwhile, so the owner signs in once more.
      await b.drop(tab);
      w.tab = null;
    }
    const { runId, space, signal } = ctx;
    await b.doorOver(account, signal);
    const tab = await takesTab(w, { account }, ctx, { signingIn: true });
    w.tab = tab;
    if (await b.isSignedIn(tab, b.siteFor(account, { runId, space, signingIn: true }), signal))
      return shown(w, tab, await b.look(tab, { signal }), ctx);
    return asksOwner(w, tab, ctx, 'sign_in');
  }
  /** The owner has done their part, or has not. */
  async function goesOn(w: Work, x: At, ctx: ToolContext): Promise<ToolResult> {
    const { waits, tab } = w;
    const b = browser();
    if (waits === undefined || tab === null) throw new XinuError('not_found', 'open the place once more');
    if (b.challenges.isWaiting(tab.id)) await b.challenges.look(tab.id, { asked: 'run' });
    if (b.challenges.isWaiting(tab.id)) {
      const others = x.task.sources.some(
        (s) =>
          s.origin !== undefined &&
          s.id !== w.source.id &&
          desk.find(ctx.runId, s.id)?.waits === undefined &&
          !(x.row.reached?.sources ?? []).some((r) => r.id === s.id && (r.rows > 0 || r.why !== undefined)),
      );
      if (others) throw new XinuError('needs_sign_in', stillWaits(w));
      held.set(ctx.stepId, w);
      const note = `everything else is done; this goes on by itself when the owner is ready at ${w.source.label}`;
      return {
        ...result(NONE, { source: w.source.label, waits: waits.needs, note }),
        wait: {
          needs: waits.needs,
          expiresAt: ctx.attended ? Math.min(waits.until, clock.now() + OWNER_MS) : waits.until,
        },
      };
    }
    delete w.waits;
    if (b.challenges.endOf(waits.cardId) !== 'solved')
      throw ended(w, waits.needs === 'sign_in' ? 'sign_in' : 'blocked', 'The owner did not go on there.');
    if (waits.needs === 'sign_in') await b.signedIn(tab);
    return shown(w, tab, await b.look(tab, { signal: ctx.signal }), ctx);
  }

  async function open(
    { source: name, signIn, again = false }: OpenArgs,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    keepFresh(ctx, at(ctx, name));
    const x = at(ctx, name);
    const { runId } = ctx;
    const there = desk.find(runId, x.source.id);
    if (there?.waits !== undefined) return goesOn(there, x, ctx);
    if (there?.tab != null) {
      if (signIn === true && there.tab.as === 'public') return signsIn(there, x, ctx);
      return shown(there, there.tab, await browser().look(there.tab, { signal: ctx.signal }), ctx);
    }
    if (p.store().readTx((r) => desk.isOver(r, runId, x.source.origin)))
      throw new XinuError(
        'policy_blocked',
        `${x.source.label} sent the browser away, so it is over for this run`,
      );
    const kept = p
      .store()
      .readTx((r) => offersOf(r, x.row.runId))
      .filter((o) => o.source === x.source.id);
    const [first] = kept;
    if (first !== undefined && !again)
      return result(NONE, {
        ...{ source: x.source.label, rows: kept.length, seen: seenTime(first.seenAt) },
        note: 'These rows still answer the question, so nothing was opened. Go on with the other places.',
      });
    const busy = desk.of(runId).filter((w) => w.waits === undefined);
    if (busy.length >= AT_ONCE)
      throw new XinuError(
        'lease_limit',
        `two places are at work: read or close ${busy.map((w) => w.source.label).join(' or ')} first`,
      );
    const w = desk.begin(runId, x.source, { is: 'looking' });
    // What is asked for anew is not known any more: when this look fails, no price of before stands in its place.
    if (first !== undefined)
      p.store().tx((t) => {
        dropOffers(t, p.blobs(), { runId: x.row.runId, source: x.source.id });
        desk.note(t, runId, x.source, {});
      });
    try {
      const entry = entryOf(p.sites, x.source.origin);
      if (entry?.byHand === true) {
        const link = searchLink(entry, (input) => x.row.inputs.find((i) => i.name === input)?.value ?? null);
        throw ended(w, 'by_hand', `The owner looks there themselves: ${link}`);
      }
      await takesTurn(w, ctx);
      requireGoing(ctx);
      const words = x.task.steps.filter((s) => s.source === x.source.id).map((s) => s.text);
      const isOwners = words.some((s) => SIGNS_IN.test(s));
      // What a guest sees there is not what they asked for, so it never comes in its place without a word.
      if (signIn ?? isOwners) return await signsIn(w, x, ctx);
      desk.now(w, { is: 'looking' });
      const tab = await takesTab(w, 'public', ctx);
      w.tab = tab;
      const b = browser();
      const page = await b.visit(tab, `${x.source.origin}/`, { signal: ctx.signal });
      if (page.refusal !== undefined || page.challenge !== undefined) return await shown(w, tab, page, ctx);
      if ((await b.form(b.tabs.view(tab))).signIn === 'form') return await signsIn(w, x, ctx);
      // Reading its form was a look of its own, and only the last one can be acted on.
      const note = isOwners
        ? 'These are the prices for everyone and not those of the owner: say so.'
        : undefined;
      return await shown(w, tab, await b.look(tab, { signal: ctx.signal }), ctx, note);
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
        if (siteKey(now.origin) !== siteKey(x.source.origin))
          throw new XinuError(
            'policy_blocked',
            `this control is of ${now.origin} and not of ${x.source.label}`,
          );
        if (now.class !== 'read')
          throw new XinuError(
            'policy_blocked',
            `"${control.name}" is no part of a planned search. If it only looks something up, press it with the tool browser in this tab`,
            { class: now.class },
          );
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
      await does(args.fill.length, (ref) => ({ kind: 'click', ref }));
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

  async function whole(tab: OpenTab, signal: AbortSignal): Promise<{ lines: PageLine[]; url: string }> {
    const lines: PageLine[] = [];
    let offset = 0;
    for (let n = 0; n < MOST_PIECES; n++) {
      const s = await browser().look(tab, { offset, signal });
      lines.push(...linesOf(s.outline));
      if (s.nextOffset === undefined) return { lines, url: s.url };
      offset = s.nextOffset;
    }
    throw new XinuError('unsupported', 'the page is longer than what is read: make the search narrower');
  }
  async function read(args: ReadArgs, ctx: ToolContext): Promise<ToolResult> {
    const x = working(ctx, args.source);
    const { work: w, tab } = x;
    const b = browser();
    const { page: n = 1, kind, more = false } = args;
    let found: Awaited<ReturnType<typeof whole>>;
    try {
      found = await whole(tab, ctx.signal);
    } catch (e) {
      throw sentAway(w, e);
    }
    const { lines, url } = found;
    if (siteKey(URL.parse(url)?.origin ?? '') !== siteKey(x.source.origin))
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
    const capture = await b.capture(b.tabs.view(tab)).then(
      (blob) => blob.sha256,
      () => undefined,
    );
    const seenAt = clock.now();
    const offers = rows.slice(0, MOST_ROWS).map((row) =>
      offerOf(row, rest, {
        ...{ id: p.newId('ofr'), runId: x.row.runId, source: x.source, seenAt, kind, page: url },
        ...{ account: tab.as === 'public' ? null : tab.as.account, freshMs: freshFor(x.task, kind) },
        wantsCode: wantsCode(x.task, x.source),
        ...(capture === undefined ? {} : { capture }),
      }),
    );
    p.store().tx((t) => {
      if (n === 1) dropOffers(t, p.blobs(), { runId: x.row.runId, source: x.source.id, kind });
      putOffers(t, p.blobs(), offers, seenAt);
      desk.note(t, ctx.runId, x.source, { used: w.used });
    });
    if (more) desk.draw(ctx.runId);
    else desk.end(w);
    const [first] = offers;
    return result(b.labelsOf(tab), {
      ...{ source: x.source.label, rows: offers.length, first: first?.fields ?? {} },
      ...(first?.total === undefined && first?.points === undefined
        ? {
            note: 'The figure of the first row could not be read as a sum, so it is shown as it is and not ranked.',
          }
        : {}),
      ...(capture === undefined ? { proof: 'the page could not be kept' } : {}),
      ...(more ? {} : { closed: true }),
    });
  }

  const byName: Record<string, (args: never, ctx: ToolContext) => Promise<ToolResult>> = {
    open,
    search,
    read,
    close: ({ source: name, why }: { source: string; why: SaidWhy }, ctx) => {
      const x = at(ctx, name);
      const w = desk.find(ctx.runId, x.source.id);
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
                'False only when the owner wants the prices for everyone at a place where they sign in',
            },
            again: { type: 'boolean' },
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
          },
          ['source', 'kind', 'row', 'cells'],
        ),
        ...{ ...reads, timeoutMs: ACT_MS },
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
      const w = held.get(end.stepId);
      held.delete(end.stepId);
      const { source: name } = args as OpenArgs;
      const x = at(ctx, name);
      if (w === undefined || !desk.of(ctx.runId).includes(w)) return open({ source: name }, ctx);
      try {
        const b = browser();
        // The card stays for the owner. The run ends without this place.
        if (end.by === 'expired' && w.tab !== null && b.challenges.isWaiting(w.tab.id))
          throw ended(w, w.waits?.needs === 'challenge' ? 'blocked' : 'sign_in', 'The owner was not there.');
        return await goesOn(w, x, ctx);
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
