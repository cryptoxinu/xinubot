import type { ErrandState, ErrandStep } from '@xinu/proto';
import { type Reader, findRun } from '../engine/rows.ts';
import { pushInput } from '../engine/run-states.ts';
import { type TransitionHook, byOwner } from '../engine/registry.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { takeBack } from '../gateway/asked.ts';
import { sameJson } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { drawCard } from './card.ts';
import { earlierOf, isUnderWay, keyOfPages } from './earlier.ts';
import type { ErrandParts } from './parts.ts';
import { type SourceParts, questionOf } from './sources.ts';
import { changesOf, digestOfRecord, fieldsOf, linesFor, sheetOf } from './sheet.ts';
import {
  change,
  dropHeld,
  endRelease,
  errandsWhere,
  findErrand,
  linesOf,
  planRelease,
  putLines,
  readErrand,
  releasesOf,
  stepsGone,
} from './store.ts';
import { CHAT_PAGE } from './talk.ts';
import { endOffer, endTerms, hasTerm, isSigned, stageTerms } from './term.ts';
import type { Errand, ErrandPatch, Release } from './types.ts';
import { OVER } from './types.ts';
import type { TakesOut } from './withdraw.ts';

const FOLLOW_UP_MS = 14 * 24 * 60 * 60_000;
/** So many messages one signature is good for. A talk that is longer has gone another way than the owner thought. */
const MOST_MESSAGES = 60;

export const sourcesIn = (p: ErrandParts, r: Reader, e: Errand): SourceParts => ({
  ...{ r, space: e.space, answers: p.answers(), key: () => p.key.now() },
  ...(e.plan.insists === undefined ? {} : { insists: e.plan.insists }),
});
export function set(
  p: ErrandParts,
  t: Tx,
  e: Errand,
  state: ErrandState,
  step: ErrandStep,
  more: ErrandPatch = {},
): Errand {
  return drawCard(p, t, change(t, e.id, p.clock.now(), { ...more, state, step }));
}
/** The run that waits for this errand goes on. */
export function wake(p: ErrandParts, t: Tx, e: Errand, state: 'sent' | 'discarded' = 'sent'): void {
  p.signals().reviewEnded(t, { ref: e.id, state });
  // The card stands there a moment before the run waits for it. An answer from that moment is kept for the run.
  const run = findRun(t, e.runId);
  if (run?.state === 'running') pushInput(t, run, { kind: 'draft', ref: e.id, state });
}

/**
 * Lays a new revision before the owner: its record, its lines and the terms for it. What was signed for the one before
 * ends in the same transaction, so that two of them never allow a press (rules 13 and 14).
 */
export function layOut(p: ErrandParts, t: Tx, was: Errand): Errand {
  const now = p.clock.now();
  endTerms(p, t, was.plan.signed, 'a new sheet');
  // Every page that is known stands on the sheet, also one that had asked for nothing new.
  const { again: ticked, ...before } = was.plan;
  const plan = { ...before, pages: [...before.pages, ...before.more], more: [] };
  const appKey = keyOfPages(p.key.now(), was.space, plan.pages) ?? was.appKey;
  const rev = was.rev + 1;
  const parts = sourcesIn(p, t, was);
  const all = linesFor(parts, plan);
  const byField = new Map(all.map((l) => [l.field, l]));
  const pageOf = new Map(fieldsOf(plan).map((x) => [x.field.id, x]));
  const laid = { ...was, appKey, plan: { ...plan, lines: all } };
  // By what now stands on it: the request is another one when the owner answers otherwise.
  change(t, was.id, now, { ...laid, rev, signedRev: undefined });
  putLines(
    t,
    was.id,
    rev,
    [...sheetOf(parts, laid, rev).values].map(([field, value]) => ({
      ...{ field, page: pageOf.get(field)?.page ?? 1, label: pageOf.get(field)?.field.label ?? '' },
      ...{ value, source: byField.get(field)?.source ?? { kind: 'blank', field }, state: 'planned' },
    })),
    now,
  );
  const same = earlierOf(t, readErrand(t, was.id), now);
  const [first] = same;
  // What they have said holds for the last one that they knew of. Once another one went out it is asked anew.
  const isKnown = first?.errandId === ticked?.errandId && first?.at === ticked?.at;
  const again = isKnown ? ticked : first && { errandId: first.errandId, at: first.at, ticked: false };
  const e = { ...laid, plan: { ...laid.plan, ...(again === undefined ? {} : { again }) } };
  const made = sheetOf(parts, e, rev);
  const changes = plan.signed === undefined ? [] : changesOf(plan.signed, made.record);
  const record = { ...made.record, ...(changes.length === 0 ? {} : { changes }) };
  const next = { ...e, rev, record };
  change(t, was.id, now, { ...next, signedRev: undefined });
  // An unanswered question leaves nothing to sign, and a sheet of before is not signed for this one.
  const pendingId = made.isReady ? stageTerms(p, t, next, record) : undefined;
  if (pendingId === undefined) endOffer(p, t, was);
  return set(p, t, readErrand(t, was.id), 'waiting_owner', was.plan.signed === undefined ? 'sheet' : 'more', {
    pendingId,
  });
}

