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
import { countingTime, doubtPeriods, trustPeriods } from '../../engine/periods.ts';
import { type Reader, findRun } from '../../engine/rows.ts';
import type { Action, ActionStates, LimitName } from '../../engine/types.ts';
import { noticeThread } from '../../engine/health.ts';
import { XinuError } from '../../errors.ts';
import type { Row, Store, Tx } from '../../store/index.ts';
import { findAccount, omit } from '../case.ts';
import { type OfMandates, accountOf, readGrant } from '../grants.ts';
import { type Work, bind, choose, settleChoices } from './binding.ts';
import { commit } from './commit.ts';
import { perDayOf, usedToday } from './counts.ts';
import { type Draft, closeDraft, draftsWhere, settleCard } from './drafts.ts';
import { finite } from './draw.ts';
import { type FromNowOn, fromNowOn } from './from-now-on.ts';
import type { MandateParts } from './parts.ts';
import { type Proposer, propose } from './propose.ts';
import { type Forgotten, purge, purgeDraft, purgeRow, purgeTerm } from './purge.ts';
import { refresh } from './renewal.ts';
import { raise } from './revisions.ts';
import { type Mandate, findMandate, inForce, mandateOf, readMandate, termRows, whyNot } from './rows.ts';
import { shrink } from './shrink.ts';
import { type StagedFrom, draw, stage } from './stage.ts';
import { type OnStop, stop } from './stop.ts';

export type { Work } from './binding.ts';
export type { Proposer } from './propose.ts';
export type { Forgotten } from './purge.ts';
export type { OnStop } from './stop.ts';

/** How long a sheet that a device began waits for its signature. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/** What the rest of the daemon asks of the mandates (L42, port `mandates`). */
export interface Mandates {
  stage(t: Tx, draft: MandateDraft, from: { labels: Labels }): MandateOffer;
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
  /** In `wire`, through `Host.extend`: runs in the transaction that stops one. */
  onStop(fn: OnStop): void;
  view(r: Reader, only?: { bot: string; space: string }): MandateView[];
  waiting(r: Reader): Draft[];
  purge(t: Tx, who: Forgotten, tombstoneId: string): void;
  /** The same for one row that a purge found by its words. */
  purgeRow(t: Tx, what: 'mandate' | 'term' | 'draft', id: string, tombstoneId: string): void;
  /**
   * After a restore, for each entry that the ledger of the devices has of a mandate (L34, rule 32). `revision`: one that was
   * reduced to it. What it was reduced to is not in the ledger, so one that comes back from before that is ended.
   */
  replay(t: Tx, mandateId: string, revision?: number): void;
  /** After a restore, once the ledger of the devices has told what was spent and counted since the backup (L34). */
  reconciled(t: Tx): void;
}

export class StoredMandates implements Mandates, OfMandates {
  readonly #p: MandateParts;
  readonly #store: () => Store;
  readonly #states: () => ActionStates;
  readonly #onStop: OnStop[] = [];

  constructor(o: MandateParts & { store: () => Store; states: () => ActionStates }) {
    this.#p = o;
    this.#store = o.store;
    this.#states = o.states;
  }

