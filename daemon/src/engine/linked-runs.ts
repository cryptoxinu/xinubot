import { runLimit } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import { cancelTree } from './cancel.ts';
import type { Engine } from './engine.ts';
import { endsWith } from './links.ts';
import { writeOrigin } from './origin.ts';
import { ACTIVE, isActive, readRun, runsWhere } from './rows.ts';
import { tellThread } from './run-end.ts';
import type { LinkedRunsPort, NewLinkedRun } from './types.ts';
import { ofTree, spent } from './usage.ts';

const isOwnRoot = (n: NewLinkedRun): boolean => n.link === 'handoff' || n.beside === true;

/** The runs that others begin (L14). Who may begin which is the board's to say; this writes the rows. */
export class LinkedRuns implements LinkedRunsPort {
  readonly #e: Engine;

  constructor(e: Engine) {
    this.#e = e;
  }

  begin(t: Tx, n: NewLinkedRun): string {
    const from = readRun(t, n.from);
    const id = this.#e.newId('run');
    const row: Record<string, string | number | null> = {
      ...{ id, root_id: isOwnRoot(n) ? id : from.rootId, parent_id: from.id, thread_id: n.threadId },
      ...{ bot: n.bot, space: n.space, source: 'bot', mode: n.mode, attended: n.attended ? 1 : 0 },
      ...{ state: 'queued', model: '', lane: 'native', budget_micro: n.budgetMicro, spent_micro: 0 },
      ...{ generation: 0, deadline_at: n.deadlineAt ?? null, link: n.link, link_step: n.stepId },
      ...{ link_tools: n.tools === undefined ? null : JSON.stringify(n.tools), tier: n.tier ?? null },
      ...{
        strength: n.strength ?? null,
        request_ref: n.requestRef ?? null,
        answers: n.answers ?? null,
        created_at: this.#e.clock.now(),
      },
    };
    const columns = Object.keys(row);
    t.prepare(`INSERT INTO runs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
      Object.values(row),
    );
    writeOrigin(t, id);
    t.append({ type: 'run.state', threadId: n.threadId, payload: { runId: id, state: 'queued' } });
    return id;
  }

  left(r: Pick<Tx, 'prepare'>, runId: string): number {
    const root = readRun(r, readRun(r, runId).rootId);
    const promised = runsWhere(
      r,
      `root_id = ? AND link IN ('consult', 'spawn') AND state IN (${ACTIVE.map((s) => `'${s}'`).join(', ')})`,
      [root.id],
    ).reduce((n, child) => n + Math.max(0, child.budgetMicro - spent(r, ofTree(child.id))), 0);
    return Math.max(0, runLimit(r, root) - spent(r, ofTree(root.id)) - promised);
  }

  tell(t: Tx, runId: string, input: Parameters<LinkedRunsPort['tell']>[2]): void {
    tellThread(this.#e, t, readRun(t, runId), input);
  }

  answerLater(t: Tx, runId: string): void {
    t.prepare("UPDATE runs SET answers = 'input' WHERE id = ? AND answers = 'call'").run([runId]);
  }

  cancelIn(t: Tx, runId: string, by: string): void {
    cancelTree(this.#e, t, readRun(t, runId), by);
  }

  async cancelTree(rootId: string, by: string): Promise<{ runs: number }> {
    const root = this.#e.store.readTx((r) => {
      const run = readRun(r, rootId);
      return { run, below: endsWith(r, run) };
    });
    const runs = [...root.below, ...(isActive(root.run.state) ? [root.run] : [])];
    this.#e.cancel(rootId, by);
    await Promise.all(runs.map((run) => this.#e.workers.ended(run.id)));
    return { runs: runs.length };
  }
}