const newestCard = (r: Reader): string =>
  String(r.prepare('SELECT id FROM cards ORDER BY rowid DESC LIMIT 1').get()?.['id'] ?? '');

/** In the transaction that signs a mandate: the errands whose terms were on it go on by what was signed. */
export function onSigned(p: ErrandParts, t: Tx): void {
  for (const e of errandsWhere(
    t,
    "state = 'waiting_owner' AND pending_id IS NOT NULL AND record IS NOT NULL",
  )) {
    const signed = isSigned(t, e.pendingId ?? '');
    const { record } = e;
    if (signed === null || record === undefined || !hasTerm(t, record)) continue;
    if (isLapsed(p, e)) {
      wake(p, t, expire(p, t, e), 'discarded');
      continue;
    }
    const { mandateId, deviceId } = signed;
    const { chat } = e.plan;
    // Whatever stands in its window now is what they have signed for.
    const talk =
      chat === undefined
        ? {}
        : { chat: { ...chat, since: p.clock.now(), after: newestCard(t), isOther: undefined } };
    if (deviceId !== null) learn(p, t, e, deviceId);
    set(p, t, e, 'running', 'working', {
      ...{ mandateId, signedRev: e.rev, pendingId: undefined, plan: { ...e.plan, ...talk, signed: record } },
    });
    wake(p, t, e);
  }
}
/**
 * An answer that stood beside a question on a signed sheet is the owner's answer to it from now on (rule 8), and what they
 * typed is kept as a draft for the next form (rule 11).
 */
function learn(p: ErrandParts, t: Tx, e: Errand, deviceId: string): void {
  const answers = p.answers();
  const fields = new Map(fieldsOf(e.plan).map((x) => [x.field.id, x.field]));
  for (const line of e.record?.lines ?? []) {
    const f = fields.get(line.field);
    if (f === undefined || f.consent !== undefined) continue;
    const { source } = line;
    try {
      t.savepoint(() => {
        if (source.kind === 'answer' || source.kind === 'figure')
          answers.pair(t, { recordId: source.record, rev: source.rev }, questionOf(f), {
            ...{ signedBy: deviceId, labels: e.labels },
          });
        else if (source.kind === 'owner' && f.kind !== 'check' && line.shown !== '')
          answers.learn(t, {
            ...{ space: e.space, label: f.label, text: line.shown, errandId: e.id, labels: e.labels },
          });
      });
    } catch (error) {
      // The sheet is signed all the same: the next form asks once more.
      if (!(error instanceof XinuError)) throw error;
      p.log().info('errands.learn', { errand: e.id, code: error.code });
    }
  }
}

/** Nobody keeps its tab any longer. After the transaction, as the browser has rows of its own. */
export function letGo(p: ErrandParts, { id, leaseId }: Errand): void {
  queueMicrotask(() => {
    p.forget(id);
    if (leaseId === undefined) return;
    try {
      p.browser().unpin(leaseId);
    } catch {
      // It went with its page.
    }
  });
}
/**
 * Ends it: nothing more goes out, and what was signed for it is gone (rule 19). `keepsTab`: the engine still reads there
 * what came of the last press, and whoever has the last look lets it go (R-617).
 */
