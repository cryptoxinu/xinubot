import type { NoticeAction, NoticeCard, VaultChip } from '@xinu/proto';
import { primaryOf } from '../policy/settings.ts';
import type { EventRow, Tx } from '../store/index.ts';
import { findSpec } from './registry.ts';
import { actionsWhere, isBlanked } from './rows.ts';
import { type Action, type Labels, type Unsure, strayedIn } from './types.ts';
import { insideQuotes } from '../policy/outside-name.ts';

const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/** Whether a component is this one or a part of it: `job.backup` of `job`, `models/order` of `models`. */
export const isPartOf = (component: string, of: string): boolean =>
  component === of || (component.startsWith(of) && /[./:#]/.test(component[of.length] ?? ''));

/** What a part reports of itself: `health.changed`, once for each change. */
export class HealthReports {
  readonly #last = new Map<string, { state: string; detail?: string }>();

  report(t: Tx, component: string, state: 'ok' | 'degraded' | 'critical', detail?: string): void {
    if ((this.#last.get(component)?.state ?? 'ok') === state) return;
    t.append({
      type: 'health.changed',
      payload: { component, state, ...(detail === undefined ? {} : { detail }) },
    });
  }

  /** Called with what was committed, so that a report that was rolled back is made again. */
  saw(events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type !== 'health.changed') continue;
      const { component, state, detail } = e.payload as { component: string; state: string; detail?: string };
      // Two parts speak of the record of actions. One that was changed stays so, however well the next entry is written.
      if (this.is(component, 'broken')) continue;
      this.#last.set(component, { state, ...(detail === undefined ? {} : { detail }) });
    }
  }

  isOk(component: string): boolean {
    return this.is(component, 'ok');
  }
  is(component: string, state: string): boolean {
    return (this.#last.get(component)?.state ?? 'ok') === state;
  }
  /** What is not well now, whoever reported it, for `GET /health`. The event alone reaches no window. */
  faults(): { component: string; state: string; detail?: string }[] {
    return [...this.#last]
      .filter(([, { state }]) => state !== 'ok')
      .map(([component, said]) => ({ component, ...said }));
  }
}

/**
 * The thread for a card that no run caused, one that every device sees: the newest of the primary bot, else the newest.
 * `spaces`: for a card with text of these spaces, which stands in no thread of another. Null when there is none.
 */
export function noticeThread(t: Pick<Tx, 'prepare'>, spaces?: readonly string[]): string | null {
  const row = t
    .prepare(
      `SELECT id FROM threads WHERE archived_at IS NULL AND private_to IS NULL
         AND (?1 IS NULL OR space IN (SELECT value FROM json_each(?1)))
       ORDER BY bot = ?2 DESC, id DESC LIMIT 1`,
    )
    .get([spaces === undefined ? null : JSON.stringify(spaces), primaryOf(t)]);
  return row === undefined ? null : String(row['id']);
}

/** A card with one sentence of ours. Without any thread there is nobody to read it, and the health report stands. */
export function putNotice(
  t: Tx,
  n: {
    code: string;
    text: string;
    actions?: NoticeAction[];
    /** What `raise` would sign. */
    raise?: NoticeCard['raise'];
    /** What `read_codes` would sign. */
    codes?: NoticeCard['codes'];
    threadId?: string;
    runId?: string;
    actionId?: string;
    /** Of a text with something of one space in it. */
    labels?: Labels;
    /** The things in the vault that it is about. */
    chips?: VaultChip[];
    /** What `open` leads to in the app. */
    opens?: NoticeCard['opens'];
    /** With the action `other`: what the second button says. */
    other?: NoticeCard['other'];
  },
): string | null {
  const threadId = n.threadId ?? noticeThread(t);
  if (threadId === null) return null;
  return t.putCard({
    ...{ kind: 'notice', threadId, createdBy: 'engine', labels: n.labels ?? NO_LABELS },
    body: {
      ...{ code: n.code, text: n.text, actions: n.actions ?? ['ack'] },
      ...(n.raise === undefined ? {} : { raise: n.raise }),
      ...(n.codes === undefined ? {} : { codes: n.codes }),
      ...(n.chips === undefined ? {} : { chips: n.chips }),
      ...(n.opens === undefined ? {} : { opens: n.opens }),
      ...(n.other === undefined ? {} : { other: n.other }),
    },
    ...(n.runId === undefined ? {} : { runId: n.runId }),
    ...(n.actionId === undefined ? {} : { actionId: n.actionId }),
  });
}

/** `outcome_unchecked`: nobody may look it up now. `outcome_unknown`: it was looked up, in vain. */
const UNKNOWN = {
  outcome_unchecked:
    'This may have taken effect. Xinu Bot is paused; once you let it go on, it finds out. It will not do it again.',
  outcome_unknown: 'This may have taken effect. Xinu Bot could not find out, and it will not do it again.',
} as const;
type UnknownCode = keyof typeof UNKNOWN;
const isOfUnknown =
  "kind = 'notice' AND json_extract(body, '$.code') IN ('outcome_unchecked', 'outcome_unknown')";

/** One card for each action whose result nobody knows; it is written again when more is known. */
export function noteUnknown(t: Tx, a: Action, code: UnknownCode): void {
  const body = { code, text: UNKNOWN[code] };
  const there = t
    .prepare(
      `SELECT id, json_extract(body, '$.code') AS code FROM cards WHERE action_id = ? AND ${isOfUnknown}`,
    )
    .get([a.id]);
  if (there !== undefined) {
    if (code === 'outcome_unknown' && there['code'] !== code)
      t.updateCard(String(there['id']), { body: { ...body, actions: UNKNOWN_ACTIONS } });
    return;
  }
  const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([a.runId]);
  putNotice(t, {
    ...{ ...body, actionId: a.id, runId: a.runId, actions: UNKNOWN_ACTIONS },
    ...(run === undefined ? {} : { threadId: String(run['thread_id']) }),
  });
}
const UNKNOWN_ACTIONS: NoticeAction[] = ['open', 'ack'];
/** An earlier acknowledgement leaves the action undecided. Keep one open card with the recovery buttons. */
export function noteUnsure(t: Tx, a: Action, { text, no }: Pick<Unsure, 'text' | 'no'>): void {
  const there = t
    .prepare(`SELECT id FROM cards WHERE action_id = ? AND state = 'open' AND ${isOfUnknown}`)
    .get([a.id]);
  const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([a.runId]);
  const threadId = run === undefined ? null : String(run['thread_id']);
  const actions: NoticeAction[] = ['look_again', no];
  const body = { code: 'outcome_unknown', text: t.clean(text, threadId), actions };
  // The names in it are those of the owner's things.
  const { labels } = a;
  if (there !== undefined) t.updateCard(String(there['id']), { body, labels });
  else
    putNotice(t, {
      ...{ ...body, labels, actionId: a.id, runId: a.runId },
      ...(threadId === null ? {} : { threadId }),
    });
}

const LIMIT = {
  text: 'It compared the text alone and not how it looks, so look at that yourself.',
  cells: 'It compared the cells alone and not how they look, so look at that yourself.',
  own: 'Nobody can say whether something beside them was changed, so look at that yourself.',
} as const;
const FOUND = {
  whole: 'was done after all.',
  text: 'was done after all, as far as its text shows.',
  cells: 'was done after all, as far as its cells show.',
  own: 'was done after all, as far as its own places show.',
  part: 'was done only in part.',
  none: 'was not done.',
  gone: 'was done after all, and what it made has been deleted since.',
} as const;
/** As much of the places that a change hit as a card of one sentence can carry. */
const MOST_ON_CARD = 600;
/** Older calendar notices kept the action only in the Undo cursor. Newer ones outlive that cursor. */
export function calendarUndoId(t: Tx, a: Action): string | null {
  if (a.tool !== 'calendar' || a.account === undefined) return null;
  const card = t
    .prepare(
      `SELECT c.id FROM cards c LEFT JOIN cursors u ON u.account_id = ?1 AND u.stream = 'card:' || c.id
       WHERE c.run_id = ?2 AND c.kind = 'notice' AND c.body ->> '$.code' = 'calendar_changed'
         AND (c.action_id = ?3 OR (c.action_id IS NULL AND json_valid(u.position)
           AND u.position ->> '$.action' = ?3 AND u.position ->> '$.binding' = ?4)) LIMIT 1`,
    )
    .get([a.account, a.runId, a.id, a.binding]);
  return card === undefined ? null : String(card['id']);
}
/** Whether a card tells already what came of it: this one, or that of the tool itself, which names what was changed. */
const isTold = (t: Tx, a: Action): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE action_id = ? AND kind = 'notice' AND NOT (${isOfUnknown}) LIMIT 1`,
    )
    .get([a.id]) !== undefined ||
  (a.state === 'confirmed' && calendarUndoId(t, a) !== null);
/** What the look found and, separately, how much it could compare. */
function foundIn(a: Action): { how: keyof typeof FOUND; text: string } {
  const { part, gone, compared } = a.receipt?.ref ?? {};
  const of = compared === 'text' || compared === 'cells' || compared === 'own' ? compared : 'whole';
  const how = a.state !== 'confirmed' ? 'none' : part === true ? 'part' : gone === true ? 'gone' : of;
  const lines = [FOUND[how], 'Xinu Bot was not sure at first and has looked it up.'];
  if (how === 'none') lines.push('It does not do it again by itself.');
  else {
    if (how === 'part') {
      lines.push('It does not do the rest by itself.');
      if (of === 'own') lines.push('It compared its own places alone.');
    }
    if (of !== 'whole' && how !== 'gone') lines.push(LIMIT[of]);
  }
  return { how, text: lines.join(' ') };
}
/**
 * How a look-up ended for a run that is over, or waits for the owner: the last word of its bot was that nobody knows it
 * yet (rule 15). There is one such card for an action.
 */
export function noteFound(t: Tx, a: Action): void {
  if (isBlanked(a) || isTold(t, a)) return;
  const { online, name } = a.target;
  const { how, text } = foundIn(a);
  const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([a.runId]);
  // The name of a file is text of whoever gave it.
  const isNamed = online === true && typeof name === 'string' && name !== '';
  const about = isNamed ? `"${insideQuotes(name.slice(0, 120))}"` : findSpec(a.tool, a.operation)?.about;
  const what = about === undefined ? 'This' : `A change to ${about}`;
  const strayed = strayedIn(a).map((x) => `${x.slice(0, MOST_ON_CARD)}.`);
  putNotice(t, {
    code: how === 'none' || how === 'part' ? 'outcome_not_done' : 'outcome_done',
    ...{ actionId: a.id, runId: a.runId },
    ...{ text: [`${what} ${text}`, ...strayed].join(' '), actions: UNKNOWN_ACTIONS },
    ...(isNamed || strayed.length > 0 ? { labels: a.labels } : {}),
    ...(run === undefined ? {} : { threadId: String(run['thread_id']) }),
  });
}

/** While paused nothing is looked up, so the owner is told of each such action at once (SEC-128). */
export function noteUnchecked(t: Tx): void {
  for (const a of unknownActions(t)) noteUnknown(t, a, 'outcome_unchecked');
}

/** Settles the card that said of an action that nobody knows its result. */
export function dropUnknown(t: Tx, actionId: string): void {
  const open = t
    .prepare(`SELECT id FROM cards WHERE action_id = ? AND ${isOfUnknown} AND state = 'open'`)
    .all([actionId]);
  for (const c of open) t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: null });
}
/** Whether it is still being found out what came of it. Once that was tried in vain, a card says so. */
export function isLookedUp(r: Pick<Tx, 'prepare'>, a: Action): boolean {
  if (a.state !== 'unconfirmed' || isBlanked(a) || findSpec(a.tool, a.operation)?.lookup === undefined)
    return false;
  const inVain = r
    .prepare(
      `SELECT 1 AS n FROM cards
       WHERE action_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = 'outcome_unknown' LIMIT 1`,
    )
    .get([a.id]);
  return inVain === undefined;
}
/** Unknown results that are still to be looked up. The card of a purged one is its purger's. */
export const unknownActions = (t: Pick<Tx, 'prepare'>): Action[] =>
  actionsWhere(t, `${OPEN} AND id NOT IN (${TOLD})`);
/** Those of the time since then whose card says already that nobody knows what became of them. */
export const toldActions = (t: Pick<Tx, 'prepare'>, since: number): Action[] =>
  actionsWhere(t, `${OPEN} AND ifnull(dispatched_at, created_at) > ? AND id IN (${TOLD})`, [since]);
const OPEN = "state = 'unconfirmed' AND json_extract(target, '$.purged') IS NULL";
const TOLD = `SELECT action_id FROM cards
  WHERE action_id IS NOT NULL AND kind = 'notice' AND json_extract(body, '$.code') = 'outcome_unknown'`;
