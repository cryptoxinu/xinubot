import { DAY, type SchedulerLab, tells } from './scheduler-lab.ts';
import type { Script } from './scripted-worker.ts';
import { NO_LABELS } from './temp-store.ts';

export type Call = [tool: string, operation: string];
export const LIST: Call = ['schedule', 'list'];
export const TELL: Call = ['send_card', 'text'];

/** A run that made these calls, and told the owner something when one of them is a card. */
export const runOf =
  (lab: SchedulerLab, ...calls: Call[]): Script =>
  (ctx) => {
    ctx.commit((x) => {
      for (const [n, [tool, operation]] of calls.entries())
        x.prepare(
          `INSERT INTO steps (id, run_id, n, kind, tool, operation, labels, status, started_at, created_at)
           VALUES (?, ?, ?, 'tool', ?, ?, ?, 'done', ?, 0)`,
        ).run([
          lab.b.newId('stp'),
          ctx.run.id,
          n,
          tool,
          operation,
          JSON.stringify(NO_LABELS),
          lab.b.clock.now(),
        ]);
    });
    if (calls.some(([tool]) => tool === 'send_card')) return tells()(ctx);
    ctx.commit((x) => void ctx.takeInputs(x));
    return { state: 'nothing_to_do' };
  };
/** So many days, each with the run that its script makes. */
export async function days(lab: SchedulerLab, n: number, script: (i: number) => Script): Promise<void> {
  for (let i = 0; i < n; i++) {
    lab.b.worker.next.push(script(i));
    await lab.pass(DAY, DAY / 4);
    // The owner opens each one.
    lab.b.tx((x) => x.prepare('UPDATE automations SET unread_count = 0').run([]));
  }
}
