import type {
  GrantState,
  Labels,
  MandateChangeAnswer,
  MandateDraft,
  MandateLeft,
  MandateOffer,
  MandateSelection,
  MandateShrinkRequest,
  MandateTermView,
  MandateView,
} from '@xinu/proto';
import { mandateLeft } from '../../engine/budget.ts';
import { attendedTime, countingTime, doubtPeriods, isSetBack, trustMonth } from '../../engine/periods.ts';
import { type Reader, findRun } from '../../engine/rows.ts';
import type { Action, ActionStates, LimitName } from '../../engine/types.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import { noteWrongClock } from '../../engine/wrong-clock.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Disowned } from '../../gateway/ports.ts';
import type { Row, Store, Tx } from '../../store/index.ts';
import { findAccount, omit } from '../case.ts';
import { type OfMandates, accountOf, readGrant, toolDigestOf } from '../grants.ts';
import { type For, forDraft, isShownTo, openTalkFor } from './audience.ts';
import { type Work, bind, choose, settleChoices } from './binding.ts';
import { commit } from './commit.ts';
import { perDayOf, usedToday } from './counts.ts';
import { type Draft, closeDraft, draftsWhere, openDraft, settleCard } from './drafts.ts';
import { finite } from './draw.ts';
import { dropTold, readAllGroups, readGroupsOf } from './groups.ts';
import { isFirstLookDue, lookAtTerms, lookWhose } from './first-look.ts';
import { type FromNowOn, fromNowOn } from './from-now-on.ts';
import type { MandateParts } from './parts.ts';
import { type Proposer, propose } from './propose.ts';
import { type Forgotten, type Purging, purge, purgeDraft, purgeRow, purgeTerm } from './purge.ts';
import { refresh } from './renewal.ts';
import { type StoppedThing, keepBacked, mustEnd } from './restored.ts';
import { raise } from './revisions.ts';
import {
  type Mandate,
  findMandate,
  goneSigner,
  inForce,
  mandateOf,
  readMandate,
  termRows,
  whyNot,
} from './rows.ts';
import { shrink } from './shrink.ts';
import { type StagedFrom, draw, stage } from './stage.ts';
import { type OnStop, stop } from './stop.ts';
import { insideQuotes } from '../outside-name.ts';

export type { Work } from './binding.ts';
export type { Proposer } from './propose.ts';
export type { Forgotten } from './purge.ts';
export type { OnStop } from './stop.ts';

/** How long a sheet that a device began waits for its signature. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/** What the rest of the daemon asks of the mandates (L42, port `mandates`). */
export interface Mandates {
  /** Before a sheet about groups of contacts is drawn, so that it says who is in them now (R-630). It never throws. */
  readGroups(draft: Pick<MandateDraft, 'add'>): Promise<void>;
  /** `runId`: the run that asks for it. What a private talk asks for is of that talk. */
  stage(t: Tx, draft: MandateDraft, from: { labels: Labels; runId?: string }): MandateOffer;
  /** Takes an offer back that nobody has answered, once what it was made for is over. */
  withdraw(t: Tx, pendingId: string): void;
  propose(t: Tx, draft: MandateDraft, from: Proposer): { pendingId: string; cardId: string };
  /** The one way a mandate comes or grows. */
  commit(t: Tx, s: MandateSelection, deviceId: string): MandateChangeAnswer;
  bind(t: Tx, work: Work, mandateId: string): void;
  /** For work that names no mandate: takes the one that fits, or asks which. Null when none does. */
  choose(
    t: Tx,
    work: Work,
    o: { bot: string; space: string; job: string; threadId: string },
  ): { mandateId: string } | { cardId: string } | null;
  of(runId: string): string | null;
  inForce(mandateId: string, r?: Reader): boolean;
  awayDays(r: Reader, mandateId: string): number;
  left(mandateId: string): MandateLeft & { decides: LimitName };
  shrink(
    t: Tx,
    id: string,
    less: Omit<MandateShrinkRequest, 'clientOpId'>,
    deviceId: string,
  ): MandateChangeAnswer;
  stop(t: Tx, mandateId: string, deviceId?: string): MandateChangeAnswer;
  /** In `wire`, through `Host.extend`: runs in the transaction that stops one, or lets it rest at its end. */
  onStop(fn: OnStop): void;
  /** The same for one that is signed, for the first time or again. */
  onSigned(fn: OnSigned): void;
  /** `shows`: whether whoever asks may see one that is for this device alone, or for all where it is null. */
  view(r: Reader, only?: { bot: string; space: string }, shows?: (whose: For) => boolean): MandateView[];
  waiting(r: Reader): Draft[];
  purge(t: Tx, who: Forgotten, tombstoneId: string): void;
  /** The same for one row that a purge found by its words. */
  purgeRow(t: Tx, what: 'mandate' | 'term' | 'draft', id: string, tombstoneId: string): void;
  /** What a line of the ledger says of a mandate, done again where this database is older than it (L34, rule 32). */
  replay(t: Tx, thing: StoppedThing, line: string): void;
  /**
   * After a restore, once the whole ledger has been gone through. The day stays used up until it ends, for nobody knows
   * what was sent and spent in it; the month counts again with what the backup knew.
   */
  reconciled(t: Tx): void;
}