  stage(t: Tx, draft: MandateDraft, from: StagedFrom): MandateOffer {
    return stage(this.#p, t, draft, from);
  }
  propose(t: Tx, draft: MandateDraft, from: Proposer): { pendingId: string; cardId: string } {
    return propose(this.#p, t, draft, from);
  }
  commit(t: Tx, s: MandateSelection, deviceId: string, more: { keyId?: string } = {}): MandateChangeAnswer {
    return commit(this.#p, t, s, deviceId, more);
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
    const look = (x: Reader): boolean => inForce(x, mandateId, countingTime(x, this.#p.clock.now()));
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
    return this.#end(t, mandateId, { deviceId: deviceId ?? null });
  }
  #end(
    t: Tx,
    id: string,
    o: { deviceId: string | null; reason?: string; state?: 'stopped' | 'ended' },
  ): MandateChangeAnswer {
    return stop(this.#p, t, id, { ...o, states: this.#states(), onStop: this.#onStop });
  }
  onStop(fn: OnStop): void {
    this.#onStop.push(fn);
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
    this.#suspend(t, 'key_id = ?', [keyId], 'signer_revoked');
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

  /** What time alone changes: mandates that are over, sheets that nobody signed, and what is due for a new signature. */
  upkeep(t: Tx): void {
    const now = this.#p.clock.now();
    for (const id of openIds(t, 'not_after <= ?', [countingTime(t, now)]))
      this.#end(t, id, { deviceId: null, reason: 'time', state: 'ended' });
    this.#lapse(
      t,
      draftsWhere(t, "state = 'open' AND card_id IS NULL AND action_id IS NULL AND created_at <= ?", [
        now - KEEP_MS,
      ]),
    );
    refresh(this.#p, t);
  }
  refresh(t: Tx): void {
    refresh(this.#p, t);
  }
  #lapse(t: Tx, drafts: readonly Draft[]): void {
    for (const d of drafts) closeDraft(t, d.id, 'lapsed', null);
    for (const id of new Set(drafts.flatMap((d) => d.cardId ?? []))) settleCard(t, id, null);
  }

  /** "Not now" on a card: none of its sheets, and none of them is offered again for the same reason. */
  putAway(t: Tx, cardId: string, deviceId: string): void {
    for (const d of draftsWhere(t, "state = 'open' AND card_id = ?", [cardId]))
      closeDraft(t, d.id, 'rejected', deviceId);
  }

  /** Rule 28: at the limit of its own balance the work ends, and one card offers twice as much. */
  offerMore(t: Tx, mandateId: string, limit: LimitName): void {
    const m = readMandate(t, mandateId);
    if (m.state !== 'in_force') return;
    const { modelDayMicro, modelMonthMicro } = m.balance;
    const isDay = limit === 'mandate_day';
    const day = isDay ? Math.max(1_000_000, modelDayMicro * 2) : modelDayMicro;
    const month = isDay ? Math.max(day, modelMonthMicro) : Math.max(1_000_000, modelMonthMicro * 2);
    const [open] = draftsWhere(t, "state = 'open' AND why = 'more' AND run_id IS NULL AND mandate_id = ?", [
      m.id,
    ]);
    const threadId = noticeThread(t, [m.space]);
    if (open !== undefined || threadId === null) return;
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

  view(r: Reader, only?: { bot: string; space: string }): MandateView[] {
    const now = this.#p.clock.now();
    return r
      .prepare(
        `SELECT * FROM mandates WHERE json_type(reach, '$.purged') IS NULL AND (?1 IS NULL OR (bot = ?1 AND space = ?2))
         ORDER BY state = 'in_force' DESC, created_at, id`,
      )
      .all([only?.bot ?? null, only?.space ?? null])
      .map((row) => viewOf(r, mandateOf(row), now));
  }
  /** Sheets that wait by themselves. One on the card of an act is that card's. */
  waiting(r: Reader): Draft[] {
    return draftsWhere(r, "state = 'open' AND action_id IS NULL");
  }

  /** The run whose wish this sheet is. */
  runOf(r: Reader, pendingId: string): string | undefined {
    return draftsWhere(r, 'id = ?', [pendingId])[0]?.runId;
  }

  purge(t: Tx, who: Forgotten, tombstoneId: string): void {
    purge(this.#p, t, who, tombstoneId);
  }
  purgeRow(t: Tx, what: 'mandate' | 'term' | 'draft', id: string, tombstoneId: string): void {
    if (what === 'mandate') purgeRow(this.#p, t, id, tombstoneId);
    else if (what === 'term') purgeTerm(this.#p, t, id);
    else purgeDraft(t, id);
  }
  replay(t: Tx, mandateId: string, revision?: number): void {
    const m = findMandate(t, mandateId);
    if (m === null) return;
    if (revision !== undefined && (backedRevision(t, mandateId) ?? m.revision) >= revision) return;
    this.#end(t, mandateId, { deviceId: null, reason: revision === undefined ? 'owner' : 'reduced_since' });
  }
  reconciled(t: Tx): void {
    trustPeriods(t);
    t.prepare('DELETE FROM meta WHERE key = ?').run([BACKED]);
  }
}

/** The revisions that a restore brought back. To suspend them all is a change of its own, which no ledger knows. */
const BACKED = 'mandates_backed';
function keepBacked(t: Tx, now: number): void {
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT ?, ifnull(json_group_object(id, revision), '{}'), ? FROM mandates WHERE state IN ('in_force', 'suspended')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([BACKED, now]);
}
function backedRevision(r: Reader, id: string): number | null {
  const row = r
    .prepare(`SELECT e.value AS revision FROM meta m, json_each(m.value) e WHERE m.key = ? AND e.key = ?`)
    .get([BACKED, id]);
  return row === undefined ? null : Number(row['revision']);
}

const openIds = (t: Tx, where: string, p: (string | number)[]): string[] =>
  t
    .prepare(`SELECT id FROM mandates WHERE state IN ('in_force', 'suspended') AND ${where} ORDER BY id`)
    .all(p)
    .map((row) => String(row['id']));

function viewOf(r: Reader, m: Mandate, now: number): MandateView {
  const { id, why, ...rest } = omit(m, 'signed');
  const at = countingTime(r, now);
  // One whose signature does not count any more is shown for what it allows, which is nothing.
  const broken = m.state === 'in_force' ? whyNot(r, m, at) : null;
  const reason = why ?? broken;
  return {
    ...rest,
    mandateId: id,
    ...(reason === null ? {} : { why: reason }),
    terms: [...termRows(r, id), ...termRows(r, id, 'suspended')].flatMap(
      (row) => termView(r, row, now) ?? [],
    ),
    left: mandateLeft(r, id, now),
  };
}
function termView(r: Reader, row: Row, now: number): MandateTermView | null {
  try {
    const g = readGrant(row);
    const account = accountOf(g.body.subject);
    const most = perDayOf(r, g, account === null ? null : (findAccount(r, account)?.kind ?? null));
    const used = finite(usedToday(r, g.line, now), most?.perDay ?? 0);
    return {
      ...{ grant: g.body, state: String(row['state']) as GrantState, uses: g.uses, usedToday: used },
      ...(most === null ? {} : { leftToday: Math.max(0, most.perDay - used) }),
    };
  } catch (e) {
    if (e instanceof XinuError) return null; // a row that says something else than was signed allows nothing
    throw e;
  }
}