export function end(
  p: ErrandParts,
  t: Tx,
  e: Errand,
  o: { state: ErrandState; step: ErrandStep; more?: ErrandPatch; keepsTab?: boolean },
): Errand {
  endTerms(p, t, e.plan.signed, 'the errand is over');
  endOffer(p, t, e);
  const asks = e.plan.chat?.asks;
  if (asks !== undefined) takeBack(t, asks.card);
  const next = set(p, t, e, o.state, o.step, { ...o.more, pendingId: undefined });
  // The owner goes on in this page, or the bot does once it has a new signature.
  if (o.state === 'handed_over') freed(p, e);
  else if (o.state !== 'refused_by_site' && o.keepsTab !== true) letGo(p, e);
  return next;
}
/** The owner sends it by hand from here on, so nothing that they do in the page is held back. */
function freed(p: ErrandParts, { leaseId }: Errand): void {
  if (leaseId === undefined) return;
  queueMicrotask(() => {
    p.browser()
      .letGo(leaseId)
      .catch(() => undefined);
  });
}

/**
 * Whether what is about to go out is what the owner has signed, worked out anew from the rows (rule 18). Throws with the
 * reason, and then nothing goes. Called before a release and once more in the transaction that writes it down.
 */
export function requireSigned(
  p: ErrandParts,
  r: Reader,
  id: string,
  target: Record<string, unknown>,
  states: readonly ErrandState[] = ['running'],
): Errand {
  const e = readErrand(r, id);
  const { record } = e;
  const no = (why: string): never => {
    throw new XinuError('approval_mismatch', why);
  };
  if (record === undefined || e.signedRev !== e.rev || !states.includes(e.state))
    return no('the owner has not signed this sheet, or it is not in force any more');
  if (record.limit.until <= p.clock.now()) no('the time that the owner has signed for is over');
  if (e.mandateId === undefined || !p.mandates().inForce(e.mandateId, r) || !hasTerm(r, record))
    no('what the owner has signed for this form was taken back');
  const digest = digestOfRecord(record);
  const made = sheetOf(sourcesIn(p, r, e), e, e.rev, { isLaidOut: true });
  const { changes, ...now } = { ...made.record, changes: record.changes };
  if (!sameJson({ ...now, ...(changes === undefined ? {} : { changes }) }, record))
    no('something on the sheet is not what it was when the owner signed it: use `ask` again');
  // What was kept of the lines is a second witness: one that says something else stops it, whichever of the two is right.
  const kept = linesOf(r, e.id, e.rev);
  if (kept.length !== made.values.size || kept.some((l) => made.values.get(l.field) !== l.value))
    no('the kept lines are not those that the owner signed: use `ask` again');
  if (target['digest'] !== digest || target['formDigest'] !== e.formDigest || target['origin'] !== e.origin)
    no('this is for another sheet');
  if (spentOf(r, e) >= record.limit.microUsd) no('the amount that the owner has signed for is used up');
  return e;
}
/**
 * The same request went out before, and the owner has not said on this sheet that it shall go again (rules 2 and 25). They
 * said it of the last one that had gone out when they signed, so one that went out since stops it.
 */
export function requireFirst(p: ErrandParts, r: Reader, e: Errand): void {
  const { again } = e.record ?? {};
  const last = earlierOf(r, e, p.clock.now()).find((x) => !isUnderWay(x));
  if (last === undefined) return;
  if (again?.ticked === true && again.errandId === last.errandId && again.at === last.at) return;
  throw new XinuError('approval_mismatch', 'the same request went out before: use `ask` again');
}
/** What the work on it has cost since it began. */
function spentOf(r: Reader, e: Errand): number {
  const row = r
    .prepare('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage WHERE run_id = ? AND created_at >= ?')
    .get([e.runId, e.plan.chat?.since ?? e.createdAt]);
  return Number(row?.['n']);
}

const KINDS: Readonly<Record<string, Release['kind']>> = {
  ...{ fill: 'fill', operate: 'fill', step: 'step', submit: 'final', say: 'step' },
};
/** Our own facts put it there. A row without it names no errand. */
export const idOf = (a: Action): string => {
  const id = a.target['errandId'];
  return typeof id === 'string' ? id : '';
};

/**
 * The ledger of what can reach the site, in the transactions of the engine: a release stands there before its act and
 * keeps the end that the act had (rules 18 to 20). The last press is there once, whatever anybody asks for.
 */
