import { pressGateFor } from '../browser/press-gate.ts';
import type { ActResult } from '../browser/types.ts';
import { Quoted, XinuError } from '../errors.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { isProvedUndone } from './fill.ts';
import { end, requireFirst, sourcesIn } from './flow.ts';
import { type Said, outcomeOf, saidOn, wentOn } from './outcome.ts';
import { lookForChat, withNew, withPage, withTalk } from './pages.ts';
import { type ErrandParts, keyOf } from './parts.ts';
import { chatOf, withChat } from './chat-cards.ts';
import { begun, opensChat } from './talk.ts';
import { givenBy } from './password.ts';
import { change, endRelease, readErrand, releasesOf } from './store.ts';
import type { Tx } from '../store/index.ts';
import { type ErrandTabs, type Look, click } from './tab.ts';
import { linesNow, signedLines } from './typed.ts';
import type { Control, Errand, KeptPage, PageMap } from './types.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { isPuzzleLeft, requireAsSigned } from './verify.ts';

export interface PressOrder {
  e: Errand;
  snapshotId: string;
  ref: string;
  is: 'step' | 'final';
  ctx: ToolContext;
}

/** The control that the model means, when it does what the call says (rule 6). */
export function controlFor(look: Look, ref: string, is: 'step' | 'final'): Control {
  const c = look.map.controls.find((x) => x.ref === ref);
  if (c === undefined) throw new XinuError('stale_reference', 'there is no such control on this page');
  if (c.class === is || (is === 'final' && c.orders !== undefined)) return c;
  const say = {
    order:
      c.orders === undefined
        ? 'this one is only for the owner to press'
        : 'this one orders or signs: use `submit`, and the owner sees a card first',
    unknown: 'nobody knows what this one does: use `ask` with `control`, and the owner says it',
    step: 'this one goes on to the next page: use `step`',
    final: 'this one sends the form: use `submit`',
  }[c.class];
  const isTheirs = c.class === 'order' && c.orders === undefined;
  throw new XinuError(isTheirs ? 'policy_blocked' : 'invalid_argument', `${say} (${c.why})`);
}

/** What the owner still does on a page that is filled in and has a check for a person on it (K37), in words. */
export function puzzleWords({ button }: Pick<PageMap, 'button'>): string {
  const press = button === undefined ? 'send the page yourself' : `press “${insideQuotes(button.label)}”`;
  return `everything else on the page is filled in. It has a check that only you can do: do it there, and then ${press}`;
}
/**
 * The check has come up, or has run out, between the last look and the press. Nothing was sent, and all the rest stands
 * there as it was signed: the owner does the check and presses the button themselves.
 */
function leavesPuzzle(p: ErrandParts, tabs: ErrandTabs, e: Errand, was: Look): never {
  const why = puzzleWords(was.map);
  tabs.dropMade(e.id);
  p.store().tx((t) =>
    end(p, t, readErrand(t, e.id), {
      ...{ state: 'handed_over', step: 'puzzle' },
      more: { outcome: { said: why }, pressId: undefined, pressedAt: undefined, followUpDue: undefined },
    }),
  );
  throw new XinuError('approval_mismatch', why, { applied: false });
}

/**
 * Presses once. All that was signed is checked against the page twice: before the page is touched, and when the pointer is
 * there (rule 20). What differs ends it with the proof that nothing was sent.
 */
async function pressOnce(p: ErrandParts, tabs: ErrandTabs, o: PressOrder, was: Look): Promise<ActResult> {
  const { e, snapshotId, ref, is, ctx } = o;
  tabs.mark(e, was);
  const target = ctx.approved?.target ?? {};
  const { orders, money } = target;
  const pressing = p.browser().press(tabs.lease(e), snapshotId, click(ref), {
    async check(now) {
      const map = await tabs.again(e, now);
      // What is posted there is claimed before it goes, and a form that is filled in says nothing of that.
      if (pressGateFor(map.url) !== null)
        throw new XinuError('unsupported', 'work on this site in `browser`, or draft the post');
      const { lines, e: got } = p.store().readTx((r) => {
        // The row says `pressed` since its dispatch, and that was allowed by what was signed.
        const found = signedLines(p, r, e.id, target);
        // A page that goes on can turn out to be the last one.
        requireFirst(p, r, found.e);
        return found;
      });
      if (e.record === undefined) throw new XinuError('approval_mismatch', 'there is no sheet');
      requireAsSigned(got, {
        ...{ record: e.record, map, lines, given: givenBy(tabs, got, lines), ref, is },
        ordered: { orders, money },
      });
      requireGoing(ctx);
    },
    // While it is sent, what stands in it leaves for nobody else, wherever the page or the site leads it.
    ...{ to: e.record?.receives ?? [], sends: true, signal: ctx.signal },
    ...(was.map.wants === 'account' ? { makesAccount: true } : {}),
    ...(orders === undefined ? {} : { orders: true }),
  });
  return pressing.catch((error: unknown) => {
    if (isPuzzleLeft(error)) return leavesPuzzle(p, tabs, e, was);
    throw error;
  });
}
/**
 * The page wanted to send it to somebody who is not on the sheet, and all of it was held back: nothing has gone out. They
 * go on the next sheet by name, with all that the page has changed at the press, such as where its button sends it now:
 * one signature is enough for both. A form that is sent through another window is the owner's.
 */