/** What another part does in the transaction that signs a mandate. */
export type OnSigned = (t: Tx, mandateId: string) => void;

/** What "This was not me" did, by name. */
export interface TakenBack {
  ended: string[];
  /** These wait for the owner's own signature. */
  rests: string[];
  /** The owner has signed these since one of the devices had. */
  since: string[];
  /** How many sheets waited. */
  asked: number;
}
/** These names stand on a card that every device reads. */
const nameOf = (m: Mandate): string =>
  m.privateTo !== undefined
    ? 'a mandate of a talk that is only on one device'
    : m.everyday
      ? `what “${m.bot}” may do from now on`
      : `the mandate “${insideQuotes(m.purpose)}”`;

export class StoredMandates implements Mandates, OfMandates {
  readonly #p: MandateParts;
  readonly #store: () => Store;
  readonly #log: Logger;
  readonly #states: () => ActionStates;
  readonly #onStop: OnStop[] = [];
  readonly #onSigned: OnSigned[] = [];

  constructor(o: MandateParts & { store: () => Store; states: () => ActionStates; log: Logger }) {
    this.#p = o;
    this.#store = o.store;
    this.#log = o.log;
    this.#states = o.states;
  }

  async readGroups({ add = [] }: Pick<MandateDraft, 'add'>): Promise<void> {
    await readGroupsOf(this.#reading(), add);
  }
  /**
   * Reads the groups of every term in force, so that the owner hears of somebody new before the first act. False: a book has
   * not answered.
   */
  readAllGroups(): Promise<boolean> {
    return readAllGroups(this.#reading());
  }
  #reading(): { store: Store; clock: MandateParts['clock']; log: Logger } {
    return { store: this.#store(), clock: this.#p.clock, log: this.#log };
  }
  stage(t: Tx, draft: MandateDraft, from: StagedFrom): MandateOffer {
    return stage(this.#p, t, draft, from);
  }
  propose(t: Tx, draft: MandateDraft, from: Proposer): { pendingId: string; cardId: string } {
    return propose(this.#p, t, draft, from);
  }
  commit(t: Tx, s: MandateSelection, deviceId: string, more: { keyId?: string } = {}): MandateChangeAnswer {
    const answer = commit(this.#p, t, s, deviceId, more);
    for (const fn of this.#onSigned) fn(t, answer.mandateId);
    return answer;
  }
  /** What a removed device had signed is signed again by a gesture of its own, and never among others (SEC-190). */
  mustBeAlone(t: Tx, selections: readonly MandateSelection[]): void {
    if (selections.length > 1 && selections.some((s) => openDraft(t, s.pendingId).offer.signer !== undefined))
      throw new XinuError('invalid_argument', 'what a removed device had signed is signed alone');
  }

  fromNowOn(t: Tx, a: Action, o: Parameters<typeof fromNowOn>[3]): FromNowOn | null {
    return fromNowOn(this.#p, t, a, o);
  }

  bind(t: Tx, work: Work, mandateId: string): void {
    bind(this.#p, t, work, mandateId);
  }
  choose(...[t, work, o]: Parameters<Mandates['choose']>): ReturnType<Mandates['choose']> {
    return choose(this.#p, t, work, o);
  }
  settleChoices(t: Tx): Work[] {
    return settleChoices(this.#p, t);
  }
  of(runId: string): string | null {
    return this.#store().readTx((r) => findRun(r, runId)?.mandate ?? null);
  }

  inForce(mandateId: string, r?: Reader): boolean {
    const look = (x: Reader): boolean => inForce(x, mandateId, attendedTime(x, this.#p.clock.now()));
    return r === undefined ? this.#store().readTx(look) : look(r);
  }
  awayDays(r: Reader, mandateId: string): number {
    return readMandate(r, mandateId).awayDays;
  }
  left(mandateId: string): MandateLeft & { decides: LimitName } {
    return this.#store().readTx((r) => mandateLeft(r, mandateId, this.#p.clock.now()));
  }

  shrink(...[t, id, less, deviceId]: Parameters<Mandates['shrink']>): MandateChangeAnswer {
    return shrink(this.#p, t, id, less, { deviceId });
  }
  stop(t: Tx, mandateId: string, deviceId?: string): MandateChangeAnswer {
    return omit(this.#end(t, mandateId, { deviceId: deviceId ?? null }), 'work');
  }
  #end(t: Tx, id: string, o: Omit<Parameters<typeof stop>[3], 'states' | 'onStop'>): ReturnType<typeof stop> {
    return stop(this.#p, t, id, { ...o, states: this.#states(), onStop: this.#onStop });
  }
  onStop(fn: OnStop): void {
    this.#onStop.push(fn);
  }
  onSigned(fn: OnSigned): void {
    this.#onSigned.push(fn);
  }

  touched(t: Tx, mandateId: string, reason: string): void {
    const state = t.prepare('SELECT state FROM mandates WHERE id = ?').get([mandateId])?.['state'];
    if (state === 'in_force' || state === 'suspended') raise(this.#p, t, mandateId, { act: reason });
  }
  suspendAll(t: Tx): void {
    keepBacked(t, this.#p.clock.now());
    this.#suspend(t, '1', [], 'restore');
    doubtPeriods(t, this.#p.clock.now());
  }
  signerGone(t: Tx, keyId: string): void {
    this.#suspend(t, 'key_id = ?', [keyId], SIGNER_GONE);
  }
  #suspend(t: Tx, where: string, params: string[], reason: string): void {
    const rows = t
      .prepare(`SELECT id FROM mandates WHERE state = 'in_force' AND ${where} ORDER BY id`)
      .all(params);
    for (const row of rows)
      raise(this.#p, t, String(row['id']), {
        ...{ act: reason, set: { state: 'suspended', state_reason: reason } },
      });
  }
  endBot(t: Tx, bot: string): void {
    for (const id of openIds(t, 'bot = ?', [bot]))
      this.#end(t, id, { deviceId: null, reason: 'bot_removed' });
    this.#lapse(t, draftsWhere(t, "state = 'open' AND bot = ?", [bot]));
  }

  endTool(t: Tx, tool: string): void {
    const isFor = (d: Draft): boolean =>
      d.offer.terms.some(
        ({ digest, grant }) =>
          digest === undefined && grant.tool === tool && toolDigestOf(t, grant) !== grant.toolDigest,
      );
    const waiting = draftsWhere(t, "state = 'open'").filter(isFor);
    // A sheet that is offered by itself, such as a renewal, goes on without it at the next look.
    this.#lapse(t, waiting);
    for (const { actionId } of waiting) if (actionId !== undefined) this.#p.redrawAction(t, actionId);
  }

  /**
   * "This was not me", once every term that these devices signed has ended. What one of them signed last ends for good, so
   * that nobody is asked to sign it again. The everyday sheet of a bot is not theirs alone: what the owner had allowed on
   * it waits for their signature. Sheets that they asked for, or a run of theirs, wait no more.
   */
  notMe(t: Tx, { devices, runs, by }: Pick<Disowned, 'devices' | 'runs' | 'by'>): TakenBack {
    const [all, ofRuns] = [JSON.stringify(devices), JSON.stringify(runs)];
    const ended: Mandate[] = [];
    const rests: Mandate[] = [];
    for (const id of openIds(t, 'device_id IN (SELECT value FROM json_each(?))', [all])) {
      const m = readMandate(t, id);
      if (m.everyday && termRows(t, id).length + termRows(t, id, 'suspended').length > 0) rests.push(m);
      else {
        // The ledger has the devices, and with them all of this.
        this.#end(t, id, { deviceId: by, reason: 'not_me', state: 'ended', isKnown: true });
        ended.push(m);
      }
    }
    const asked = draftsWhere(
      t,
      `state = 'open' AND (device_id IN (SELECT value FROM json_each(?)) OR run_id IN (SELECT value FROM json_each(?)))`,
      [all, ofRuns],
    );
    this.#lapse(t, asked);
    for (const { actionId } of asked) if (actionId !== undefined) this.#p.redrawAction(t, actionId);
    const since = t
      .prepare(
        `SELECT * FROM mandates m WHERE state = 'in_force' AND device_id NOT IN (SELECT value FROM json_each(?1))
           AND EXISTS (SELECT 1 FROM mandate_drafts d WHERE d.mandate_id = m.id AND d.state = 'accepted'
             AND d.decided_by IN (SELECT value FROM json_each(?1))) ORDER BY id`,
      )
      .all([all])
      .map(mandateOf);
    return {
      ...{ ended: ended.map(nameOf), rests: rests.map(nameOf), since: since.map(nameOf) },
      // One on the card of an act goes with the act, which the engine counts.
      asked: asked.filter((d) => d.actionId === undefined).length,
    };
  }

  /**
   * What time alone changes: mandates that are over, sheets that nobody signed, and what is due for a new signature. While
   * the clock shows a time that has been already nothing of it is known, so all of it waits (rule 26).
   */
  upkeep(t: Tx): void {
    const now = this.#p.clock.now();
    lookWhose(t);
    lookAtTerms(this.#p, t);
    noteWrongClock(t, now);
    dropTold(t);
    if (isSetBack(t, now)) return;
    const at = countingTime(t, now);
    for (const id of openIds(t, "state = 'in_force' AND not_after <= ?", [at])) this.#rest(t, id);
    // One whose last term the owner took away has nothing that could be signed again.
    for (const id of openIds(t, "state_reason = 'no_terms' AND not_after <= ?", [at]))
      this.#end(t, id, { deviceId: null, reason: 'time', state: 'ended', isKnown: true });
    this.#lapse(
      t,
      draftsWhere(t, "state = 'open' AND card_id IS NULL AND action_id IS NULL AND created_at <= ?", [
        now - KEEP_MS,
      ]),
    );
    refresh(this.#p, t);
  }
  /** At its end the work stops, and goes on once the owner signs it again. They hear of it that day, by name. */
  #rest(t: Tx, id: string): void {
    const m = readMandate(t, id);
    const { purpose, everyday } = m;
    const { work } = this.#end(t, id, { deviceId: null, reason: 'time', state: 'suspended', isKnown: true });
    const threadId = openTalkFor(this.#p, t, m) ?? (m.privateTo === undefined ? noticeThread(t) : null);
    if (threadId === null) return;
    const what = everyday
      ? 'What you allowed from now on has reached its end, so the bot asks again'
      : `“${insideQuotes(purpose)}” has reached its end, so ${standing(work)}`;
    putNotice(t, { code: OVER, text: `${what}. Sign it again and it goes on.`, threadId });
  }
  refresh(t: Tx): void {
    refresh(this.#p, t);
  }
  /** After the update that keeps for whom a mandate is. The rest is done when the bots are there. */
  firstLook(t: Tx): void {
    lookWhose(t);
  }
  /** Whether that waits for the bots still. */
  isLooking(r: Reader): boolean {
    return isFirstLookDue(r);
  }
  withdraw(t: Tx, pendingId: string): void {
    this.#lapse(t, draftsWhere(t, "state = 'open' AND id = ?", [pendingId]));
  }
  #lapse(t: Tx, drafts: readonly Draft[]): void {
    for (const d of drafts) closeDraft(t, d.id, 'lapsed', { by: null, at: this.#p.clock.now() });
    for (const id of new Set(drafts.flatMap((d) => d.cardId ?? []))) settleCard(t, id, null);
  }

  /**
   * "Not now" on a card: none of its sheets, and none of them is offered again for the same reason. What stands still
   * already, because its time is over or the device that signed it was removed, ends with it.
   */
  putAway(t: Tx, cardId: string, deviceId: string): void {
    for (const d of draftsWhere(t, "state = 'open' AND card_id = ?", [cardId])) {
      closeDraft(t, d.id, 'rejected', { by: deviceId, at: this.#p.clock.now() });
      const m = findMandate(t, d.mandateId);
      const isGone = d.why === 'signer';
      if (m?.state === 'suspended' && (isGone || (d.why === 'renewal' && m.why === 'time')))
        this.#end(t, m.id, { deviceId, reason: isGone ? SIGNER_GONE : 'time', state: 'ended' });
      else if (isGone)
        for (const id of d.want.again ?? [])
          if (goneSigner(t, null, [id]) !== null) this.#p.grants().end(t, id, 'revoked', SIGNER_GONE);
    }
  }

  /** Rule 28: at the limit of its own balance the work ends, and one card offers twice as much. */
  offerMore(t: Tx, mandateId: string, limit: LimitName): void {
    const m = readMandate(t, mandateId);
    if (m.state !== 'in_force' || m.everyday) return;
    const { modelDayMicro, modelMonthMicro } = m.balance;
    const isDay = limit === 'mandate_day';
    const day = isDay ? Math.max(1_000_000, modelDayMicro * 2) : modelDayMicro;
    const month = isDay ? Math.max(day, modelMonthMicro) : Math.max(1_000_000, modelMonthMicro * 2);
    const [open] = draftsWhere(t, "state = 'open' AND why = 'more' AND run_id IS NULL AND mandate_id = ?", [
      m.id,
    ]);
    if (open !== undefined) return;
    const threadId = openTalkFor(this.#p, t, m);
    if (threadId === null) return;
    const [id, cardId] = [this.#p.newId('prp'), this.#p.newId('crd')];
    const { offer } = draw(this.#p, t, {
      ...{ id, why: 'more', labels: NO_LABELS, bot: m.bot, space: m.space, untrusted: false, cardId },
      want: {
        ...{ bot: m.bot, space: m.space, mandateId },
        balance: { modelDayMicro: day, modelMonthMicro: month },
      },
    });
    t.putCard({
      ...{ id: cardId, kind: 'mandate', threadId, createdBy: 'engine', labels: NO_LABELS },
      body: { offers: [offer] },
    });
  }

  view(
    r: Reader,
    only?: { bot: string; space: string },
    shows: (whose: For) => boolean = () => true,
  ): MandateView[] {
    const now = this.#p.clock.now();
    return r
      .prepare(
        `SELECT * FROM mandates WHERE json_type(reach, '$.purged') IS NULL AND (?1 IS NULL OR (bot = ?1 AND space = ?2))
         ORDER BY state = 'in_force' DESC, created_at, id`,
      )
      .all([only?.bot ?? null, only?.space ?? null])
      .map(mandateOf)
      .filter((m) => shows(m.privateTo ?? null))
      .map((m) => viewOf(r, m, now));
  }
  /** Sheets that wait by themselves. One on the card of an act is that card's. */
  waiting(r: Reader): Draft[] {
    return draftsWhere(r, "state = 'open' AND action_id IS NULL");
  }

  /** Whether this device may be told of the sheet that waits, or of the mandate. One that is not there hides nothing. */
  isShown(
    r: Reader,
    of: { pendingId?: string | undefined; mandateId?: string | undefined },
    deviceId: string,
  ): boolean {
    const [draft] = of.pendingId === undefined ? [] : draftsWhere(r, 'id = ?', [of.pendingId]);
    const m = of.mandateId === undefined ? null : findMandate(r, of.mandateId);
    return (
      isShownTo(m?.privateTo, deviceId) && (draft === undefined || isShownTo(forDraft(r, draft), deviceId))
    );
  }

  purge(t: Tx, who: Forgotten, tombstoneId: string): void {
    purge(this.#purging(t), t, who, tombstoneId);
  }
  purgeRow(t: Tx, what: 'mandate' | 'term' | 'draft', id: string, tombstoneId: string): void {
    if (what === 'mandate') purgeRow(this.#purging(t), t, id, tombstoneId);
    else if (what === 'term') purgeTerm(this.#purging(t), t, id);
    else purgeDraft(t, id);
  }
  #purging(t: Tx): Purging {
    const o = { deviceId: null, reason: 'purged', state: 'ended', isKnown: true } as const;
    return { ...this.#p, end: (id) => void this.#end(t, id, o) };
  }
  replay(t: Tx, thing: StoppedThing, line: string): void {
    const reason = mustEnd(t, thing, line);
    if (reason !== null) this.#end(t, line.split(':')[0] ?? '', { deviceId: null, reason, isKnown: true });
  }
  reconciled(t: Tx): void {
    trustMonth(t);
  }
}

const OVER = 'mandate_over';
const SIGNER_GONE = 'signer_revoked';
/** Names of work in the notice. */
const NAMED = 5;
function standing(work: readonly string[]): string {
  if (work.length === 0) return 'its work has stopped';
  const names = work.slice(0, NAMED).map((x) => `“${insideQuotes(x)}”`);
  return `this work has stopped: ${names.join(', ')}${work.length > NAMED ? ` and ${work.length - NAMED} more` : ''}`;
}
const openIds = (t: Tx, where: string, p: (string | number)[]): string[] =>
  t
    .prepare(`SELECT id FROM mandates WHERE state IN ('in_force', 'suspended') AND ${where} ORDER BY id`)
    .all(p)
    .map((row) => String(row['id']));

function viewOf(r: Reader, m: Mandate, now: number): MandateView {
  const { id, why, ...rest } = omit(m, 'signed', 'privateTo');
  const at = attendedTime(r, now);
  // One whose signature does not count any more is shown for what it allows, which is nothing.
  const broken = m.state === 'in_force' ? whyNot(r, m, at) : null;
  const reason = why ?? broken;
  return {
    ...rest,
    mandateId: id,
    ...(reason === null ? {} : { why: reason }),
    terms: [...termRows(r, id), ...termRows(r, id, 'suspended')].flatMap(
      (row) => termView(r, row, at, m.everyday) ?? [],
    ),
    left: mandateLeft(r, id, now),
  };
}
/** `isKnown`: it is for what the owner asks in a talk, where what is known counts. */
function termView(r: Reader, row: Row, at: number, isKnown: boolean): MandateTermView | null {
  try {
    const g = readGrant(row);
    const account = accountOf(g.body.subject);
    const most = perDayOf(r, g, account === null ? null : (findAccount(r, account)?.kind ?? null));
    const used = finite(usedToday(r, g.line, at, isKnown), most?.perDay ?? 0);
    return {
      ...{ grant: g.body, state: String(row['state']) as GrantState, uses: g.uses, usedToday: used },
      ...(most === null ? {} : { leftToday: Math.max(0, most.perDay - used) }),
    };
  } catch (e) {
    if (e instanceof XinuError) return null; // a row that says something else than was signed allows nothing
    throw e;
  }
}