export const onRelease =
  (p: ErrandParts): TransitionHook =>
  (t, a) => {
    const kind = KINDS[a.operation];
    if (kind === undefined) return;
    const now = p.clock.now();
    if (a.state === 'dispatched') {
      const e = requireSigned(p, t, idOf(a), a.target);
      const all = releasesOf(t, e.id);
      if (all.some((x) => x.state === 'unknown' || (x.kind === 'final' && x.rev === e.rev)))
        throw new XinuError('approval_mismatch', 'a press of this form is out already');
      // Also before a page that goes on: it can turn out to be the last one.
      if (kind !== 'fill') requireFirst(p, t, e);
      if (kind === 'final') {
        // No mode lets this pass: a tick that covers exactly this record, or the owner's yes to this very press.
        const isTicked =
          e.record?.releases.submit === true &&
          e.record.obligation === 'none' &&
          a.target['orders'] === undefined;
        if (!byOwner(a) && !(isTicked && a.authorisedBy?.startsWith('grant:') === true))
          throw new XinuError('approval_mismatch', 'the owner has not said that this form is sent');
      }
      const page = Number(a.target['page'] ?? 1);
      const said = all.filter((x) => x.page === CHAT_PAGE);
      if (a.operation === 'say') {
        if (page !== CHAT_PAGE || e.plan.at !== CHAT_PAGE)
          throw new XinuError('approval_mismatch', 'the chat is not open yet');
        if (e.plan.chat?.isOther === true)
          throw new XinuError(
            'approval_mismatch',
            'this is another chat than the one that was signed for: use `ask`',
          );
        if (said.filter((x) => x.rev === e.rev).length >= MOST_MESSAGES)
          throw new XinuError('approval_mismatch', 'so many messages are not signed for: use `ask` again');
      } else if (
        kind === 'step' &&
        stepsGone(
          all.filter((x) => !said.includes(x)),
          { rev: e.rev, page },
        ) >= (e.record?.releases.steps ?? 0)
      )
        throw new XinuError('approval_mismatch', 'the owner has not signed for one more page');
      const fields = (a.target['fields'] ?? {}) as Record<string, string>;
      planRelease(t, e.id, { rev: e.rev, kind, page, fields, actionId: a.id, at: now });
      if (kind === 'final')
        change(t, e.id, now, {
          state: 'pressed',
          pressId: a.id,
          pressedAt: now,
          followUpDue: now + FOLLOW_UP_MS,
        });
      return;
    }
    const e = findErrand(t, idOf(a));
    if (e === null) return;
    const all = releasesOf(t, e.id);
    // The files that a fill has attached end with it when it is cut off.
    const files = all.filter((x) => x.actionId?.startsWith(`${a.id}/`) === true && x.state === 'dispatched');
    const mine = all.find((x) => x.actionId === a.id);
    if (mine === undefined) {
      // The owner said no to the last press, or nobody answered: the errand goes on or ends by what the bot does next.
      if (kind === 'final') drawCard(p, t, e);
      return;
    }
    if (a.state === 'confirmed' || a.state === 'failed') {
      if (mine.state === 'dispatched') endRelease(t, e.id, mine.n, a.state === 'confirmed' ? 'done' : 'gone');
      if (e.state === 'unconfirmed') settle(p, t, e, { arrived: a.state === 'confirmed', kind });
      // Its last word was written down before this release had its end.
      else if (OVER.has(e.state)) drawCard(p, t, e);
      else if (kind === 'final' && e.state === 'pressed' && a.state === 'failed')
        set(p, t, e, 'running', 'working', { pressId: undefined, pressedAt: undefined });
    } else if (a.state === 'unconfirmed') {
      // The site had answered, and that was written down before the daemon ended: its word stays.
      if (e.pressId === a.id && (e.state === 'accepted' || e.state === 'refused_by_site'))
        return void endRelease(t, e.id, mine.n, 'done');
      for (const x of [mine, ...files]) endRelease(t, e.id, x.n, 'unknown');
      // Of what only stood in the fields nothing was sent, unless a file was on its way (rule 19).
      const isDoubt =
        kind !== 'fill' || releasesOf(t, e.id).some((x) => x.kind === 'file' && x.state === 'unknown');
      if (!isDoubt) return void end(p, t, e, { state: 'interrupted', step: 'interrupted' });
      end(p, t, e, {
        ...{ state: 'unconfirmed', step: 'unconfirmed' },
        keepsTab: kind === 'final' && p.hasTab(e.id),
        more: {
          // The owner answers for this very act, whichever it was.
          ...{ pressId: a.id, pressedAt: e.pressedAt ?? mine.at },
          ...(e.outcome === undefined ? { outcome: { said: 'nobody saw what came of it' } } : {}),
        },
      });
    }
  };
