import { pressGateFor } from '../browser/press-gate.ts';
import type { ActResult } from '../browser/types.ts';
import { Quoted, XinuError } from '../errors.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { isProvedUndone } from './fill.ts';
import { end, requireFirst } from './flow.ts';
import { type Said, isRefused, outcomeOf } from './outcome.ts';
import { withPage } from './pages.ts';
import { type ErrandParts, keyOf } from './parts.ts';
import { change, endRelease, readErrand, releasesOf } from './store.ts';
import type { Tx } from '../store/index.ts';
import { type ErrandTabs, type Look, click } from './tab.ts';
import { signedLines } from './typed.ts';
import type { Control, Errand, KeptPage } from './types.ts';
import { isSamePage } from './pages.ts';
import { keptOf } from './map.ts';
import { requireAsSigned } from './verify.ts';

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
  if (c.class === is) return c;
  const say = {
    order: 'this one is only for the owner to press',
    unknown: 'nobody knows what this one does: use `ask` with `control`, and the owner says it',
    step: 'this one goes on to the next page: use `step`',
    final: 'this one sends the form: use `submit`',
  }[c.class];
  throw new XinuError(c.class === 'order' ? 'policy_blocked' : 'invalid_argument', `${say} (${c.why})`);
}

/**
 * Presses once. All that was signed is checked against the page twice: before the page is touched, and when the pointer is
 * there (rule 20). What differs ends it with the proof that nothing was sent.
 */
async function pressOnce(p: ErrandParts, tabs: ErrandTabs, o: PressOrder, was: Look): Promise<ActResult> {
  const { e, snapshotId, ref, is, ctx } = o;
  tabs.mark(e, was);
  const target = ctx.approved?.target ?? {};
  return p.browser().press(tabs.lease(e), snapshotId, click(ref), {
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
      const given = (field: string): string | undefined => tabs.file(e, field)?.digest;
      requireAsSigned(got, { record: e.record, map, lines, given, ref, is });
      requireGoing(ctx);
    },
    // While it is sent, what stands in it leaves for nobody else, wherever the page or the site leads it.
    ...{ to: e.record?.receives ?? [], sends: true, signal: ctx.signal },
  });
}
/**
 * The page wanted to send it to somebody who is not on the sheet, and all of it was held back: nothing has gone out. They
 * go on the next sheet by name. A form that is sent through another window is the owner's.
 */
function requireLetOut(p: ErrandParts, e: Errand, look: Look | null): void {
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
    const plan = { ...now.plan, pages: now.plan.pages.map(add), more: now.plan.more.map(add) };
    change(t, e.id, p.clock.now(), { plan });
  });
  const names = wanted.length === 0 ? '' : ` (${wanted.join(', ')})`;
  throw new Quoted(new XinuError('approval_mismatch', `${why}${names}`, { applied: false, because: why }));
}
/** A picture for the owner. The errand does not hang on it. */
async function printOf(p: ErrandParts, tabs: ErrandTabs, e: Errand): Promise<string | undefined> {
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

export interface Stepped {
  look: Look | null;
  /** `stays`: the site did not take the page. `sent`: what was to lead on has sent the form. */
  is: 'known' | 'covered' | 'new' | 'stays' | 'sent' | 'unclear';
  said?: Said;
}
/** Sends the form on to its next page. */
export async function step(p: ErrandParts, tabs: ErrandTabs, o: PressOrder): Promise<Stepped> {
  const { e } = o;
  const before = tabs.at(e, o.snapshotId);
  controlFor(before, o.ref, 'step');
  await pressOnce(p, tabs, o, before);
  let look = await lookAfter(tabs, e);
  if (look === null) return { look, is: 'unclear' };
  requireLetOut(p, e, look);
  if (isSamePage(keptOf(look.map), keptOf(before.map))) {
    // It is pressed again only when it is sure that the site has not taken it.
    const { facts, map } = look;
    const isTold = facts.pressed === 'seen' && (isRefused(facts) || map.errors.length > 0);
    return { look, is: facts.pressed === 'nothing' || isTold ? 'stays' : 'unclear' };
  }
  const said = outcomeOf(look, {
    sent: before.map.fields.map((f) => f.id),
    receives: e.record?.receives ?? [],
    before: tabs.before(e),
  });
  if (look.map.fields.length === 0 && said.state === 'accepted') return { look, is: 'sent', said };
  // Without a word of the site for it, the page after this one is the next.
  if (look.map.page === e.plan.at) look = (await lookAfter(tabs, e, e.plan.at + 1)) ?? look;
  const { map } = look;
  if (map.fields.length === 0 && map.controls.length === 0) return { look, is: 'unclear' };
  const is = p.store().tx((t) => {
    const now = readErrand(t, e.id);
    const { plan, is: how } = withPage({ r: t, space: e.space, answers: p.answers() }, now, map);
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
  const said = outcomeOf(look, {
    sent: before.map.fields.map((f) => f.id),
    receives: e.record?.receives ?? [],
    before: tabs.before(e),
  });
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