export function requireLetOut(p: ErrandParts, e: Errand, look: Look | null): void {
  if (look?.facts.pressed !== 'held') return;
  const { wanted = [] } = look.facts;
  const why =
    wanted.length === 0
      ? 'the form is sent through another window, which nobody can watch, so the last press is the owner’s'
      : 'the form goes to somebody who is not on the sheet yet, so nothing was sent: `ask` puts them on it';
  p.store().tx((t) => {
    const now = readErrand(t, e.id);
    if (wanted.length === 0)
      return void end(p, t, now, {
        ...{ state: 'handed_over', step: 'handed_over' },
        more: { outcome: { said: why }, pressId: undefined, pressedAt: undefined, followUpDue: undefined },
      });
    const add = (k: KeptPage): KeptPage =>
      k.page === now.plan.at ? { ...k, receives: [...new Set([...k.receives, ...wanted])].sort() } : k;
    const values = linesNow(p, t, now).map((l) => l.value);
    const as = withNew(sourcesIn(p, t, now), now, look.map, values)?.plan ?? now.plan;
    const plan = { ...as, pages: as.pages.map(add), more: as.more.map(add) };
    change(t, e.id, p.clock.now(), { plan });
  });
  const names = wanted.length === 0 ? '' : ` (${wanted.join(', ')})`;
  throw new Quoted(new XinuError('approval_mismatch', `${why}${names}`, { applied: false, because: why }));
}
/** A picture for the owner. The errand does not hang on it. */
export async function printOf(p: ErrandParts, tabs: ErrandTabs, e: Errand): Promise<string | undefined> {
  try {
    return (await p.browser().capture(tabs.lease(e))).sha256;
  } catch (error) {
    p.log().info('errands.proof', { errand: e.id, code: error instanceof XinuError ? error.code : 'failed' });
    return undefined;
  }
}
const lookAfter = async (tabs: ErrandTabs, e: Errand, page?: number): Promise<Look | null> => {
  try {
    return await tabs.look(e, page);
  } catch {
    return null;
  }
};

/**
 * A receipt that code has found on the page counts only when a model that reads the whole page finds nothing against it:
 * no list of words knows every way to say "thank you, but". It never makes a receipt of what code did not take for one.
 */
export async function unlessTakenBack(
  p: ErrandParts,
  { e, ctx }: { e: Errand; ctx?: Pick<ToolContext, 'runId' | 'stepId' | 'signal'> },
  look: Look | null,
  said: Said,
): Promise<Said> {
  if (said.state !== 'accepted' || look === null) return said;
  const { bot, space, threadId } = e;
  const runId = ctx?.runId ?? e.runId;
  const read = await p
    .reads(
      {
        ...{ of: { runId, bot, space, threadId }, ...(ctx === undefined ? {} : { stepId: ctx.stepId }) },
        labels: e.labels,
        text: saidOn(look.facts, e.record?.receives ?? []).join('\n'),
      },
      ctx?.signal ?? new AbortController().signal,
    )
    // The form is out, whatever becomes of the question.
    .catch((error: unknown) => {
      p.log().info('errands.read', {
        errand: e.id,
        code: error instanceof XinuError ? error.code : 'failed',
      });
      return null;
    });
  if (read === 'received') return said;
  const why =
    read === null
      ? 'nobody could check whether the page after it takes back its word of receipt'
      : 'the page after it thanks for the form and also says that something of it is not there';
  return { state: 'unconfirmed', said: why };
}

