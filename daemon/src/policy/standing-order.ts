import { sha256Hex } from '@xinu/proto/signing';
import type { MessageBlock } from '@xinu/proto';
import { type Reader, readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { IN_FORCE } from '../unlock/ordered-work.ts';
import { LOCK } from '../unlock/open.ts';
import { type Case, handleOf, sameJson } from './case.ts';
import { sessionKeyOf } from './session-key.ts';
import { type Asking, deletes, goesOut, peopleOf, siteOf } from './owner-order.ts';
import { isWithin } from './ordered-sum.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import { specificsOf } from '../voices/specifics.ts';
import { readable, sameAs } from './standing-marks.ts';
import type { OwnOrder, ProposedAction, StandingAct, StandingOnly } from './types.ts';
import { holds } from './whom.ts';

export { IN_FORCE };

// R-703, R-707: "Every Friday mail Mira the report", said in the open app, is the order for each Friday. The routine gets a
// right to exactly that: this act, by this account, to these people, under the very plan that was made then. It ends
// with the routine, with another plan, when the owner takes it back, and with a device that was never theirs. A phone that is
// replaced or lost ends none: what they ordered on it goes on. Whatever else the routine does is judged as always.
//
// A site, a sum, a package and what is told to somebody are a part of the right: where the act has one that the right does not
// name, or another one, the routine asks.

export interface Routine {
  bot: string;
  /** The slug of the automation. */
  automation: string;
}

/**
 * "Decline whatever clashes with my gym" names nobody, so its right has no people and covers the bare answer to whoever
 * invites. An answer with words in it tells them something, and asks.
 */
export const INVITED = { tool: 'calendar', operation: 'respond' } as const;
const isAnswer = ({ tool, operation }: Pick<StandingAct, 'tool' | 'operation'>): boolean =>
  tool === INVITED.tool && operation === INVITED.operation;

/** Whether a routine can have such a right in this build. */
export const givesStanding = (): boolean => LOCK.open;

/** The owner has signed a change of its bot, and with it this very plan under another digest. */
export function moveStanding(t: Tx, { bot, automation }: Routine, from: string, to: string): void {
  t.prepare(
    'UPDATE standing_orders SET digest = ? WHERE bot = ? AND automation = ? AND digest = ? AND revoked_at IS NULL',
  ).run([to, bot, automation, from]);
}

/** The routines that were ordered on this device and do something by such a right. */
export const orderedOn = (r: Reader, deviceId: string): Routine[] =>
  r
    .prepare(`SELECT DISTINCT s.bot, s.automation FROM ${IN_FORCE} AND d.id = ?`)
    .all([deviceId])
    .map((x) => ({ bot: String(x['bot']), automation: String(x['automation']) }));

const peopleIn = (people: readonly string[]): string[] => [...new Set(people.map(handleOf))].sort();
/** The same ones and nobody else. A part of a right can be a mark (`standing-marks.ts`). */
const isAll = (r: Reader, stored: readonly string[], now: readonly string[]): boolean => {
  const isSame = sameAs(r);
  return (
    stored.length === now.length &&
    now.every((x) => stored.some((s) => isSame(s, x))) &&
    stored.every((s) => now.some((x) => isSame(s, x)))
  );
};

/**
 * Called in the transaction that puts the version in force, after `approved_digest` was written. `made`: the action by which
 * the owner had the routine made or changed; its facts named these acts, so their people stood in the owner's words. The
 * rights of an earlier version end. False: no order in an open app made it, so its acts ask as before.
 */
export function giveStanding(
  t: Tx,
  routine: Routine,
  made: Action,
  now: number,
  kept: readonly StandingAct[] = [],
): boolean {
  endStanding(t, routine, now);
  const key = sessionKeyOf(t, made);
  const acts = made.facts.standing ?? [];
  if (key === null) return false;
  const { message = '', places = [] } = made.facts.own ?? {};
  const words = wordsOf(t, message);
  const named = acts.filter(({ only = {} }) => isInWords(only, words, places));
  return writeOrders(t, routine, [...kept, ...named], key, message, now);
}

/**
 * The sheet the owner signed lists the acts of the whole version, including any kept from the earlier version. `message`:
 * the one that ordered it. A sheet has none, and then it is left out. One that is given and names nothing is refused
 * before any right ends.
 */
export function giveSignedStanding(
  t: Tx,
  routine: Routine,
  { acts, key, message }: { acts: readonly StandingAct[]; key: string | undefined; message?: string },
  now: number,
): void {
  if (message?.trim() === '')
    throw new XinuError('invalid_argument', 'an order names the message it came by');
  endStanding(t, routine, now);
  if (key !== undefined) writeOrders(t, routine, acts, key, message ?? '', now);
}

// The subject was for the reader. The words about it are different each time.
const limits = (only: StandingOnly = {}): StandingOnly => ({
  ...only,
  ...(only.tells === undefined ? {} : { tells: { ...only.tells, what: '' } }),
});
function writeOrders(
  t: Tx,
  routine: Routine,
  named: readonly StandingAct[],
  key: string,
  message: string,
  now: number,
): boolean {
  for (const { tool, operation, account, people, only = {} } of named)
    t.prepare(
      `INSERT INTO standing_orders (bot, automation, own_id, digest, tool, operation, account, people, only_this, key_id,
         message_id, created_at)
       SELECT bot, slug, own_id, approved_digest, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 FROM automations
       WHERE bot = ?1 AND slug = ?2 AND approved_digest IS NOT NULL`,
    ).run([
      ...[routine.bot, routine.automation, tool, operation, account, JSON.stringify(peopleIn(people))],
      JSON.stringify(limits(only)),
      ...[key, message, now],
    ]);
  return named.length > 0;
}

const wordsOf = (r: Reader, message: string): string => {
  const row = r.prepare('SELECT blocks FROM messages WHERE id = ?').get([message]);
  return row === undefined ? '' : ownWords(JSON.parse(String(row['blocks'])) as MessageBlock[]);
};
/** The reader has read whom it is for and what is told. The sum, the package and the site have to stand in their words. */
function isInWords(
  { site, pays, installs = [], text }: StandingOnly,
  words: string,
  places: readonly string[],
): boolean {
  if (text?.exact !== undefined && !words.includes(text.exact)) return false;
  if (site !== undefined && !holds(words, site) && !places.includes(site)) return false;
  if (!installs.every((x) => holds(words, x.name) && (x.version === '' || holds(words, x.version))))
    return false;
  if (pays === undefined) return true;
  const sums = specificsOf(words).filter((s) => s.kind === 'amount');
  return pays.names.some((name) => holds(words, name)) && sums.some((s) => isWithin(pays, s.text, false));
}

/** Whether the act is this and no more. */
function isOnly(c: Case, only: StandingOnly): boolean {
  const { pays, installs = [], tells, kept, typed }: Partial<ProposedAction> = c.a;
  if (only.text !== undefined) {
    const { exact, chat } = only.text;
    if (
      c.send?.channel !== 'text' ||
      (chat !== undefined && c.send.chat !== chat) ||
      (exact !== undefined && sha256Hex(c.a.payload) !== sha256Hex(exact))
    )
      return false;
  }
  const needsSite = kept !== undefined || typed !== undefined || goesOut(c);
  const isSame = sameAs(c.t);
  const isIt = (stored: string | undefined, now: string | undefined): boolean =>
    stored === undefined || now === undefined ? stored === now : isSame(stored, now);
  const path = c.a.target['path'];
  if (c.a.starts === 'itself' && (typeof path !== 'string' || !isIt(only.startsFile, path))) return false;
  if (needsSite && !isIt(only.site, siteOf(c))) return false;
  if (tells !== undefined && (only.tells === undefined || !isIt(only.tells.bot, tells.bot))) return false;
  const { installs: ordered = [] } = only;
  const isOrdered = (x: (typeof installs)[number]): boolean =>
    ordered.some(
      (o) =>
        isSame(o.name, x.name) &&
        isSame(o.manager, x.manager) &&
        (o.version === '' || isSame(o.version, x.version)),
    );
  if (!installs.every(isOrdered)) return false;
  if (pays === undefined) return true;
  return (
    only.pays !== undefined &&
    isSame(only.pays.currency, pays.currency) &&
    isAll(c.t, only.pays.names, pays.names) &&
    pays.minor > 0 &&
    pays.minor <= only.pays.minor
  );
}
const onlyIn = (text: unknown): StandingOnly => JSON.parse(String(text)) as StandingOnly;

/** The owner takes it back, or the routine is another one now. */
export function endStanding(t: Tx, { bot, automation }: Routine, now: number): void {
  t.prepare(
    'UPDATE standing_orders SET revoked_at = ? WHERE bot = ? AND automation = ? AND revoked_at IS NULL',
  ).run([now, bot, automation]);
}

/** What this routine may do without a question, for the page that shows it. */
export const standingOf = (r: Reader, { bot, automation }: Routine): StandingAct[] =>
  r
    .prepare(`SELECT s.* FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? ORDER BY s.rowid`)
    .all([bot, automation])
    .map((row) => ({
      ...{ tool: String(row['tool']), operation: String(row['operation']) },
      account: row['account'] === null ? null : String(row['account']),
      people: readable(JSON.parse(String(row['people'])) as string[]),
      ...(row['only_this'] === '{}' ? {} : { only: readable(onlyIn(row['only_this'])) }),
    }));

/** A narrower right does not grant a wider one. */
export function hasStanding(r: Reader, routine: Routine, act: StandingAct): boolean {
  if (!LOCK.open) return false;
  const people = peopleIn(act.people);
  return r
    .prepare(
      `SELECT s.people, s.only_this FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? AND s.tool = ?
 AND s.operation = ? AND s.account IS ?`,
    )
    .all([routine.bot, routine.automation, act.tool, act.operation, act.account])
    .some(
      (row) =>
        isAll(r, JSON.parse(String(row['people'])) as string[], people) &&
        sameJson(onlyIn(row['only_this']), limits(act.only)),
    );
}

export function isStanding(r: Reader, runId: string, act: StandingAct, chat?: string): boolean {
  if (!LOCK.open) return false;
  const { bot, automation } = readRun(r, readRun(r, runId).rootId);
  if (automation === undefined) return false;
  if (hasStanding(r, { bot, automation }, act)) return true;
  // The voice check asks about the audience alone. The policy still checks the words and the signature.
  return (
    chat !== undefined &&
    standingOf(r, { bot, automation }).some(
      (x) =>
        x.only?.text !== undefined &&
        (x.only.text.chat === undefined || x.only.text.chat === chat) &&
        hasStanding(r, { bot, automation }, { ...act, only: x.only }),
    )
  );
}

/** The order behind this very act of a routine, given when the routine was made. Null: there is none. */
export function standingOrderOf(c: Case, asking: readonly Asking[]): OwnOrder | null {
  const { t, run, a } = c;
  if (!LOCK.open || run.attended || run.mandate !== undefined || c.isLeftBehind || deletes(asking))
    return null;
  const root = readRun(t, run.rootId);
  if (root.automation === undefined) return null;
  const answers = isAnswer(a);
  if (answers && a.target['comment'] !== undefined) return null;
  const people = answers ? [] : peopleIn(peopleOf(c));
  const order = t
    .prepare(
      `SELECT s.message_id, s.people, s.only_this FROM ${IN_FORCE} AND s.bot = ? AND s.automation = ? AND s.tool = ? AND s.operation = ?
         AND s.account IS ?`,
    )
    .all([root.bot, root.automation, a.tool, a.operation, a.account])
    .filter((row) => isAll(c.t, JSON.parse(String(row['people'])) as string[], people))
    .map((row) => ({ message: String(row['message_id']), only: onlyIn(row['only_this']) }))
    .find(({ only }) => isOnly(c, only));
  if (order === undefined) return null;
  const { message, only } = order;
  // As the act names it: in the right it can be a mark.
  const site = only.site === undefined ? undefined : siteOf(c);
  const places = site === undefined ? [] : [site];
  const isOnce =
    c.sends || people.length > 0 || a.pays !== undefined || a.installs !== undefined || goesOut(c);
  if (!answers && isOnce && isDoneHere(c, message, JSON.stringify(people), places)) return null;
  return { message, receivers: [], ...(places.length === 0 ? {} : { places }) };
}

/**
 * By this right once in each run, so that a page which the routine reads cannot make it write ten times. One that they can
 * still take back counts.
 */
const isDoneHere = (c: Case, message: string, people: string, places: readonly string[]): boolean =>
  c.t
    .prepare(
      `SELECT facts FROM actions WHERE run_id IN (SELECT id FROM runs WHERE root_id = ?) AND id <> ? AND tool = ?
         AND operation = ? AND state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed')
         AND facts ->> '$.own.message' = ? AND json(facts -> '$.own.sentTo') = json(?)
         AND account IS ? AND json(ifnull(facts -> '$.own.places', '[]')) = json(?)`,
    )
    .all([
      ...[c.run.rootId, c.a.actionId ?? '', c.a.tool, c.a.operation],
      ...[message, people, c.a.account, JSON.stringify(places)],
    ])
    .some((row) => {
      const { installs } = c.a;
      if (!installs?.length) return true;
      const past = JSON.parse(String(row['facts'])) as Partial<ProposedAction>;
      return (
        past.installs?.some((x) =>
          installs.some((item) => item.manager === x.manager && item.name === x.name),
        ) === true
      );
    });
