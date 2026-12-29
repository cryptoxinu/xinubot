import type { CardKind, Needs } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { GO_ON, goOnEnd, isAskedToGoOn } from './after-break.ts';
import type { Engine } from './engine.ts';
import { begunBy } from './links.ts';
import { PLAN_BUSY, planBusyEnd } from './plan-busy.ts';
import { ACTIVE, isActive } from './rows.ts';
import { storedInputs } from './run-states.ts';
import type { ResumedBy, Run } from './types.ts';

export interface Wait {
  needs: Needs;
  ref: string;
  /** Null: no time ends it. */
  until: number | null;
}

/**
 * What ends this wait, from rows alone: so nothing is missed that came a moment before the wait began, while the
 * daemon was down or while no place was free. Null: it goes on.
 */
export function waitEnd(e: Engine, t: Pick<Tx, 'prepare'>, run: Run, w: Wait): ResumedBy | null {
  // While the owner has the computer nothing else counts: not a message, not a card, not a time.
  if (w.needs === 'owner_takeover')
    return storedInputs(t, run.id).some((i) => i.kind === 'handed_back' && i.past !== true) ? 'answer' : null;
  if (isAskedToGoOn(t, w)) return goOnEnd(t, run);
  const unread = t
    .prepare("SELECT 1 AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL LIMIT 1")
    .get([run.threadId]);
  if (unread !== undefined) return 'owner_message';
  // The owner-first wait (R-637 point 5): it goes on when the sign-in comes free (oldest first) or its deadline falls,
  // and the deadline hands it to its chain, never to `out_of_budget` — so it returns `limit` (resume), never `expired`.
  // It reads "the sign-in is free" by the same queued-owner check the runtime gate began the wait with (the port), so a
  // still-queued owner message holds the wait rather than flapping it; absent the port, only the row-level owner check.
  if (w.needs === 'limit' && w.ref === PLAN_BUSY)
    return planBusyEnd(t, run, e.clock.now(), e.h.optional('planBusyQueued') ?? undefined);
  return (
    answered(e, t, run, w.needs, w.ref) ?? (w.until !== null && w.until <= e.clock.now() ? 'expired' : null)
  );
}

function answered(
  e: Engine,
  t: Pick<Tx, 'prepare'>,
  run: Run,
  needs: Exclude<Needs, 'owner_takeover'>,
  ref: string,
): ResumedBy | null {
  const inputs = storedInputs(t, run.id);
  switch (needs) {
    case 'approval':
      return decisionOn(t, run, ref);
    case 'child': {
      const child = begunBy(t, ref);
      if (child !== null) return isActive(child.state) ? null : 'child';
      if (inputs.some((i) => i.kind === 'child')) return 'child';
      const working = t
        .prepare(
          `SELECT 1 AS n FROM runs WHERE parent_id = ? AND state IN (${ACTIVE.map((s) => `'${s}'`).join(', ')})`,
        )
        .get([run.id]);
      return working === undefined ? 'child' : null;
    }
    case 'draft_review':
      return draftEnd(t, run, ref);
    case 'limit': {
      const refused = inputs.findLast((i) => i.kind === 'limit');
      return refused === undefined || e.budget.hasRoom(t, run.id, refused.amountMicro) ? 'limit' : null;
    }
    case 'sign_in':
      if (ref.startsWith('acc_')) return signedIn(t, ref);
      return ref.startsWith('crd_') ? anyOf(t, ref) : cardAnswer(t, run, [needs]);
    // A bot that asked for the owner at its computer goes on when it was given back (L54).
    case 'question':
      return cardAnswer(t, run, ['question', 'files', 'screen_help', 'secret_form']);
    case 'challenge':
      return ref.startsWith('crd_') ? anyOf(t, ref) : cardAnswer(t, run, [needs]);
    case 'unlock':
      return cardAnswer(t, run, ['notice']);
  }
}

/**
 * One that waits for an account goes on when that works again, whichever card or device brought it back. An account that
 * works and may not do what the run wants of it is waited for too, until the owner has allowed more.
 */
function signedIn(t: Pick<Tx, 'prepare'>, account: string): ResumedBy | null {
  const row = t
    .prepare(
      "SELECT state, paused, json_extract(config, '$.connection.reason') AS reason FROM accounts WHERE id = ?",
    )
    .get([account]);
  // Nothing brings an account back that was removed, so the run hears it and says so.
  if (row === undefined || row['state'] === 'removing') return 'expired';
  const works = row['state'] === 'ok' && row['reason'] !== 'more_access_needed';
  return works && row['paused'] === 0 ? 'answer' : null;
}

/** One of these cards is settled, however that went: whoever waits for them looks which one it is. */
function anyOf(t: Pick<Tx, 'prepare'>, cards: string): ResumedBy | null {
  const all = JSON.stringify(cards.split(' '));
  const open = t
    .prepare(
      "SELECT count(*) AS n FROM cards WHERE state = 'open' AND id IN (SELECT value FROM json_each(?))",
    )
    .get([all]);
  return Number(open?.['n']) < cards.split(' ').length ? 'answer' : null;
}

/** The actions of the waiting step: a second asking has the same one, so it is the last that counts. */
function decisionOn(t: Pick<Tx, 'prepare'>, run: Run, ref: string): ResumedBy | null {
  const rows = t
    .prepare('SELECT state FROM actions WHERE run_id = ? AND (step_id = ? OR id = ?) ORDER BY id')
    .all([run.id, ref, ref]);
  if (rows.length === 0 || rows.some((r) => r['state'] === 'proposed')) return null;
  return rows.at(-1)?.['state'] === 'expired' ? 'expired' : 'decision';
}

function draftEnd(t: Pick<Tx, 'prepare'>, run: Run, draftId: string): ResumedBy | null {
  if (storedInputs(t, run.id).some((i) => i.kind === 'draft' && i.ref === draftId)) return 'draft';
  const draft = t.prepare('SELECT state FROM drafts WHERE id = ?').get([draftId]);
  return ['sent', 'discarded', 'expired'].includes(String(draft?.['state'])) ? 'draft' : null;
}

/**
 * A card of this run that somebody settled since the run last looked. By `seq` and not by the thread (`+`), so that the age
 * of the thread does not matter. A card with found files counts only when the run asked for one of
 * them, and the one that asks whether to go on is no part of it.
 */
function cardAnswer(t: Pick<Tx, 'prepare'>, run: Run, kinds: readonly CardKind[]): ResumedBy | null {
  const row = t
    .prepare(
      `SELECT json_extract(payload, '$.card.state') AS state FROM events
       WHERE +thread_id = ? AND seq > ? AND type = 'card.updated' AND json_extract(payload, '$.card.runId') = ?
         AND json_extract(payload, '$.card.kind') IN (SELECT value FROM json_each(?))
         AND json_extract(payload, '$.card.state') <> 'open'
         AND (json_extract(payload, '$.card.kind') <> 'files' OR json_extract(payload, '$.card.body.waits') IS 1)
         AND NOT (json_extract(payload, '$.card.createdBy') = 'engine'
           AND ifnull(json_extract(payload, '$.card.body.options[0]'), '') = '${GO_ON}')
       ORDER BY seq DESC LIMIT 1`,
    )
    .get([run.threadId, run.inputSeq, run.id, JSON.stringify(kinds)]);
  if (row === undefined) return null;
  return ['resolved', 'dismissed'].includes(String(row['state'])) ? 'answer' : 'expired';
}