export interface Stepped {
  look: Look | null;
  /** `talk`: the window of the chat stands open. `stays`: nothing has left the page. `refused`: the site did not take it. `sent`: what was to lead on has sent the form. */
  is: 'known' | 'covered' | 'new' | 'stays' | 'refused' | 'sent' | 'unclear' | 'talk';
  said?: Said;
}
/** Sends the form on to its next page. */
export async function step(p: ErrandParts, tabs: ErrandTabs, o: PressOrder): Promise<Stepped> {
  const { e } = o;
  const before = tabs.at(e, o.snapshotId);
  controlFor(before, o.ref, 'step');
  // Whatever stands on the page from here on came by this button, also when it says once more that it opens a chat.
  const opens = e.plan.chat !== undefined && before.talk === undefined && opensChat(before.facts) === o.ref;
  const opened = (isOpened?: true): void => {
    if (!opens) return;
    p.store().tx((t) => withChat(p, t, readErrand(t, e.id), { isOpened }));
  };
  await pressOnce(p, tabs, o, before);
  opened(true);
  let look = await lookAfter(tabs, e);
  if (look === null) return { look, is: 'unclear' };
  requireLetOut(p, e, look);
  if (e.plan.chat !== undefined) {
    // Its window comes up some time after the form before it was sent.
    if (look.talk === undefined ? look.map.fields.length === 0 : look.talk.cases.length === 0)
      look = await lookForChat(p, tabs, e, { page: e.plan.at, isOpened: opens, signal: o.ctx.signal });
    const { talk } = look;
    const { visit } = look.facts;
    if (talk !== undefined) {
      const is = p.store().tx((t) => {
        const now = readErrand(t, e.id);
        const found = withTalk(now, talk.receives);
        const chat = begun(chatOf(now), { talk, visit }, p.clock.now(), (s) => t.clean(s, now.threadId));
        change(t, e.id, p.clock.now(), { plan: { ...found.plan, chat } });
        return found.is;
      });
      return { look, is };
    }
  }
  const about = { sent: before.map.fields.map((f) => f.id), receives: e.record?.receives ?? [] };
  const went = wentOn(look, { ...about, page: before.map.page });
  if (went.is === 'nothing') {
    // Nothing has come of it, so the same button may be pressed once more.
    opened();
    return { look: opens ? ((await lookAfter(tabs, e)) ?? look) : look, is: 'stays' };
  }
  if (went.is === 'refused') {
    // As after the last press: whatever goes out from here on needs a new signature.
    p.store().tx((t) => {
      keepOutcome(p, t, readErrand(t, e.id), went.said, keyOf(o.ctx));
    });
    return { look, is: 'refused' };
  }
  if (went.is === 'unknown') return { look, is: 'unclear' };
  const said = outcomeOf(look, { ...about, before: tabs.before(e) });
  if (look.map.fields.length === 0 && said.state === 'accepted') {
    const held = await unlessTakenBack(p, o, look, said);
    return held.state === 'accepted' ? { look, is: 'sent', said: held } : { look, is: 'unclear' };
  }
  // Without a word of the site for it, the page after this one is the next.
  if (look.map.page === e.plan.at) look = (await lookAfter(tabs, e, e.plan.at + 1)) ?? look;
  const { map } = look;
  if (map.fields.length === 0 && map.controls.length === 0) return { look, is: 'unclear' };
  const is = p.store().tx((t) => {
    const now = readErrand(t, e.id);
    const { plan, is: how } = withPage(sourcesIn(p, t, now), now, map);
    change(t, e.id, p.clock.now(), { plan });
    return how;
  });
  return { look, is };
}

export interface Submitted {
  said: Said;
  look: Look | null;
}
/** The last press, and what the site made of it (rules 20 and 21). */
export async function submit(p: ErrandParts, tabs: ErrandTabs, o: PressOrder): Promise<Submitted> {
  const { e } = o;
  const before = tabs.at(e, o.snapshotId);
  controlFor(before, o.ref, 'final');
  const shot = await printOf(p, tabs, e);
  try {
    await pressOnce(p, tabs, o, before);
  } catch (error) {
    if (isProvedUndone(error)) throw error;
    // It may be out. What the page says now decides, and nothing is pressed again.
    p.log().info('errands.press', { errand: e.id, code: error instanceof XinuError ? error.code : 'failed' });
  }
  const look = await lookAfter(tabs, e);
  requireLetOut(p, e, look);
  const found = outcomeOf(look, {
    sent: before.map.fields.map((f) => f.id),
    receives: e.record?.receives ?? [],
    before: tabs.before(e),
  });
  const said = await unlessTakenBack(p, o, look, found);
  const after = look === null ? undefined : await printOf(p, tabs, e);
  p.store().tx((t) => {
    const now = readErrand(t, e.id);
    const proof = {
      ...now.proof,
      ...(shot === undefined ? {} : { before: shot }),
      ...(after === undefined ? {} : { after }),
    };
    keepOutcome(p, t, { ...now, proof }, said, keyOf(o.ctx));
  });
  return { said, look };
}

/** Writes down what the site has said. What nobody knows is left to the engine, whose row says it. */
export function keepOutcome(p: ErrandParts, t: Tx, e: Errand, said: Said, key: string): void {
  const { proof } = e;
  // A purge has taken it away meanwhile, and nothing of it comes back.
  if (e.address === '') return;
  const outcome = { said: said.said };
  if (said.state === 'unconfirmed') return void change(t, e.id, p.clock.now(), { outcome, proof });
  if (said.state === 'accepted') {
    const reference = said.reference === undefined ? {} : { reference: said.reference };
    return void end(p, t, e, {
      state: 'accepted',
      step: 'accepted',
      more: { outcome, proof, pressId: key, ...reference },
    });
  }
  // The request was made, whatever the site thought of it: the ledger counts it, and a new one needs a new signature.
  const mine = releasesOf(t, e.id).find((x) => x.actionId === key && x.state === 'dispatched');
  if (mine !== undefined) endRelease(t, e.id, mine.n, 'done');
  end(p, t, e, {
    ...{ state: 'refused_by_site', step: 'refused' },
    more: { outcome, proof, pressId: key, pressedAt: undefined, followUpDue: undefined },
  });
}