/** The owner, or a look that proves it, has said how an unknown press ended (rule 22). */
function settle(
  p: ErrandParts,
  t: Tx,
  e: Errand,
  { arrived, kind }: { arrived: boolean; kind: Release['kind'] },
): void {
  letGo(p, e);
  const resolved = arrived ? ('arrived' as const) : ('not_arrived' as const);
  // A page or a file of a form that was never sent to its end. That something of it is there is not forgotten.
  if (kind !== 'final')
    return void set(p, t, e, 'interrupted', 'interrupted', { resolved, followUpDue: undefined });
  const state = arrived ? 'accepted' : 'closed';
  set(p, t, e, state, state, { resolved, ...(arrived ? {} : { followUpDue: undefined }) });
}

/** Its run is over, so nobody goes on with it (rule 19). What is out keeps its own end. */
export function onRunEnd(p: ErrandParts, t: Tx, runId: string): void {
  for (const e of errandsWhere(t, 'run_id = ?', [runId])) {
    if (e.state === 'refused_by_site' || e.state === 'unconfirmed') letGo(p, e);
    if (OVER.has(e.state) || e.state === 'interrupted' || e.state === 'pressed') continue;
    end(p, t, e, { state: 'interrupted', step: 'interrupted' });
  }
}

/** A sheet of permissions was stopped or its time is over: the forms that stood on it send nothing more (rule 19). */
export function onStop(p: ErrandParts, t: Tx, mandateId: string): void {
  for (const e of errandsWhere(t, "mandate_id = ? AND state IN ('running', 'waiting_owner')", [mandateId]))
    end(p, t, e, { state: 'interrupted', step: 'interrupted' });
}
/**
 * A value of it was noticed late and goes into the vault. A form that was still to be sent is closed, for its sheet is not
 * what the owner has read any more. One that went out stays on the list without the value.
 */
export const takesOut =
  (p: ErrandParts): TakesOut =>
  (t, id, rewrite) => {
    // The terms are found by the digest of the record, which is another one once a word of it has changed.
    endTerms(p, t, readErrand(t, id).plan.signed, 'a part of it went into the vault');
    rewrite();
    dropHeld(t, id);
    const e = readErrand(t, id);
    // A press that is on its way finds its terms gone, and keeps the end that the engine learns of.
    if (OVER.has(e.state) || e.state === 'interrupted' || e.state === 'pressed')
      return void drawCard(p, t, e);
    wake(p, t, end(p, t, e, { state: 'closed', step: 'closed' }), 'discarded');
  };
/** The time that its sheet gives it is over. */
export const isLapsed = (p: ErrandParts, e: Errand): boolean => e.plan.limit.until <= p.clock.now();
export const expire = (p: ErrandParts, t: Tx, e: Errand): Errand =>
  end(p, t, e, {
    ...{ state: 'interrupted', step: 'interrupted' },
    more: { outcome: { said: 'nobody signed it before its time was over' } },
  });
/**
 * Something else was signed since, so the offer on an open card is not the one that a signature would fit any more. One
 * that has lapsed is made anew for the same record.
 */
export function redraw(p: ErrandParts, t: Tx): void {
  for (const e of errandsWhere(
    t,
    "state = 'waiting_owner' AND pending_id IS NOT NULL AND record IS NOT NULL",
  )) {
    const { record, pendingId = '' } = e;
    if (record === undefined || isSigned(t, pendingId) !== null) continue;
    if (isLapsed(p, e)) {
      expire(p, t, e);
      continue;
    }
    const isThere = p
      .mandates()
      .waiting(t)
      .some((d) => d.id === pendingId);
    if (isThere) drawCard(p, t, e);
    else set(p, t, e, e.state, e.step, { pendingId: stageTerms(p, t, e, record) });
  }
}
