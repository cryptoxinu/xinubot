import type { NoticeAction } from '@xinu/proto';
import type { EventRow, Tx } from '../store/index.ts';
import { actionsWhere } from './rows.ts';
import type { Action, Labels } from './types.ts';

const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/** What the engine reports of itself: `health.changed`, once for each change. */
export class HealthReports {
  readonly #last = new Map<string, string>();

  report(t: Tx, component: string, state: 'ok' | 'degraded' | 'critical', detail?: string): void {
    if ((this.#last.get(component) ?? 'ok') === state) return;
    t.append({
      type: 'health.changed',
      payload: { component, state, ...(detail === undefined ? {} : { detail }) },
    });
  }

  /** Called with what was committed, so that a report that was rolled back is made again. */
  saw(events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type !== 'health.changed') continue;
      const { component, state } = e.payload as { component: string; state: string };
      this.#last.set(component, state);
    }
  }

  isOk(component: string): boolean {
    return (this.#last.get(component) ?? 'ok') === 'ok';
  }
}

/** The thread for a notice that no run caused: the newest of the primary bot, else the newest. */
export function noticeThread(t: Pick<Tx, 'prepare'>): string | null {
  const row = t
    .prepare(
      `SELECT id FROM threads WHERE archived_at IS NULL AND private_to IS NULL
       ORDER BY bot = 'primary' DESC, id DESC LIMIT 1`,
    )
    .get();
  return row === undefined ? null : String(row['id']);
}

/** A card with one sentence of ours. Without any thread there is nobody to read it, and the health report stands. */
export function putNotice(
  t: Tx,
  n: {
    code: string;
    text: string;
    actions?: NoticeAction[];
    threadId?: string;
    runId?: string;
    actionId?: string;
  },
): string | null {
  const threadId = n.threadId ?? noticeThread(t);
  if (threadId === null) return null;
  return t.putCard({
    ...{ kind: 'notice', threadId, createdBy: 'engine', labels: NO_LABELS },
    body: { code: n.code, text: n.text, actions: n.actions ?? ['ack'] },
    ...(n.runId === undefined ? {} : { runId: n.runId }),
    ...(n.actionId === undefined ? {} : { actionId: n.actionId }),
  });
}

/** One card for each action whose result nobody knows. True when this call made it. */
export function noteUnknown(t: Tx, a: Action): boolean {
  const there = t.prepare("SELECT 1 AS n FROM cards WHERE action_id = ? AND kind = 'notice'").get([a.id]);
  if (there !== undefined) return false;
  const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([a.runId]);
  putNotice(t, {
    ...{ code: 'outcome_unknown', actionId: a.id, runId: a.runId, actions: ['open', 'ack'] },
    text: 'This may have taken effect. Xinu Bot could not find out, and it will not do it again.',
    ...(run === undefined ? {} : { threadId: String(run['thread_id']) }),
  });
  return true;
}

/** Settles the card of an action whose result is known after all. */
export function dropUnknown(t: Tx, actionId: string): void {
  const open = t
    .prepare("SELECT id FROM cards WHERE action_id = ? AND kind = 'notice' AND state = 'open'")
    .all([actionId]);
  for (const c of open) t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: null });
}
/** Unknown results that nobody has been told of. The card of a purged one is its purger's. */
export const unknownActions = (t: Pick<Tx, 'prepare'>): Action[] =>
  actionsWhere(
    t,
    `state = 'unconfirmed' AND json_extract(target, '$.purged') IS NULL
       AND id NOT IN (SELECT action_id FROM cards WHERE action_id IS NOT NULL AND kind = 'notice')`,
  );
